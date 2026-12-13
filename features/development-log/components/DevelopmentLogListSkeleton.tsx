export default function DevelopmentLogListSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">개발 기록을 불러오는 중입니다.</span>
      <div
        aria-hidden="true"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-6 motion-safe:animate-pulse"
      >
        {[1, 2, 3].map((card) => (
          <div key={card} className="overflow-hidden rounded-xl border border-slate-700 bg-slate-800">
            <div className="aspect-video bg-slate-700" />
            <div className="space-y-4 p-6">
              <div className="h-6 w-4/5 rounded bg-slate-700" />
              <div className="h-4 rounded bg-slate-700" />
              <div className="h-4 w-2/3 rounded bg-slate-700" />
              <div className="h-4 w-1/3 rounded bg-slate-700" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
