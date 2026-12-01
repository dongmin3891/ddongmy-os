import 'server-only'
import { z } from 'zod'
import { getPostgresPool } from '@/database/postgres.server'
import { getSeoulVisitDate } from './cloudflare-traffic'
import { webAnalyticsSiteSchema, type WebAnalyticsSite } from './web-analytics-site'

const siteVisitTotalRowSchema = z.object({
  total_visits: z.string().regex(/^\d+$/),
})

const siteVisitTotalsRowSchema = siteVisitTotalRowSchema.extend({
  total_since: z.iso.date(),
})

const siteVisitSnapshotSchema = z
  .object({
    site: webAnalyticsSiteSchema,
    visitDate: z.iso.date(),
    visits: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    observedAt: z.date(),
  })
  .refine((snapshot) => snapshot.visitDate <= getSeoulVisitDate(snapshot.observedAt), {
    message: 'A site visit snapshot cannot represent a future KST date',
    path: ['visitDate'],
  })

const completedSiteVisitSnapshotSchema = siteVisitSnapshotSchema.refine(
  (snapshot) => snapshot.visitDate < getSeoulVisitDate(snapshot.observedAt),
  {
    message: 'Only completed KST dates can be finalized or backfilled',
    path: ['visitDate'],
  },
)

const upsertSiteVisitSnapshotSql = `
  INSERT INTO public.site_rum_visit_stats (
    account_id,
    site_tag,
    hostname,
    visit_date,
    visits,
    observed_at
  )
  VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (account_id, site_tag, hostname, visit_date)
  DO UPDATE SET
    visits = EXCLUDED.visits,
    observed_at = EXCLUDED.observed_at
  WHERE site_rum_visit_stats.observed_at <= EXCLUDED.observed_at
`

const getSiteVisitTotalSql = `
  SELECT
    COALESCE(SUM(visits), 0)::text AS total_visits,
    MIN(visit_date)::text AS total_since
  FROM public.site_rum_visit_stats
  WHERE account_id = $1
    AND site_tag = $2
    AND hostname = $3
    AND visit_date <= $4::date
`

const finalizeSiteVisitSnapshotSql = `
  INSERT INTO public.site_rum_visit_stats (
    account_id,
    site_tag,
    hostname,
    visit_date,
    visits,
    observed_at,
    finalized_at
  )
  VALUES ($1, $2, $3, $4, $5, $6, $6)
  ON CONFLICT (account_id, site_tag, hostname, visit_date)
  DO UPDATE SET
    visits = EXCLUDED.visits,
    observed_at = EXCLUDED.observed_at,
    finalized_at = EXCLUDED.finalized_at
  WHERE site_rum_visit_stats.observed_at <= EXCLUDED.observed_at
`

const backfillSiteVisitSnapshotSql = `
  INSERT INTO public.site_rum_visit_stats (
    account_id,
    site_tag,
    hostname,
    visit_date,
    visits,
    observed_at,
    finalized_at
  )
  VALUES ($1, $2, $3, $4, $5, $6, $6)
  ON CONFLICT (account_id, site_tag, hostname, visit_date)
  DO UPDATE SET
    visits = EXCLUDED.visits,
    observed_at = EXCLUDED.observed_at,
    finalized_at = EXCLUDED.finalized_at
  WHERE site_rum_visit_stats.observed_at <= EXCLUDED.observed_at
`

type SaveSiteVisitSnapshotInput = {
  site: WebAnalyticsSite
  visitDate: string
  visits: number
  observedAt: Date
}

export type FinalizeSiteVisitSnapshotInput = SaveSiteVisitSnapshotInput

export type SiteVisitTotals = {
  totalVisits: number
  // Earliest stored date, not a claim that every intervening date has been collected.
  totalSince: string
}

export type BackfillSiteVisitSnapshotsResult = {
  queriedDays: number
  upsertedDays: number
  totalVisits: number
  totalSince: string
}

