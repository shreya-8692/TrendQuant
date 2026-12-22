import { useEffect, useRef } from 'react'
import { ColorType, HistogramSeries, LineSeries, createChart } from 'lightweight-charts'
import { EmptyState } from './Data'

export function chartTheme(chart, element) {
  function update() {
    const css = getComputedStyle(element)
    const border = css.getPropertyValue('--border').trim()
    chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: css.getPropertyValue('--panel').trim() },
        textColor: css.getPropertyValue('--muted').trim() },
      grid: { vertLines: { color: border }, horzLines: { color: border } },
      rightPriceScale: { borderColor: border }, timeScale: { borderColor: border },
    })
  }
  update()
  const observer = new MutationObserver(update)
  observer.observe(document.documentElement, { attributeFilter: ['data-theme'] })
  return observer
}

export default function MetricChart({ rows, field, label, histogram = false, dateField = 'market_time', suffix = '' }) {
  const element = useRef(null)
  const hasData = rows.some((row) => row[field] != null)
  useEffect(() => {
    if (!hasData) return
    const chart = createChart(element.current, { autoSize: true })
    const observer = chartTheme(chart, element.current)
    const series = chart.addSeries(histogram ? HistogramSeries : LineSeries, {
      color: '#438af5', lineWidth: 2, priceLineVisible: false,
      priceFormat: { type: 'custom', formatter: (value) => value.toLocaleString('en-IN', { maximumFractionDigits: 2 }) + suffix },
    })
    series.setData(rows.map((row) => {
      const time = row[dateField].slice(0, 10)
      const value = row[field] == null ? null : Number(row[field])
      return value == null ? { time } : histogram ? { time, value, color: value < 0 ? '#f06064' : '#15a985' } : { time, value }
    }).sort((a, b) => a.time.localeCompare(b.time)))
    chart.timeScale().fitContent()
    return () => { observer.disconnect(); chart.remove() }
  }, [hasData, rows, field, histogram, dateField, suffix])
  return hasData ? <div className="metric-chart" ref={element} aria-label={label} role="img" /> :
    <EmptyState>Insufficient history for this chart.</EmptyState>
}
