import 'server-only'
import { z } from 'zod'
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
  type CloudflareTrafficCounts,
  type CloudflareTrafficDatasetSettings,
  type CompletedDayTrafficQueryWindow,
  type TrafficTimeRange,
} from './cloudflare-traffic'
import { saveSiteVisitSnapshotAndGetTotal } from './site-visit-stats.server'
import type { PublicTrafficStats } from './traffic-stats'
import { trafficSites, type TrafficSiteKey, type WebAnalyticsSite } from './web-analytics-site'

const CLOUDFLARE_GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql'
const TRAFFIC_REQUEST_TIMEOUT_MS = 10_000

const cloudflareTrafficEnvironmentSchema = z.object({
  CLOUDFLARE_ANALYTICS_API_TOKEN: z.string().trim().min(1),
  CLOUDFLARE_ACCOUNT_ID: z.string().trim().min(1),
  CLOUDFLARE_WEB_ANALYTICS_SITE_TAG: z.string().trim().min(1),
})

type CloudflareTrafficConfig = {
  apiToken: string
  site: WebAnalyticsSite
}

export type CloudflareTrafficReadOptions = {
  observedAt?: Date
  siteKey?: TrafficSiteKey
}

class CloudflareTrafficResponseError extends Error {
  constructor(readonly status: number) {
    super(`Cloudflare Web Analytics request failed with status ${status}`)
  }
}

const trafficQuery = `
  query WebAnalyticsVisits(
    $accountTag: string!
    $siteTag: string!
    $hostname: string!
    $startsAt: Time!
    $endsAt: Time!
  ) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        visits: rumPageloadEventsAdaptiveGroups(
          limit: 1
          filter: {
            siteTag: $siteTag
            requestHost: $hostname
            bot: 0
            datetime_geq: $startsAt
            datetime_lt: $endsAt
          }
        ) {
          sum {
            visits
          }
        }
      }
    }
  }
`

const trafficDatasetSettingsQuery = `
  query WebAnalyticsSettings($accountTag: string!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        settings {
          rumPageloadEventsAdaptiveGroups {
            enabled
            notOlderThan
            maxDuration
          }
        }
      }
    }
  }
`

function getCloudflareTrafficConfig(siteKey: TrafficSiteKey): CloudflareTrafficConfig | undefined {
  const siteDefinition = trafficSites[siteKey]
  const siteTag = process.env[siteDefinition.siteTagEnvironmentKey]
  // An unconfigured optional site never falls back to the main site's tag.
  if (siteKey !== 'main' && siteTag === undefined) return undefined

  const hasAnyConfig =
    process.env.CLOUDFLARE_ANALYTICS_API_TOKEN ||
    process.env.CLOUDFLARE_ACCOUNT_ID ||
    siteTag

  if (!hasAnyConfig) return undefined

  const result = cloudflareTrafficEnvironmentSchema.safeParse({
    CLOUDFLARE_ANALYTICS_API_TOKEN: process.env.CLOUDFLARE_ANALYTICS_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_WEB_ANALYTICS_SITE_TAG: siteTag,
  })
  if (!result.success) {
    const invalidKeys = [...new Set(result.error.issues.map((issue) =>
      issue.path[0] === 'CLOUDFLARE_WEB_ANALYTICS_SITE_TAG'
        ? siteDefinition.siteTagEnvironmentKey
        : issue.path[0],
    ))]
    throw new Error(`Invalid Cloudflare Web Analytics configuration: ${invalidKeys.join(', ')}`)
  }

  return {
    apiToken: result.data.CLOUDFLARE_ANALYTICS_API_TOKEN,
    site: {
      accountId: result.data.CLOUDFLARE_ACCOUNT_ID,
      siteTag: result.data.CLOUDFLARE_WEB_ANALYTICS_SITE_TAG,
      hostname: siteDefinition.hostname,
    },
  }
}

function requireCloudflareTrafficConfig(siteKey: TrafficSiteKey) {
  const config = getCloudflareTrafficConfig(siteKey)
  if (!config) throw new Error('Cloudflare Web Analytics configuration is required')
  return config
}

export function getConfiguredTrafficSiteKeys(): TrafficSiteKey[] {
  const siteKeys: TrafficSiteKey[] = ['main']
  if (process.env.CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG?.trim()) siteKeys.push('iwtc')
  return siteKeys
}

