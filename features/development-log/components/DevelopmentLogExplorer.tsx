'use client'

import { useRouter } from 'next/navigation'
import { startTransition, useOptimistic, type ReactNode } from 'react'
import type { DevelopmentLogCategory } from '../development-log'
import { getDevelopmentLogListHref, type DevelopmentLogSort } from '../development-log-list'
import DevelopmentLogCategoryFilter from './DevelopmentLogCategoryFilter'
import DevelopmentLogListSkeleton from './DevelopmentLogListSkeleton'
import DevelopmentLogSortFilter from './DevelopmentLogSortFilter'

type LogFilters = {
  category?: DevelopmentLogCategory
  sort: DevelopmentLogSort
}

export default function DevelopmentLogExplorer({
  category,
  sort,
  children,
}: LogFilters & { children: ReactNode }) {
  const router = useRouter()
  const [filters, setFilters] = useOptimistic<LogFilters>({ category, sort })
  const isNavigating = filters.category !== category || filters.sort !== sort

  function navigate(next: LogFilters) {
    if (next.category === filters.category && next.sort === filters.sort) return

    startTransition(() => {
      setFilters(next)
      router.push(getDevelopmentLogListHref(next), { scroll: false })
    })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <DevelopmentLogCategoryFilter
          selectedCategory={filters.category}
          selectedSort={filters.sort}
          onSelect={(category) => navigate({ ...filters, category })}
        />
        <DevelopmentLogSortFilter
          selectedCategory={filters.category}
          selectedSort={filters.sort}
          onSelect={(sort) => navigate({ ...filters, sort })}
        />
      </div>
      {isNavigating ? <DevelopmentLogListSkeleton /> : children}
    </div>
  )
}
