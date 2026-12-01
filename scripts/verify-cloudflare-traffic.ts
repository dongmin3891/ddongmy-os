import { getCloudflareTrafficReadiness } from '@/features/traffic/cloudflare-traffic.server'
import { parseTrafficSiteKey } from '@/features/traffic/web-analytics-site'

async function main() {
  try {
    // This only reads Cloudflare. It never creates a database snapshot.
    const siteKey = parseTrafficSiteKey(process.env.CLOUDFLARE_TRAFFIC_SITE ?? 'main')
    const result = await getCloudflareTrafficReadiness({ siteKey })
    console.info('[traffic-verify] Web Analytics is ready', result)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown verification failure'
    console.error(`[traffic-verify] Failed: ${message}`)
    process.exitCode = 1
  }
}

void main()