async function readRequiredJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error) {
    if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) {
      throw error
    }
    // JSON parser errors may include response text, so do not retain their cause.
    throw new Error('Cloudflare Web Analytics returned an invalid JSON response')
  }
}

async function requestCloudflareAnalytics({
  config,
  query,
  variables,
}: {
  config: CloudflareTrafficConfig
  query: string
  variables: Record<string, string>
}): Promise<unknown> {
  const response = await fetch(CLOUDFLARE_GRAPHQL_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${config.apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query,
      variables: { accountTag: config.site.accountId, ...variables },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(TRAFFIC_REQUEST_TIMEOUT_MS),
  })

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new CloudflareTrafficResponseError(response.status)
  }

  return readRequiredJson(response)
}

async function readCloudflareTrafficSettings(config: CloudflareTrafficConfig) {
  const body = await requestCloudflareAnalytics({
    config,
    query: trafficDatasetSettingsQuery,
    variables: {},
  })
  return parseCloudflareTrafficDatasetSettings(body)
}

async function readCloudflareVisitsInWindow({
  config,
  settings,
  queryWindow,
  observedAt,
}: {
  config: CloudflareTrafficConfig
  settings: CloudflareTrafficDatasetSettings
  queryWindow: TrafficTimeRange
  observedAt: Date
}): Promise<number> {
  assertTrafficWindowWithinRetention({
    queryWindow,
    observedAt,
    notOlderThanSeconds: settings.notOlderThanSeconds,
  })
  const chunks = splitTrafficQueryWindow({
    queryWindow,
    maxDurationSeconds: settings.maxDurationSeconds,
  })
  const counts: number[] = []

  for (const chunk of chunks) {
    const body = await requestCloudflareAnalytics({
      config,
      query: trafficQuery,
      variables: {
        siteTag: config.site.siteTag,
        hostname: config.site.hostname,
        startsAt: chunk.startsAt,
        endsAt: chunk.endsAt,
      },
    })
    counts.push(parseCloudflareVisits(body))
  }

  return sumVisitCounts(counts)
}

async function readCloudflareTraffic({
  config,
  observedAt,
}: {
  config: CloudflareTrafficConfig
  observedAt: Date
}): Promise<{
  settings: CloudflareTrafficDatasetSettings
  counts: CloudflareTrafficCounts
}> {
  const settings = await readCloudflareTrafficSettings(config)
  const queryWindow = getSeoulTrafficQueryWindow(observedAt)
  assertTrafficWindowWithinRetention({
    queryWindow: {
      startsAt: queryWindow.lastThirtyDaysStartAt,
      endsAt: queryWindow.endsAt,
    },
    observedAt,
    notOlderThanSeconds: settings.notOlderThanSeconds,
  })
  const todayVisits = await readCloudflareVisitsInWindow({
    config,
    settings,
    queryWindow: { startsAt: queryWindow.todayStartsAt, endsAt: queryWindow.endsAt },
    observedAt,
  })
  const previousDaysVisits = await readCloudflareVisitsInWindow({
    config,
    settings,
    queryWindow: {
      startsAt: queryWindow.lastThirtyDaysStartAt,
      endsAt: queryWindow.todayStartsAt,
    },
    observedAt,
  })

  return {
    settings,
    counts: {
      todayVisits,
      lastThirtyDaysVisits: sumVisitCounts([previousDaysVisits, todayVisits]),
    },
  }
}

function getSafeErrorMetadata(error: unknown) {
  return error instanceof CloudflareTrafficResponseError
    ? { status: error.status }
    : { type: error instanceof Error ? error.name : 'UnknownError' }
}

