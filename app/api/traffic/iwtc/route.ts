import { getCloudflareTrafficStats } from '@/features/traffic/cloudflare-traffic.server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET() {
  // The site is fixed by this route, never by user-supplied query parameters.
  const trafficStats = await getCloudflareTrafficStats('iwtc')

  return Response.json(trafficStats, {
    status: trafficStats.status === 'available' ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  })
}
