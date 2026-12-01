import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Pool } from 'pg'
import { z } from 'zod'
import {
  getCloudflareTrafficReadiness,
  getCloudflareTrafficStats,
  getCloudflareTrafficBackfillSnapshots,
  getYesterdayCloudflareVisitSnapshot,
  getConfiguredTrafficSiteKeys,
} from './cloudflare-traffic.server'
import { GET as getIwtcTraffic } from '../../app/api/traffic/iwtc/route'

const DAY_SECONDS = 24 * 60 * 60
const observedAt = new Date('2026-10-05T12:00:00.000Z')
const querySchema = z.object({ query: z.string(), variables: z.record(z.string(), z.string()) })

function configureAnalytics(t: TestContext) {
  const keys = [
    'CLOUDFLARE_ANALYTICS_API_TOKEN',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_WEB_ANALYTICS_SITE_TAG',
    'CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG',
    'CLOUDFLARE_ZONE_ID',
    'DATABASE_URL',
  ]
  const previous = new Map(keys.map((key) => [key, process.env[key]]))
  process.env.CLOUDFLARE_ANALYTICS_API_TOKEN = 'fixture-api-token'
  process.env.CLOUDFLARE_ACCOUNT_ID = 'fixture-account'
  process.env.CLOUDFLARE_WEB_ANALYTICS_SITE_TAG = 'fixture-site'
  process.env.DATABASE_URL = 'postgresql://unused.invalid/test'
  delete process.env.CLOUDFLARE_ZONE_ID
  delete process.env.CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

function settingsResponse(maxDurationDays = 30) {
  return Response.json({
    data: {
      viewer: {
        accounts: [{
          settings: {
            rumPageloadEventsAdaptiveGroups: {
              enabled: true,
              notOlderThan: 200 * DAY_SECONDS,
              maxDuration: maxDurationDays * DAY_SECONDS,
            },
          },
        }],
      },
    },
  })
}

function visitsBody(visits: number) {
  return { data: { viewer: { accounts: [{ visits: [{ sum: { visits } }] }] } } }
}

function readQuery(init?: RequestInit) {
  assert.ok(typeof init?.body === 'string')
  return querySchema.parse(JSON.parse(init.body))
}

test('readiness는 RUM 사이트·호스트·봇 필터와 maxDuration을 적용하고 DB에 접근하지 않는다', async (t) => {
  configureAnalytics(t)
  const requests: z.infer<typeof querySchema>[] = []
  const counts = [3, 10, 20, 30]
  let dbCalls = 0
  t.mock.method(Pool.prototype, 'connect', async () => {
    dbCalls += 1
    throw new Error('Readiness must not connect to a database')
  })
  t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    assert.equal(milliseconds, 10_000)
    return new AbortController().signal
  })
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    assert.equal(input, 'https://api.cloudflare.com/client/v4/graphql')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.cache, 'no-store')
    assert.ok(init?.signal instanceof AbortSignal)
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-api-token')
    const request = readQuery(init)
    requests.push(request)
    if (request.query.includes('WebAnalyticsSettings')) return settingsResponse(10)
    const visits = counts.shift()
    assert.ok(visits !== undefined)
    return Response.json(visitsBody(visits))
  })

  const result = await getCloudflareTrafficReadiness({ observedAt })
  assert.deepEqual(result, {
    hostname: 'ddongmy.com',
    settings: {
      enabled: true,
      notOlderThanSeconds: 200 * DAY_SECONDS,
      maxDurationSeconds: 10 * DAY_SECONDS,
    },
    todayVisits: 3,
    lastThirtyDaysVisits: 63,
    checkedAt: observedAt.toISOString(),
  })
  assert.equal(dbCalls, 0)
  assert.equal(requests.length, 5)
  assert.deepEqual(requests.slice(1).map(({ variables }) => [variables.startsAt, variables.endsAt]), [
    ['2026-10-04T15:00:00.000Z', '2026-10-05T12:00:00.000Z'],
    ['2026-09-05T15:00:00.000Z', '2026-09-15T15:00:00.000Z'],
    ['2026-09-15T15:00:00.000Z', '2026-09-25T15:00:00.000Z'],
    ['2026-09-25T15:00:00.000Z', '2026-10-04T15:00:00.000Z'],
  ])
  for (const { query, variables } of requests.slice(1)) {
    assert.match(query, /accounts\(filter: \{ accountTag: \$accountTag \}\)/)
    assert.match(query, /rumPageloadEventsAdaptiveGroups/)
    assert.match(query, /siteTag: \$siteTag/)
    assert.match(query, /requestHost: \$hostname/)
    assert.match(query, /bot: 0/)
    assert.match(query, /datetime_geq: \$startsAt/)
    assert.match(query, /datetime_lt: \$endsAt/)
    assert.doesNotMatch(query, /httpRequestsAdaptiveGroups|requestSource|zoneTag/)
    assert.equal(variables.accountTag, 'fixture-account')
    assert.equal(variables.siteTag, 'fixture-site')
    assert.equal(variables.hostname, 'ddongmy.com')
  }
  assert.doesNotMatch(JSON.stringify(result), /fixture-api-token|fixture-account|fixture-site/)
})

