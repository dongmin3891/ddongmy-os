import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assertTrafficWindowWithinRetention,
  getSeoulCompletedDayTrafficQueryWindows,
  getSeoulVisitDate,
  getSeoulTrafficQueryWindow,
  getSeoulYesterdayTrafficQueryWindow,
  parseCloudflareTrafficDatasetSettings,
  parseCloudflareVisits,
  splitTrafficQueryWindow,
  sumVisitCounts,
} from './cloudflare-traffic'
import {
  CloudflareTrafficBackfillDateError,
  collectCloudflareTrafficBackfillSnapshots,
  type CloudflareVisitSnapshot,
} from './cloudflare-traffic.server'
import { finalizeYesterdayConfiguredSites, finalizeYesterdaySiteVisits } from './site-visit-finalization.server'
import { parseTrafficSiteKey } from './web-analytics-site'
import { backfillSiteTraffic } from './site-traffic-backfill.server'
import { parseSiteVisitTotalRow } from './site-visit-stats.server'
import { hasValidTrafficFinalizeAuthorization } from './traffic-finalize-auth.server'
import { publicTrafficStatsSchema } from './traffic-stats'
import { POST as finalizeTraffic } from '../../app/api/internal/traffic/finalize/route'

const site = { accountId: 'test-account', siteTag: 'test-site', hostname: 'ddongmy.com' }
const DAY_SECONDS = 24 * 60 * 60

function visitsResponse(groups: unknown) {
  return { data: { viewer: { accounts: [{ visits: groups }] } }, errors: null }
}

function settingsResponse(settings: unknown) {
  return {
    data: { viewer: { accounts: [{ settings: { rumPageloadEventsAdaptiveGroups: settings } }] } },
    errors: null,
  }
}

test('조회 시각을 한국 날짜 snapshot key로 변환한다', () => {
  assert.equal(getSeoulVisitDate(new Date('2026-10-05T14:59:59.999Z')), '2026-10-05')
  assert.equal(getSeoulVisitDate(new Date('2026-10-05T15:00:00.000Z')), '2026-10-06')
})

test('한국 시간 오늘과 오늘을 포함한 최근 30일 조회 범위를 만든다', () => {
  assert.deepEqual(getSeoulTrafficQueryWindow(new Date('2026-09-21T03:30:00.000Z')), {
    todayStartsAt: '2026-09-20T15:00:00.000Z',
    lastThirtyDaysStartAt: '2026-08-22T15:00:00.000Z',
    endsAt: '2026-09-21T03:30:00.000Z',
  })
  assert.deepEqual(getSeoulTrafficQueryWindow(new Date('2028-02-29T15:00:00.000Z')), {
    todayStartsAt: '2028-02-29T15:00:00.000Z',
    lastThirtyDaysStartAt: '2028-01-31T15:00:00.000Z',
    endsAt: '2028-02-29T15:00:00.000Z',
  })
})

test('한국 시간 어제 하루의 닫힌 시작과 열린 종료 범위를 만든다', () => {
  assert.deepEqual(getSeoulYesterdayTrafficQueryWindow(new Date('2026-10-05T15:40:00.000Z')), {
    visitDate: '2026-10-05',
    startsAt: '2026-10-04T15:00:00.000Z',
    endsAt: '2026-10-05T15:00:00.000Z',
  })
})

test('Backfill은 오늘을 제외한 최근 6개월의 KST 완료 날짜를 만든다', () => {
  const windows = getSeoulCompletedDayTrafficQueryWindows({
    now: new Date('2026-10-05T12:00:00.000Z'),
    notOlderThanSeconds: 200 * DAY_SECONDS,
  })

  assert.equal(windows.length, 183)
  assert.deepEqual(windows[0], {
    visitDate: '2026-04-05',
    startsAt: '2026-04-04T15:00:00.000Z',
    endsAt: '2026-04-05T15:00:00.000Z',
  })
  assert.equal(windows.at(-1)?.visitDate, '2026-10-04')
})

test('6개월 전 날짜가 없는 월말과 윤년에도 첫 날짜를 넘기지 않는다', () => {
  for (const [now, firstDate] of [
    ['2026-08-31T00:00:00.000Z', '2026-02-28'],
    ['2028-08-31T00:00:00.000Z', '2028-02-29'],
  ]) {
    const windows = getSeoulCompletedDayTrafficQueryWindows({
      now: new Date(now),
      notOlderThanSeconds: 200 * DAY_SECONDS,
    })
    assert.equal(windows[0].visitDate, firstDate)
  }
})

