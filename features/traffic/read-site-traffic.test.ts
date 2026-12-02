import assert from 'node:assert/strict'
import test from 'node:test'
import { GET as main } from '../../app/api/traffic/route'
import { GET as iwtc } from '../../app/api/traffic/iwtc/route'

const stats = {
  status: 'available',
  todayVisits: 2,
  lastThirtyDaysVisits: 12,
  totalVisits: 25,
  totalSince: '2026-06-02',
  checkedAt: '2026-12-02T10:20:00.000Z',
}

for (const [site, get, unavailableStatus] of [['main', main, 200], ['iwtc', iwtc, 503]] as const) {
  test(`${site} 경로는 전용 통계 API 응답을 전달한다`, async (t) => {
    const requests: string[] = []
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      requests.push(url)
      return Response.json(stats)
    })
    const response = await get()
    assert.deepEqual(requests, [`http://web-analytics.web-analytics.svc.cluster.local/api/traffic/${site}`])
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(await response.json(), stats)
  })

  test(`${site} 경로는 통계 API 장애 시 기존 unavailable 계약을 유지한다`, async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
    const response = await get()
    assert.equal(response.status, unavailableStatus)
    assert.equal((await response.json()).status, 'unavailable')
  })
}
