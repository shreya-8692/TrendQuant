import { lazy, Suspense } from 'react'
import { EmptyState, LoadingSkeleton } from './Data'

const HistoricalChart = lazy(() => import('./HistoricalChart'))
const ranges = [['1W', 7], ['1M', 30], ['3M', 91], ['1Y', 365], ['All', null]]

export function ChartPlaceholder({ children = 'Historical chart data unavailable.' }) {
  return <div className="chart-placeholder"><EmptyState>{children}</EmptyState></div>
}

export function StockChart({ bars, range = 'All', ...options }) {
  if (!bars?.length) return <ChartPlaceholder>Insufficient historical data for this chart.</ChartPlaceholder>
  const days = ranges.find(([name]) => name === range)?.[1]
  return <Suspense fallback={<div className="chart-placeholder"><LoadingSkeleton /></div>}>
    <HistoricalChart bars={bars} range={days} {...options} />
  </Suspense>
}
