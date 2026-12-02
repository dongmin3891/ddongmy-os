import { readSiteTraffic } from '@/features/traffic/read-site-traffic.server'

export const dynamic = 'force-dynamic'

export async function GET() {
  const trafficStats = await readSiteTraffic('main')

  return Response.json(trafficStats, {
    headers: {
      'Cache-Control': 'no-store',
    },
  })
}