async function readCloudflareTrafficStats(siteKey: TrafficSiteKey = 'main'): Promise<PublicTrafficStats> {
  const checkedAt = new Date()

  try {
    const config = getCloudflareTrafficConfig(siteKey)
    if (!config) return { status: 'unavailable', checkedAt: checkedAt.toISOString() }

    const { counts } = await readCloudflareTraffic({ config, observedAt: checkedAt })
    let totalVisits: number | null = null
    let totalSince: string | null = null

    try {
      const totals = await saveSiteVisitSnapshotAndGetTotal({
        site: config.site,
        visitDate: getSeoulVisitDate(checkedAt),
        visits: counts.todayVisits,
        observedAt: checkedAt,
      })
      totalVisits = totals.totalVisits
      totalSince = totals.totalSince
    } catch (error) {
      console.error('[traffic] Site visit snapshot is unavailable', getSafeErrorMetadata(error))
    }

    return {
      status: 'available',
      todayVisits: counts.todayVisits,
      lastThirtyDaysVisits: counts.lastThirtyDaysVisits,
      totalVisits,
      totalSince,
      checkedAt: checkedAt.toISOString(),
    }
  } catch (error) {
    console.error('[traffic] Cloudflare Web Analytics is unavailable', getSafeErrorMetadata(error))
    return { status: 'unavailable', checkedAt: checkedAt.toISOString() }
  }
}

export async function getCloudflareTrafficReadiness({
  observedAt = new Date(),
  siteKey = 'main',
}: CloudflareTrafficReadOptions = {}) {
  const config = requireCloudflareTrafficConfig(siteKey)
  const { settings, counts } = await readCloudflareTraffic({ config, observedAt })

  return {
    hostname: config.site.hostname,
    settings,
    todayVisits: counts.todayVisits,
    lastThirtyDaysVisits: counts.lastThirtyDaysVisits,
    checkedAt: observedAt.toISOString(),
  }
}

export type CloudflareVisitSnapshot = {
  site: WebAnalyticsSite
  visitDate: string
  visits: number
  observedAt: Date
}

export async function getYesterdayCloudflareVisitSnapshot(
  { observedAt = new Date(), siteKey = 'main' }: CloudflareTrafficReadOptions = {},
): Promise<CloudflareVisitSnapshot> {
  const config = requireCloudflareTrafficConfig(siteKey)
  const settings = await readCloudflareTrafficSettings(config)
  const queryWindow = getSeoulYesterdayTrafficQueryWindow(observedAt)
  const visits = await readCloudflareVisitsInWindow({ config, settings, queryWindow, observedAt })

  return {
    site: config.site,
    visitDate: queryWindow.visitDate,
    visits,
    observedAt,
  }
}

export class CloudflareTrafficBackfillDateError extends Error {
  constructor(
    readonly visitDate: string,
    options: ErrorOptions,
  ) {
    super(`Cloudflare Web Analytics backfill failed for ${visitDate}`, options)
  }
}

export async function collectCloudflareTrafficBackfillSnapshots({
  site,
  queryWindows,
  observedAt,
  getVisits,
}: {
  site: WebAnalyticsSite
  queryWindows: CompletedDayTrafficQueryWindow[]
  observedAt: Date
  getVisits: (queryWindow: CompletedDayTrafficQueryWindow) => Promise<number>
}): Promise<CloudflareVisitSnapshot[]> {
  const snapshots: CloudflareVisitSnapshot[] = []

  for (const queryWindow of queryWindows) {
    try {
      snapshots.push({
        site,
        visitDate: queryWindow.visitDate,
        visits: await getVisits(queryWindow),
        observedAt,
      })
    } catch (cause) {
      throw new CloudflareTrafficBackfillDateError(queryWindow.visitDate, { cause })
    }
  }

  return snapshots
}

export async function getCloudflareTrafficBackfillSnapshots(
  { observedAt = new Date(), siteKey = 'main' }: CloudflareTrafficReadOptions = {},
): Promise<CloudflareVisitSnapshot[]> {
  const config = requireCloudflareTrafficConfig(siteKey)
  const settings = await readCloudflareTrafficSettings(config)
  const queryWindows = getSeoulCompletedDayTrafficQueryWindows({
    now: observedAt,
    notOlderThanSeconds: settings.notOlderThanSeconds,
  })

  if (queryWindows.length === 0) {
    throw new Error('Cloudflare Web Analytics has no completed KST days available for backfill')
  }

  return collectCloudflareTrafficBackfillSnapshots({
    site: config.site,
    queryWindows,
    observedAt,
    getVisits: (queryWindow) =>
      readCloudflareVisitsInWindow({ config, settings, queryWindow, observedAt }),
  })
}

export const getCloudflareTrafficStats = readCloudflareTrafficStats
