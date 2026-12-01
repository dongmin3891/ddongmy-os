import 'server-only'
import {
  getYesterdayCloudflareVisitSnapshot,
  getConfiguredTrafficSiteKeys,
  type CloudflareTrafficReadOptions,
  type CloudflareVisitSnapshot,
} from './cloudflare-traffic.server'
import {
  finalizeSiteVisitSnapshot,
  type FinalizeSiteVisitSnapshotInput,
} from './site-visit-stats.server'
import type { TrafficSiteKey } from './web-analytics-site'

type SiteVisitFinalizationDependencies = {
  getYesterdaySnapshot: (options: Required<CloudflareTrafficReadOptions>) => Promise<CloudflareVisitSnapshot>
  saveFinalizedSnapshot: (snapshot: FinalizeSiteVisitSnapshotInput) => Promise<void>
}

const defaultDependencies: SiteVisitFinalizationDependencies = {
  getYesterdaySnapshot: getYesterdayCloudflareVisitSnapshot,
  saveFinalizedSnapshot: finalizeSiteVisitSnapshot,
}

export async function finalizeYesterdaySiteVisits(
  { observedAt = new Date(), siteKey = 'main' }: CloudflareTrafficReadOptions = {},
  dependencies = defaultDependencies,
) {
  const snapshot = await dependencies.getYesterdaySnapshot({ observedAt, siteKey })
  await dependencies.saveFinalizedSnapshot(snapshot)

  return snapshot
}

type ConfiguredSitesFinalizationDependencies = {
  getSiteKeys: () => TrafficSiteKey[]
  finalizeSite: (options: Required<CloudflareTrafficReadOptions>) => Promise<CloudflareVisitSnapshot>
}

export async function finalizeYesterdayConfiguredSites(
  observedAt = new Date(),
  dependencies: ConfiguredSitesFinalizationDependencies = {
    getSiteKeys: getConfiguredTrafficSiteKeys,
    finalizeSite: finalizeYesterdaySiteVisits,
  },
) {
  const siteKeys = dependencies.getSiteKeys()
  // A failed site must not prevent the other site from saving its completed day.
  const results = await Promise.allSettled(siteKeys.map((siteKey) =>
    dependencies.finalizeSite({ observedAt, siteKey }),
  ))
  const snapshots: CloudflareVisitSnapshot[] = []
  const failedSites: TrafficSiteKey[] = []
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') snapshots.push(result.value)
    else failedSites.push(siteKeys[index])
  }
  return { snapshots, failedSites }
}