test('HTTP 200 GraphQL 부분 오류는 unavailable이며 DB에 저장하거나 원문을 로그에 남기지 않는다', async (t) => {
  configureAnalytics(t)
  const logged: unknown[][] = []
  let dbCalls = 0
  t.mock.method(console, 'error', (...args: unknown[]) => { logged.push(args) })
  t.mock.method(Pool.prototype, 'connect', async () => {
    dbCalls += 1
    throw new Error('Partial data must not be saved')
  })
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    if (readQuery(init).query.includes('WebAnalyticsSettings')) return settingsResponse()
    return Response.json({ ...visitsBody(300), errors: [{ message: 'sensitive-provider-body' }] })
  })

  const result = await getCloudflareTrafficStats()
  assert.equal(result.status, 'unavailable')
  assert.equal('todayVisits' in result, false)
  assert.equal(dbCalls, 0)
  assert.doesNotMatch(JSON.stringify(logged), /sensitive-provider-body|fixture-api-token/)
})

test('DB 오류는 성공한 RUM 오늘·30일 통계를 유지하고 누적값·시작일만 null로 반환한다', async (t) => {
  configureAnalytics(t)
  t.mock.timers.enable({ apis: ['Date'], now: observedAt.getTime() })
  t.mock.method(console, 'error', () => {})
  let dbCalls = 0
  t.mock.method(Pool.prototype, 'connect', async () => {
    dbCalls += 1
    throw new Error('Database unavailable')
  })
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    if (readQuery(init).query.includes('WebAnalyticsSettings')) return settingsResponse()
    return Response.json(visitsBody(3))
  })

  assert.deepEqual(await getCloudflareTrafficStats(), {
    status: 'available',
    todayVisits: 3,
    lastThirtyDaysVisits: 6,
    totalVisits: null,
    totalSince: null,
    checkedAt: observedAt.toISOString(),
  })
  assert.equal(dbCalls, 1)
})

test('기존 zone 설정만으로 Edge 통계에 fallback하지 않는다', async (t) => {
  configureAnalytics(t)
  delete process.env.CLOUDFLARE_ACCOUNT_ID
  delete process.env.CLOUDFLARE_WEB_ANALYTICS_SITE_TAG
  process.env.CLOUDFLARE_ZONE_ID = 'legacy-zone'
  t.mock.method(console, 'error', () => {})
  let httpCalls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    httpCalls += 1
    throw new Error('Legacy configuration must not be queried')
  })

  await assert.rejects(() => getCloudflareTrafficReadiness({ observedAt }), /CLOUDFLARE_ACCOUNT_ID/)
  assert.equal((await getCloudflareTrafficStats()).status, 'unavailable')
  assert.equal(httpCalls, 0)
})