export function parseSiteVisitTotalRow(value: unknown) {
  const row = siteVisitTotalRowSchema.parse(value)
  const totalVisits = BigInt(row.total_visits)

  if (totalVisits > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Site visit total exceeds the safe integer range')
  }

  return Number(totalVisits)
}

export function parseSiteVisitTotalsRow(value: unknown): SiteVisitTotals {
  const row = siteVisitTotalsRowSchema.parse(value)

  return {
    totalVisits: parseSiteVisitTotalRow(row),
    totalSince: row.total_since,
  }
}

function snapshotQueryValues(snapshot: SaveSiteVisitSnapshotInput) {
  return [
    snapshot.site.accountId,
    snapshot.site.siteTag,
    snapshot.site.hostname,
    snapshot.visitDate,
    snapshot.visits,
    snapshot.observedAt,
  ]
}

function totalQueryValues(site: WebAnalyticsSite, observedAt: Date) {
  return [site.accountId, site.siteTag, site.hostname, getSeoulVisitDate(observedAt)]
}

export async function saveSiteVisitSnapshotAndGetTotal(
  input: SaveSiteVisitSnapshotInput,
): Promise<SiteVisitTotals> {
  const snapshot = siteVisitSnapshotSchema.parse(input)
  const client = await getPostgresPool().connect()

  try {
    await client.query('BEGIN')
    await client.query(upsertSiteVisitSnapshotSql, snapshotQueryValues(snapshot))

    const result = await client.query(
      getSiteVisitTotalSql,
      totalQueryValues(snapshot.site, snapshot.observedAt),
    )
    if (result.rows.length !== 1) {
      throw new Error(`Expected one site visit total row, received ${result.rows.length}`)
    }

    const totals = parseSiteVisitTotalsRow(result.rows[0])
    await client.query('COMMIT')
    return totals
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('[traffic] Failed to roll back site visit snapshot', rollbackError)
    }

    throw error
  } finally {
    client.release()
  }
}

export async function finalizeSiteVisitSnapshot(input: FinalizeSiteVisitSnapshotInput) {
  const snapshot = completedSiteVisitSnapshotSchema.parse(input)
  await getPostgresPool().query(finalizeSiteVisitSnapshotSql, snapshotQueryValues(snapshot))
}

export async function backfillSiteVisitSnapshots(
  snapshots: FinalizeSiteVisitSnapshotInput[],
): Promise<BackfillSiteVisitSnapshotsResult> {
  if (snapshots.length === 0) throw new Error('At least one site visit snapshot is required')

  const validatedSnapshots = snapshots.map((snapshot) =>
    completedSiteVisitSnapshotSchema.parse(snapshot),
  )
  const site = validatedSnapshots[0].site
  if (
    validatedSnapshots.some(
      (snapshot) =>
        snapshot.site.accountId !== site.accountId ||
        snapshot.site.siteTag !== site.siteTag ||
        snapshot.site.hostname !== site.hostname,
    )
  ) {
    throw new Error('All backfill snapshots must belong to the same Web Analytics site')
  }

  const latestObservedAt = new Date(
    Math.max(...validatedSnapshots.map((snapshot) => snapshot.observedAt.getTime())),
  )
  const client = await getPostgresPool().connect()

  try {
    await client.query('BEGIN')
    let upsertedDays = 0
    for (const snapshot of validatedSnapshots) {
      const result = await client.query(backfillSiteVisitSnapshotSql, snapshotQueryValues(snapshot))
      upsertedDays += result.rowCount ?? 0
    }

    const totalResult = await client.query(
      getSiteVisitTotalSql,
      totalQueryValues(site, latestObservedAt),
    )
    if (totalResult.rows.length !== 1) {
      throw new Error(`Expected one site visit total row, received ${totalResult.rows.length}`)
    }

    const totals = parseSiteVisitTotalsRow(totalResult.rows[0])
    await client.query('COMMIT')

    return {
      queriedDays: snapshots.length,
      upsertedDays,
      ...totals,
    }
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('[traffic-backfill] Failed to roll back site visit snapshots', rollbackError)
    }

    throw error
  } finally {
    client.release()
  }
}
