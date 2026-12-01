import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { closePostgresPool, getPostgresPool } from '@/database/postgres.server'
import {
  backfillSiteVisitSnapshots,
  finalizeSiteVisitSnapshot,
  parseSiteVisitTotalsRow,
  saveSiteVisitSnapshotAndGetTotal,
} from './site-visit-stats.server'
import { webAnalyticsSiteSchema, type WebAnalyticsSite } from './web-analytics-site'

const site: WebAnalyticsSite = {
  accountId: 'account-a',
  siteTag: 'site-a',
  hostname: 'ddongmy.com',
}

const observedAt = new Date('2026-12-01T08:00:00.000Z')

test('RUM 사이트 식별자는 빈 값을 거부하고 호스트 이름을 정규화한다', () => {
  assert.deepEqual(
    webAnalyticsSiteSchema.parse({
      accountId: ' account-a ',
      siteTag: ' site-a ',
      hostname: ' DDONGMY.COM ',
    }),
    site,
  )
  assert.throws(() => webAnalyticsSiteSchema.parse({ ...site, siteTag: ' ' }))
})

test('누적 방문과 가장 이른 저장 날짜를 함께 읽고 실제 0회도 보존한다', () => {
  assert.deepEqual(parseSiteVisitTotalsRow({ total_visits: '0', total_since: '2026-12-01' }), {
    totalVisits: 0,
    totalSince: '2026-12-01',
  })
})

test('누적 시작 날짜가 없거나 합계가 안전한 정수 범위를 넘으면 거부한다', () => {
  assert.throws(() => parseSiteVisitTotalsRow({ total_visits: '0', total_since: null }))
  assert.throws(() =>
    parseSiteVisitTotalsRow({ total_visits: '3', total_since: '2026-02-30' }),
  )
  assert.throws(
    () =>
      parseSiteVisitTotalsRow({
        total_visits: String(BigInt(Number.MAX_SAFE_INTEGER) + 1n),
        total_since: '2026-12-01',
      }),
    /safe integer range/,
  )
})

test('미래 KST 날짜와 잘못된 방문 횟수는 DB 연결 전에 거부한다', async () => {
  await assert.rejects(
    saveSiteVisitSnapshotAndGetTotal({
      site,
      visitDate: '2026-12-02',
      visits: 1,
      observedAt,
    }),
    /future KST date/,
  )

  for (const visits of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(
      saveSiteVisitSnapshotAndGetTotal({ site, visitDate: '2026-12-01', visits, observedAt }),
      { name: 'ZodError' },
    )
  }

  await assert.rejects(
    saveSiteVisitSnapshotAndGetTotal({
      site: { ...site, accountId: '' },
      visitDate: '2026-12-01',
      visits: 1,
      observedAt,
    }),
    { name: 'ZodError' },
  )
})

test('완료되지 않은 KST 날짜는 확정하거나 백필하지 않는다', async () => {
  const snapshot = { site, visitDate: '2026-12-01', visits: 1, observedAt }

  await assert.rejects(finalizeSiteVisitSnapshot(snapshot), /Only completed KST dates/)
  await assert.rejects(backfillSiteVisitSnapshots([snapshot]), /Only completed KST dates/)
})

test('빈 백필과 계정·분석 사이트·호스트가 섞인 백필은 DB 연결 전에 거부한다', async () => {
  await assert.rejects(backfillSiteVisitSnapshots([]), /At least one site visit snapshot/)

  const snapshot = { site, visitDate: '2026-11-30', visits: 1, observedAt }
  const otherSites = [
    { ...site, accountId: 'account-b' },
    { ...site, siteTag: 'site-b' },
    { ...site, hostname: 'iwtc.ddongmy.com' },
  ]

  for (const otherSite of otherSites) {
    await assert.rejects(
      backfillSiteVisitSnapshots([snapshot, { ...snapshot, site: otherSite }]),
      /same Web Analytics site/,
    )
  }
})

// Optional integration check against a dedicated PostgreSQL test database with
// migrations 000 and 004 already applied. Uses only the repository's existing pg
// dependency. Fixture cleanup is restricted to the two generated account IDs.
const integrationDatabaseUrl = process.env.SITE_RUM_TEST_DATABASE_URL

