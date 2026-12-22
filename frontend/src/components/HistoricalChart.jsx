import { useEffect, useRef } from 'react'
import { CandlestickSeries, LineSeries, LineStyle, TickMarkType, createChart, createSeriesMarkers } from 'lightweight-charts'
import { chartTheme } from './MetricChart'
import { researchGeometry } from './researchGeometry'

const colors = ['#578ff4', '#e19f42', '#20b78e', '#b985f3', '#f56f82', '#3fb2cd', '#9cab58']
const empty = []
const marketClock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const marketDateTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })

export default function HistoricalChart({ bars, range, type = 'line', indicators = empty, drawings = empty, research,
  onMarkerClick, onViewport, label = 'Historical price chart' }) {
  const host = useRef(null)
  const chartRef = useRef(null)
  const previousView = useRef(null)
  const selection = useRef(onMarkerClick)
  const viewport = useRef(onViewport)
  useEffect(() => { selection.current = onMarkerClick; viewport.current = onViewport }, [onMarkerClick, onViewport])
  useEffect(() => {
    const intraday = bars.some((bar) => bar.time % 86400 !== 0)
    const chart = createChart(host.current, {
      autoSize: true,
      timeScale: {
        lockVisibleTimeRangeOnResize: true,
        timeVisible: intraday,
        ...(intraday && { tickMarkFormatter: (time, kind) =>
          typeof time === 'number' && kind >= TickMarkType.Time ? marketClock.format(new Date(time * 1000)) : null }),
      },
      ...(intraday && { localization: { timeFormatter: (time) => marketDateTime.format(new Date(time * 1000)) + ' IST' } }),
    })
    const observer = chartTheme(chart, host.current)
    const main = type === 'candle' ? chart.addSeries(CandlestickSeries,
      { upColor: '#10b981', downColor: '#ef4444', wickUpColor: '#10b981', wickDownColor: '#ef4444', borderVisible: false })
      : chart.addSeries(LineSeries, { color: '#3b82f6', lineWidth: 2 })
    main.setData(type === 'candle' ? bars : bars.map(({ time, close }) => ({ time, value: close })))
    for (const price of drawings) main.createPriceLine({ price: Number(price), color: '#db9f52', lineWidth: 1, axisLabelVisible: true })
    let pane = 0
    const markers = []
    indicators.forEach((indicator, index) => {
      if (!indicator.series.some(({ data }) => data.length)) return
      const paneIndex = indicator.display === 'pane' ? ++pane : 0
      const display = indicator.visualSeries ?? indicator.series
      display.forEach(({ data, name }, line) => {
        if (!data.length) return
        const color = colors[(index + line) % colors.length]
        if (indicator.display === 'markers') {
          markers.push(...data.map(({ time }) => ({ time, position: 'aboveBar', shape: 'circle', color, text: name })))
        } else {
          const byTime = new Map(data.map((point) => [point.time, point]))
          chart.addSeries(LineSeries, { color, title: display.length === 1 ? indicator.label : name,
            lineWidth: 1, priceLineVisible: false, crosshairMarkerVisible: false }, paneIndex)
            .setData(bars.map(({ time }) => byTime.get(time) ?? { time }))
        }
      })
    })
    const geometry = researchGeometry()
    main.attachPrimitive(geometry)
    const state = { main, markers, markerSeries: createSeriesMarkers(main), researchMarkers: [], priceLines: [], geometry }
    chartRef.current = state
    const click = ({ hoveredObjectId, time }) => {
      const hit = state.researchMarkers.find((marker) => marker.id === hoveredObjectId)
        ?? state.researchMarkers.find((marker) => marker.time === time)
      if (hit) selection.current?.(hit.id)
    }
    let bounds
    const resizeViewport = (next) => {
      if (typeof next?.from === 'number' && typeof next.to === 'number') {
        bounds = next
        viewport.current?.(bounds)
      }
    }
    const scale = chart.timeScale()
    scale.subscribeVisibleTimeRangeChange(resizeViewport)
    chart.subscribeClick(click)
    chart.panes().forEach((item, index) => item.setStretchFactor(index === 0 ? 3 : 1))
    const first = bars[0].time
    const last = bars.at(-1).time
    const rangeStart = range ? Math.max(first, last - range * 86400) : first
    const defaultFirst = bars.find(({ time }) => time >= rangeStart).time
    const saved = previousView.current
    const restored = saved?.label === label && saved.range === range
      ? { from: Math.max(first, saved.bounds.from), to: Math.min(last, saved.bounds.to) } : null
    if (restored && restored.from < restored.to) scale.setVisibleRange(restored)
    else if (range && first < last) scale.setVisibleRange({ from: rangeStart, to: last })
    else scale.fitContent()
    return () => {
      if (bounds) {
        previousView.current = bounds.from !== defaultFirst || bounds.to !== last ? { bounds, label, range } : null
      }
      chart.unsubscribeClick(click)
      scale.unsubscribeVisibleTimeRangeChange(resizeViewport)
      observer.disconnect()
      chartRef.current = null
      main.detachPrimitive(geometry)
      chart.remove()
    }
  }, [bars, range, indicators, drawings, type, label])

  useEffect(() => {
    const state = chartRef.current
    if (!state) return
    state.researchMarkers = research?.markers ?? []
    const occupied = new Set(state.researchMarkers.map(({ time, position }) => time + position))
    const studyMarkers = state.markers.filter(({ time, position }) => !occupied.has(time + position))
    state.markerSeries.setMarkers([...studyMarkers, ...state.researchMarkers].sort((a, b) => a.time - b.time))
    state.geometry.setRows(research?.geometry ?? [])
    for (const level of state.priceLines) state.main.removePriceLine(level)
    state.priceLines = (research?.levels ?? []).map(([title, price, color = '#8d9aba']) => state.main.createPriceLine({
      price, title, color, lineWidth: 1, axisLabelVisible: true, lineStyle: LineStyle.Dashed,
    }))
  }, [bars, range, indicators, drawings, type, label, research])

  const panes = indicators.filter(({ display, series }) => display === 'pane' && series.some(({ data }) => data.length)).length
  return <div className="chart" style={panes ? { minHeight: 340 + panes * 95 } : undefined} ref={host} role="img" aria-label={label} />
}