test('IWTC는 자체 siteTag와 정확한 호스트를 사용하며 메인 조회의 식별자를 바꾸지 않는다', async (t) => {
  configureAnalytics(t)
  process.env.CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG = 'fixture-iwtc-site'
  const requests: z.infer<typeof querySchema>[] = []
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const request = readQuery(init)
    if (request.query.includes('WebAnalyticsSettings')) return settingsResponse()
    requests.push(request)
    return Response.json(visitsBody(request.variables.hostname === 'iwtc.ddongmy.com' ? 8 : 3))
  })

  const iwtc = await getCloudflareTrafficReadiness({ observedAt, siteKey: 'iwtc' })
  const main = await getCloudflareTrafficReadiness({ observedAt })
  assert.equal(iwtc.hostname, 'iwtc.ddongmy.com')
  assert.equal(iwtc.todayVisits, 8)
  assert.equal(iwtc.lastThirtyDaysVisits, 16)
  assert.equal(main.hostname, 'ddongmy.com')
  assert.equal(main.todayVisits, 3)
  assert.deepEqual(requests.map(({ variables }) => [variables.hostname, variables.siteTag]), [
    ['iwtc.ddongmy.com', 'fixture-iwtc-site'],
    ['iwtc.ddongmy.com', 'fixture-iwtc-site'],
    ['ddongmy.com', 'fixture-site'],
    ['ddongmy.com', 'fixture-site'],
  ])
  for (const { query } of requests) assert.match(query, /bot: 0/)
})

test('IWTC 설정이 없으면 전용 API는 메인 통계나 0으로 대체하지 않는다', async (t) => {
  configureAnalytics(t)
  t.mock.timers.enable({ apis: ['Date'], now: observedAt.getTime() })
  let httpCalls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    httpCalls += 1
    throw new Error('An unconfigured site must not be queried')
  })

  const response = await getIwtcTraffic()
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(await response.json(), {
    status: 'unavailable', checkedAt: observedAt.toISOString(),
  })
  assert.equal(httpCalls, 0)
  assert.deepEqual(getConfiguredTrafficSiteKeys(), ['main'])
  process.env.CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG = '  '
  assert.deepEqual(getConfiguredTrafficSiteKeys(), ['main'])
  process.env.CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG = 'fixture-iwtc-site'
  assert.deepEqual(getConfiguredTrafficSiteKeys(), ['main', 'iwtc'])
})

test('IWTC의 어제 확정과 과거 조회는 IWTC 식별자가 포함된 snapshot만 만든다', async (t) => {
  configureAnalytics(t)
  process.env.CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG = 'fixture-iwtc-site'
  const requests: z.infer<typeof querySchema>[] = []
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const request = readQuery(init)
    if (request.query.includes('WebAnalyticsSettings')) {
      return Response.json({ data: { viewer: { accounts: [{ settings: {
        rumPageloadEventsAdaptiveGroups: {
          enabled: true, notOlderThan: 3 * DAY_SECONDS, maxDuration: DAY_SECONDS,
        },
      } }] } } })
    }
    requests.push(request)
    return Response.json(visitsBody(7))
  })

  const options = { observedAt, siteKey: 'iwtc' as const }
  const yesterday = await getYesterdayCloudflareVisitSnapshot(options)
  const backfill = await getCloudflareTrafficBackfillSnapshots(options)
  const expectedSite = {
    accountId: 'fixture-account', siteTag: 'fixture-iwtc-site', hostname: 'iwtc.ddongmy.com',
  }
  assert.deepEqual(yesterday.site, expectedSite)
  assert.equal(yesterday.visitDate, '2026-10-04')
  assert.deepEqual(backfill.map(({ site, visitDate, visits }) => ({ site, visitDate, visits })), [
    { site: expectedSite, visitDate: '2026-10-03', visits: 7 },
    { site: expectedSite, visitDate: '2026-10-04', visits: 7 },
  ])
  for (const { query, variables } of requests) {
    assert.equal(variables.siteTag, 'fixture-iwtc-site')
    assert.equal(variables.hostname, 'iwtc.ddongmy.com')
    assert.match(query, /bot: 0/)
  }
})