test(
  'PostgreSQL에서 RUM 누적을 격리하고 재저장·오래된 응답·미래 행을 안전하게 처리한다',
  { skip: !integrationDatabaseUrl },
  async (t) => {
    assert.ok(integrationDatabaseUrl)
    assert.match(
      new URL(integrationDatabaseUrl).pathname,
      /test/i,
      'SITE_RUM_TEST_DATABASE_URL must target a dedicated test database',
    )

    const accountId = randomUUID().replaceAll('-', '')
    const otherAccountId = randomUUID().replaceAll('-', '')
    const testSite: WebAnalyticsSite = {
      accountId,
      siteTag: randomUUID().replaceAll('-', ''),
      hostname: 'main.rum-test.example',
    }
    const previousDatabaseUrl = process.env.DATABASE_URL
    await closePostgresPool()
    process.env.DATABASE_URL = integrationDatabaseUrl
    let tableAvailable = false

    t.after(async () => {
      try {
        if (tableAvailable) {
          await getPostgresPool().query(
            'DELETE FROM public.site_rum_visit_stats WHERE account_id = ANY($1::text[])',
            [[accountId, otherAccountId]],
          )
        }
      } finally {
        await closePostgresPool()
        if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL
        else process.env.DATABASE_URL = previousDatabaseUrl
      }
    })

    const schema = await getPostgresPool().query<{ relation: string | null }>(
      "SELECT to_regclass('public.site_rum_visit_stats')::text AS relation",
    )
    assert.ok(schema.rows[0]?.relation, 'Apply migration 004 to the test database first')
    tableAvailable = true

    const firstSnapshot = {
      site: testSite,
      visitDate: '2026-11-29',
      visits: 5,
      observedAt: new Date('2026-11-29T01:00:00.000Z'),
    }
    assert.deepEqual(await saveSiteVisitSnapshotAndGetTotal(firstSnapshot), {
      totalVisits: 5,
      totalSince: '2026-11-29',
    })
    assert.deepEqual(
      await saveSiteVisitSnapshotAndGetTotal({
        ...firstSnapshot,
        visits: 6,
        observedAt: new Date('2026-11-29T02:00:00.000Z'),
      }),
      { totalVisits: 6, totalSince: '2026-11-29' },
    )
    assert.deepEqual(
      await saveSiteVisitSnapshotAndGetTotal({
        ...firstSnapshot,
        visits: 999,
        observedAt: new Date('2026-11-29T01:30:00.000Z'),
      }),
      { totalVisits: 6, totalSince: '2026-11-29' },
    )

    const todaySnapshot = { site: testSite, visitDate: '2026-12-01', visits: 3, observedAt }
    assert.deepEqual(await saveSiteVisitSnapshotAndGetTotal(todaySnapshot), {
      totalVisits: 9,
      totalSince: '2026-11-29',
    })

    for (const otherSite of [
      { ...testSite, hostname: 'other.rum-test.example' },
      { ...testSite, siteTag: randomUUID().replaceAll('-', '') },
      { ...testSite, accountId: otherAccountId },
    ]) {
      assert.deepEqual(
        await saveSiteVisitSnapshotAndGetTotal({ ...todaySnapshot, site: otherSite, visits: 50 }),
        { totalVisits: 50, totalSince: '2026-12-01' },
      )
    }

    await finalizeSiteVisitSnapshot({
      ...firstSnapshot,
      visits: 7,
      observedAt: new Date('2026-12-01T09:00:00.000Z'),
    })
    await finalizeSiteVisitSnapshot({ ...firstSnapshot, visits: 999, observedAt })
    assert.deepEqual(await saveSiteVisitSnapshotAndGetTotal(todaySnapshot), {
      totalVisits: 10,
      totalSince: '2026-11-29',
    })

    const backfillSnapshots = [
      {
        site: testSite,
        visitDate: '2026-11-28',
        visits: 4,
        observedAt: new Date('2026-12-01T10:00:00.000Z'),
      },
      {
        site: testSite,
        visitDate: '2026-11-30',
        visits: 2,
        observedAt: new Date('2026-12-01T10:00:00.000Z'),
      },
    ]
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.deepEqual(await backfillSiteVisitSnapshots(backfillSnapshots), {
        queriedDays: 2,
        upsertedDays: 2,
        totalVisits: 16,
        totalSince: '2026-11-28',
      })
    }
    assert.deepEqual(
      await backfillSiteVisitSnapshots([{ ...backfillSnapshots[0], visits: 999, observedAt }]),
      { queriedDays: 1, upsertedDays: 0, totalVisits: 16, totalSince: '2026-11-28' },
    )

    // A later snapshot must not leak into an earlier as-of total.
    await saveSiteVisitSnapshotAndGetTotal({
      site: testSite,
      visitDate: '2026-12-02',
      visits: 1_000,
      observedAt: new Date('2026-12-03T08:00:00.000Z'),
    })
    assert.deepEqual(await saveSiteVisitSnapshotAndGetTotal(todaySnapshot), {
      totalVisits: 16,
      totalSince: '2026-11-28',
    })
  },
)
