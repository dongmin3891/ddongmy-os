import { closePostgresPool } from '@/database/postgres.server'
import { backfillSiteTraffic } from '@/features/traffic/site-traffic-backfill.server'
import { parseTrafficSiteKey } from '@/features/traffic/web-analytics-site'

async function main() {
  try {
    const siteKey = parseTrafficSiteKey(process.env.CLOUDFLARE_TRAFFIC_SITE ?? 'main')
    const result = await backfillSiteTraffic({ siteKey })
    console.info('[traffic-backfill] Completed', { site: siteKey, ...result })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown backfill failure'
    console.error(`[traffic-backfill] Failed: ${message}`)
    process.exitCode = 1
  } finally {
    await closePostgresPool()
  }
}

void main()
