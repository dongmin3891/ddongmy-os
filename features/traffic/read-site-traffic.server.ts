import 'server-only'
import { publicTrafficStatsSchema, type PublicTrafficStats } from './traffic-stats'

const analyticsOrigin = 'http://web-analytics.web-analytics.svc.cluster.local'

export async function readSiteTraffic(site: 'main' | 'iwtc'): Promise<PublicTrafficStats> {
  try {
    const response = await fetch(`${analyticsOrigin}/api/traffic/${site}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    })
    if (response.ok) return publicTrafficStatsSchema.parse(await response.json())
    await response.body?.cancel()
    console.warn('[traffic] Statistics service returned an error', { site, status: response.status })
  } catch {
    console.warn('[traffic] Could not read statistics', { site })
  }
  return { status: 'unavailable', checkedAt: new Date().toISOString() }
}
