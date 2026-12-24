/** Shimmer placeholders shown while data loads — shaped like the content they replace. */

export function SkeletonList({ rows = 3, height = 68 }: { rows?: number; height?: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="skeleton" style={{ height }} />
      ))}
    </div>
  )
}

/** Home's shape: head, the two start cards, the action lane, current and scheduled jobs, the calendar, recent jobs. */
export function SkeletonDashboard() {
  return (
    <div className="board" aria-busy="true" aria-label="Loading the dashboard">
      <div className="board-head">
        <div className="skeleton h-[46px] w-44" />
        <div className="skeleton h-11 w-28" />
      </div>
      <div className="starts">
        <div className="skeleton h-[72px]" />
        <div className="skeleton h-[72px]" />
      </div>
      <div className="lane">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="skeleton h-11" />
        ))}
      </div>
      <div className="skeleton today-sec h-[150px]" />
      <div className="skeleton today-sec h-[150px]" />
      {/* .cal carries the calendar's board slot (full width, after the lists). */}
      <div className="skeleton cal h-[44px]" />
      <div className="recent">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="skeleton h-[72px]" />
        ))}
      </div>
    </div>
  )
}