test('Backfill에서 보존 기간에 걸친 첫날의 일부를 하루 전체로 저장하지 않는다', () => {
  const windows = getSeoulCompletedDayTrafficQueryWindows({
    now: new Date('2026-10-05T12:00:00.000Z'),
    notOlderThanSeconds: 2 * DAY_SECONDS,
  })
  assert.deepEqual(windows.map((window) => window.visitDate), ['2026-10-04'])
})

test('조회 기간을 maxDuration 이하의 비중첩 반개방 구간으로 나눈다', () => {
  assert.deepEqual(
    splitTrafficQueryWindow({
      queryWindow: {
        startsAt: '2026-09-01T15:00:00.000Z',
        endsAt: '2026-09-04T00:00:00.000Z',
      },
      maxDurationSeconds: DAY_SECONDS,
    }),
    [
      { startsAt: '2026-09-01T15:00:00.000Z', endsAt: '2026-09-02T15:00:00.000Z' },
      { startsAt: '2026-09-02T15:00:00.000Z', endsAt: '2026-09-03T15:00:00.000Z' },
      { startsAt: '2026-09-03T15:00:00.000Z', endsAt: '2026-09-04T00:00:00.000Z' },
    ],
  )
})

test('길이가 0인 구간은 조회하지 않고 잘못된 기간이나 설정은 거부한다', () => {
  const queryWindow = {
    startsAt: '2026-09-01T15:00:00.000Z',
    endsAt: '2026-09-01T15:00:00.000Z',
  }
  assert.deepEqual(splitTrafficQueryWindow({ queryWindow, maxDurationSeconds: 1 }), [])
  assert.throws(() => splitTrafficQueryWindow({ queryWindow, maxDurationSeconds: 0 }))
  assert.throws(() => getSeoulTrafficQueryWindow(new Date('invalid')))
  assert.throws(() => splitTrafficQueryWindow({
    queryWindow: { ...queryWindow, endsAt: '2026-08-31T15:00:00.000Z' },
    maxDurationSeconds: DAY_SECONDS,
  }))
})

test('요청한 기간이 보존 범위를 벗어나면 짧은 기간의 합계로 대체하지 않는다', () => {
  assert.throws(() => assertTrafficWindowWithinRetention({
    queryWindow: {
      startsAt: '2026-09-01T15:00:00.000Z',
      endsAt: '2026-09-30T21:00:00.000Z',
    },
    observedAt: new Date('2026-09-30T21:00:00.000Z'),
    notOlderThanSeconds: 7 * DAY_SECONDS,
  }), /retention does not cover/)
})

test('RUM visits만 합산하고 page views나 sampleInterval을 다시 곱하지 않는다', () => {
  assert.equal(parseCloudflareVisits(visitsResponse([
    { count: 90, avg: { sampleInterval: 10.5 }, sum: { visits: 3 } },
    { count: 10, avg: { sampleInterval: 1.25 }, sum: { visits: 2 } },
  ])), 5)
  assert.equal(parseCloudflareVisits(visitsResponse([])), 0)
})

test('부분 응답과 함께 온 GraphQL 오류도 거부하고 원문 오류를 노출하지 않는다', () => {
  assert.throws(() => parseCloudflareVisits({
    ...visitsResponse([{ sum: { visits: 10 } }]),
    errors: [{ message: 'private account and token value' }],
  }), (error: unknown) => error instanceof Error &&
    error.message === 'Cloudflare Web Analytics returned GraphQL errors')
  assert.throws(() => parseCloudflareVisits({ data: null, errors: [{ message: 'not authorized' }] }),
    /GraphQL errors/)
})

test('누락된 데이터와 잘못된 account 응답을 방문 수 0으로 바꾸지 않는다', () => {
  for (const response of [
    {},
    { data: null },
    { data: { viewer: { accounts: [] } } },
    { data: { viewer: { accounts: [{ visits: [] }, { visits: [] }] } } },
    visitsResponse(null),
    visitsResponse([{ count: 20 }]),
    { data: { viewer: { zones: [{ visits: [{ sum: { visits: 1000 } }] }] } } },
  ]) {
    assert.throws(() => parseCloudflareVisits(response))
  }
})

