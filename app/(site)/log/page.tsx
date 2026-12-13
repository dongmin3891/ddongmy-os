import type { Metadata } from 'next'
import { Suspense } from 'react'
import PageIntro from '@/components/site/PageIntro'
import DevelopmentLogExplorer from '@/features/development-log/components/DevelopmentLogExplorer'
import DevelopmentLogList from '@/features/development-log/components/DevelopmentLogList'
import DevelopmentLogListSkeleton from '@/features/development-log/components/DevelopmentLogListSkeleton'
import {
  parseDevelopmentLogCategory,
  type DevelopmentLogCategory,
} from '@/features/development-log/development-log'
import {
  parseDevelopmentLogSort,
  sortDevelopmentLogListItems,
  type DevelopmentLogSort,
} from '@/features/development-log/development-log-list'
import { getDevelopmentLogViewStatsBatch } from '@/features/development-log/log-view-stats.server'
import { getDevelopmentLogSummaries } from '@/features/development-log/notion-development-logs.server'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Development Log',
  description: '개발 회고, 장애 분석, 기술 선택과 문제 해결 과정을 기록합니다.',
  alternates: { canonical: '/log' },
}

type DevelopmentLogPageProps = {
  searchParams: Promise<{
    category?: string | string[]
    sort?: string | string[]
  }>
}

export default async function DevelopmentLogPage({ searchParams }: DevelopmentLogPageProps) {
  const query = await searchParams
  const selectedCategory = parseDevelopmentLogCategory(query.category)
  const selectedSort = parseDevelopmentLogSort(query.sort)

  return (
    <div className="space-y-12">
      <PageIntro
        eyebrow="Development Log"
        title="만들고 운영하며 배운 것"
        description="결과만 나열하지 않고 가설, 확인한 증거, 선택과 해결 과정을 남깁니다."
      />
      <DevelopmentLogExplorer category={selectedCategory} sort={selectedSort}>
        <Suspense
          key={`${selectedCategory ?? 'all'}:${selectedSort}`}
          fallback={<DevelopmentLogListSkeleton />}
        >
          <LogResults category={selectedCategory} sort={selectedSort} />
        </Suspense>
      </DevelopmentLogExplorer>
    </div>
  )
}

type LogResultsProps = {
  category?: DevelopmentLogCategory
  sort: DevelopmentLogSort
}

async function LogResults({ category, sort }: LogResultsProps) {
  const logs = await getDevelopmentLogSummaries(category)

  let viewStatsByPostId: Awaited<ReturnType<typeof getDevelopmentLogViewStatsBatch>> | null = null
  try {
    viewStatsByPostId = await getDevelopmentLogViewStatsBatch(
      logs.filter((log) => log.status === 'published').map((log) => log.notionPageId),
    )
  } catch (error) {
    console.error('[log-views] Failed to read development log list view stats', error)
  }

  const listItems = logs.map((log) => ({
    log,
    viewStats:
      log.status === 'published'
        ? (viewStatsByPostId?.get(log.notionPageId) ?? null)
        : null,
  }))

  return (
    <DevelopmentLogList
      items={sortDevelopmentLogListItems(listItems, sort)}
      emptyMessage={category ? '선택한 분류에 공개된 개발 기록이 없습니다.' : undefined}
    />
  )
}
