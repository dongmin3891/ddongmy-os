'use client'

import { useEffect, useState } from 'react'
import {
  publicTrafficStatsSchema,
  type PublicTrafficStats,
} from '../traffic-stats'

const visitNumberFormatter = new Intl.NumberFormat('ko-KR')

export default function TrafficSummary() {
  const [trafficStats, setTrafficStats] = useState<PublicTrafficStats>()

  useEffect(() => {
    const controller = new AbortController()

    async function loadTrafficStats() {
      try {
        const response = await fetch('/api/traffic', { signal: controller.signal })
        if (!response.ok) throw new Error(`Traffic request failed with ${response.status}`)

        setTrafficStats(publicTrafficStatsSchema.parse(await response.json()))
      } catch {
        if (controller.signal.aborted) return
        setTrafficStats({ status: 'unavailable', checkedAt: new Date().toISOString() })
      }
    }

    void loadTrafficStats()

    return () => controller.abort()
  }, [])

  if (!trafficStats || trafficStats.status === 'unavailable') return null

  const hasTotalVisits = trafficStats.totalVisits !== null

  return (
    <div className="mt-5 border-y border-slate-800 py-4" aria-live="polite">
      <dl className={`grid grid-cols-2 gap-4 ${hasTotalVisits ? 'sm:grid-cols-3' : ''}`}>
        <div>
          <dt className="text-xs text-slate-500">오늘 방문</dt>
          <dd className="mt-1 font-mono text-lg font-bold text-white">
            {visitNumberFormatter.format(trafficStats.todayVisits)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">최근 30일 방문</dt>
          <dd className="mt-1 font-mono text-lg font-bold text-white">
            {visitNumberFormatter.format(trafficStats.lastThirtyDaysVisits)}
          </dd>
        </div>
        {trafficStats.totalVisits !== null && (
          <div>
            <dt className="text-xs text-slate-500">누적 방문</dt>
            <dd className="mt-1 font-mono text-lg font-bold text-white">
              {visitNumberFormatter.format(trafficStats.totalVisits)}
            </dd>
          </div>
        )}
      </dl>
      <p className="mt-3 text-xs text-slate-500">
        Cloudflare Web Analytics · 봇 제외 · 한국 시간 기준
        {trafficStats.totalSince !== null && (
          <span className="mt-1 block">
            누적 집계: {trafficStats.totalSince.replaceAll('-', '.')}부터
          </span>
        )}
      </p>
    </div>
  )
}
