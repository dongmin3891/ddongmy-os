import { finalizeYesterdayConfiguredSites } from '@/features/traffic/site-visit-finalization.server'
import {
  getSiteTrafficFinalizeSecret,
  hasValidTrafficFinalizeAuthorization,
} from '@/features/traffic/traffic-finalize-auth.server'

export const runtime = 'nodejs'

const responseHeaders = {
  'Cache-Control': 'no-store',
}

export async function POST(request: Request) {
  let expectedSecret: string

  try {
    expectedSecret = getSiteTrafficFinalizeSecret()
  } catch (error) {
    console.error('[traffic-finalize] Authentication configuration is unavailable', error)
    return Response.json({ status: 'unavailable' }, { status: 503, headers: responseHeaders })
  }

  if (
    !hasValidTrafficFinalizeAuthorization(
      request.headers.get('authorization'),
      expectedSecret,
    )
  ) {
    console.warn('[traffic-finalize] Rejected unauthorized request')
    return Response.json({ status: 'unauthorized' }, { status: 401, headers: responseHeaders })
  }

  try {
    const result = await finalizeYesterdayConfiguredSites()
    const sites = result.snapshots.map((snapshot) => ({
      hostname: snapshot.site.hostname,
      visitDate: snapshot.visitDate,
      visits: snapshot.visits,
    }))

    if (result.failedSites.length > 0) {
      console.error('[traffic-finalize] Some sites could not be finalized', {
        failedSites: result.failedSites,
      })
      return Response.json(
        { status: 'unavailable', sites, failedSites: result.failedSites },
        { status: 503, headers: responseHeaders },
      )
    }
    console.info('[traffic-finalize] Finalized daily site visits', { sites })

    return Response.json(
      {
        status: 'finalized',
        sites,
      },
      { headers: responseHeaders },
    )
  } catch (error) {
    console.error('[traffic-finalize] Failed to finalize daily site visits', {
      type: error instanceof Error ? error.name : 'UnknownError',
    })
    return Response.json({ status: 'unavailable' }, { status: 503, headers: responseHeaders })
  }
}