test('uint64 방문수의 소수·음수·문자열·안전 범위 초과를 거부한다', () => {
  for (const visits of [1.5, -1, '12', Number.MAX_SAFE_INTEGER + 1, Infinity, null]) {
    assert.throws(() => parseCloudflareVisits(visitsResponse([{ sum: { visits } }])))
  }
  assert.throws(() => sumVisitCounts([Number.MAX_SAFE_INTEGER, 1]), /safe integer/)
})

test('RUM settings에서 계정의 사용 가능 여부와 보존·단일 조회 기간을 읽는다', () => {
  assert.deepEqual(parseCloudflareTrafficDatasetSettings(settingsResponse({
    enabled: true,
    notOlderThan: 180 * DAY_SECONDS,
    maxDuration: 10 * DAY_SECONDS,
  })), {
    enabled: true,
    notOlderThanSeconds: 180 * DAY_SECONDS,
    maxDurationSeconds: 10 * DAY_SECONDS,
  })
  assert.throws(() => parseCloudflareTrafficDatasetSettings(settingsResponse({
    enabled: false, notOlderThan: DAY_SECONDS, maxDuration: DAY_SECONDS,
  })), /unavailable for this account/)
  assert.throws(() => parseCloudflareTrafficDatasetSettings(settingsResponse({
    enabled: true, notOlderThan: DAY_SECONDS,
  })), /valid settings/)
})

test('일별 Cloudflare Backfill 실패는 해당 KST 날짜와 함께 거부한다', async () => {
  const observedAt = new Date('2026-10-05T12:00:00.000Z')
  const queryWindows = getSeoulCompletedDayTrafficQueryWindows({
    now: observedAt,
    notOlderThanSeconds: 3 * DAY_SECONDS,
  })
  await assert.rejects(() => collectCloudflareTrafficBackfillSnapshots({
    site,
    queryWindows,
    observedAt,
    getVisits: async (window) => {
      if (window.visitDate === '2026-10-04') throw new Error('request failed')
      return 10
    },
  }), (error: unknown) => error instanceof CloudflareTrafficBackfillDateError &&
    error.visitDate === '2026-10-04')
})

test('공개 통계는 최근30일과 누적 기준 날짜를 담고 DB unavailable을 구분한다', () => {
  const available = {
    status: 'available',
    todayVisits: 12,
    lastThirtyDaysVisits: 84,
    totalVisits: 1350,
    totalSince: '2026-04-05',
    checkedAt: '2026-10-05T12:00:00.000Z',
  }
  assert.deepEqual(publicTrafficStatsSchema.parse(available), available)
  assert.deepEqual(publicTrafficStatsSchema.parse({
    ...available, totalVisits: null, totalSince: null,
  }), { ...available, totalVisits: null, totalSince: null })
  assert.equal(publicTrafficStatsSchema.safeParse({ ...available, totalSince: null }).success, false)
})

test('PostgreSQL bigint 누적 방문수를 안전한 정수로 변환한다', () => {
  assert.equal(parseSiteVisitTotalRow({ total_visits: '1350' }), 1350)
  assert.throws(() => parseSiteVisitTotalRow({
    total_visits: String(BigInt(Number.MAX_SAFE_INTEGER) + 1n),
  }), /safe integer range/)
})

test('Cloudflare 조회가 실패하면 확정 DB 저장을 호출하지 않는다', async () => {
  let saveCallCount = 0
  await assert.rejects(() => finalizeYesterdaySiteVisits({ observedAt: new Date('2026-10-05T15:40:00.000Z') }, {
    getYesterdaySnapshot: async () => { throw new Error('Cloudflare unavailable') },
    saveFinalizedSnapshot: async () => { saveCallCount += 1 },
  }), /Cloudflare unavailable/)
  assert.equal(saveCallCount, 0)
})

test('Backfill 조회가 실패하면 DB 저장을 호출하지 않는다', async () => {
  let saveCallCount = 0
  await assert.rejects(() => backfillSiteTraffic({ observedAt: new Date('2026-10-05T12:00:00.000Z') }, {
    getSnapshots: async () => { throw new Error('daily query failed') },
    saveSnapshots: async () => {
      saveCallCount += 1
      return { queriedDays: 0, upsertedDays: 0, totalVisits: 0, totalSince: '2026-10-04' }
    },
  }), /daily query failed/)
  assert.equal(saveCallCount, 0)
})

