import { getCloudflareTrafficReadiness } from '@/features/traffic/cloudflare-traffic.server'

async function main() {
  try {
    // This only reads Cloudflare. It never creates a database snapshot.
    const result = await getCloudflareTrafficReadiness()
    console.info('[traffic-verify] Web Analytics is ready', result)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown verification failure'
    console.error(`[traffic-verify] Failed: ${message}`)
    process.exitCode = 1
  }
}

void main()