test('Backfill 결과는 처리 범위와 복원된 누적 방문수 및 기준 날짜를 보고한다', async () => {
  const observedAt = new Date('2026-10-05T12:00:00.000Z')
  const result = await backfillSiteTraffic({ observedAt }, {
    getSnapshots: async () => [
      { site, visitDate: '2026-10-03', visits: 8, observedAt },
      { site, visitDate: '2026-10-04', visits: 13, observedAt },
    ],
    saveSnapshots: async () => ({
      queriedDays: 2, upsertedDays: 2, totalVisits: 101, totalSince: '2026-10-03',
    }),
  })
  assert.deepEqual(result, {
    queriedDays: 2,
    upsertedDays: 2,
    totalVisits: 101,
    totalSince: '2026-10-03',
    startsOn: '2026-10-03',
    endsOn: '2026-10-04',
    observedAt: observedAt.toISOString(),
  })
})

test('사이트 식별자와 어제의 절대 방문 snapshot을 그대로 확정 저장한다', async () => {
  const observedAt = new Date('2026-10-05T15:40:00.000Z')
  const savedSnapshots: CloudflareVisitSnapshot[] = []
  const snapshot = await finalizeYesterdaySiteVisits({ observedAt }, {
    getYesterdaySnapshot: async ({ observedAt: requestedAt }) => ({
      site, visitDate: '2026-10-05', visits: 107, observedAt: requestedAt,
    }),
    saveFinalizedSnapshot: async (value) => { savedSnapshots.push(value) },
  })
  assert.deepEqual(snapshot, { site, visitDate: '2026-10-05', visits: 107, observedAt })
  assert.deepEqual(savedSnapshots, [snapshot])
})

test('여러 사이트 확정은 한 사이트 실패에도 나머지를 저장하고 실패 대상을 보고한다', async () => {
  const observedAt = new Date('2026-10-05T15:40:00.000Z')
  const attempted: string[] = []
  const mainSnapshot = { site, visitDate: '2026-10-05', visits: 7, observedAt }
  const result = await finalizeYesterdayConfiguredSites(observedAt, {
    getSiteKeys: () => ['iwtc', 'main'],
    finalizeSite: async ({ siteKey, observedAt: requestedAt }) => {
      assert.equal(requestedAt, observedAt)
      attempted.push(siteKey)
      if (siteKey === 'iwtc') throw new Error('provider failure')
      return mainSnapshot
    },
  })
  assert.deepEqual(attempted, ['iwtc', 'main'])
  assert.deepEqual(result, { snapshots: [mainSnapshot], failedSites: ['iwtc'] })
})

test('CLI 사이트 선택은 명시한 두 사이트만 허용한다', () => {
  assert.equal(parseTrafficSiteKey('main'), 'main')
  assert.equal(parseTrafficSiteKey('iwtc'), 'iwtc')
  for (const input of ['ddongmy.com', 'jip', '', undefined, ['main', 'iwtc']]) {
    assert.throws(() => parseTrafficSiteKey(input), /Traffic site must be main or iwtc/)
  }
})

test('finalize Bearer secret은 상수 시간 비교로 일치하는 값만 허용한다', () => {
  const secret = 'a'.repeat(32)

  assert.equal(hasValidTrafficFinalizeAuthorization(`Bearer ${secret}`, secret), true)
  assert.equal(hasValidTrafficFinalizeAuthorization(`Bearer ${'b'.repeat(32)}`, secret), false)
  assert.equal(hasValidTrafficFinalizeAuthorization('Bearer short', secret), false)
  assert.equal(hasValidTrafficFinalizeAuthorization(null, secret), false)
})

test('finalize endpoint는 올바른 Bearer secret이 없는 요청을 거절한다', async (t) => {
  const previousSecret = process.env.SITE_TRAFFIC_FINALIZE_SECRET
  process.env.SITE_TRAFFIC_FINALIZE_SECRET = 'a'.repeat(32)
  t.mock.method(console, 'warn', () => {})

  try {
    const response = await finalizeTraffic(
      new Request('https://ddongmy.com/api/internal/traffic/finalize', {
        method: 'POST',
        headers: { Authorization: `Bearer ${'b'.repeat(32)}` },
      }),
    )

    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { status: 'unauthorized' })
  } finally {
    if (previousSecret === undefined) {
      delete process.env.SITE_TRAFFIC_FINALIZE_SECRET
    } else {
      process.env.SITE_TRAFFIC_FINALIZE_SECRET = previousSecret
    }
  }
})
