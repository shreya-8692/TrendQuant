import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Maximize, Plus, X } from 'lucide-react'
import { read } from '../api/api'
import { readPaper } from '../api/paperService'
import { getCandles } from '../api/stockService'
import { usePaper, usePaperCommand, usePaperResource } from './PaperSession'
import { DataState, EmptyState, Panel, marketDate, marketFetchedAt, useResource } from './Data'
import { ChartPlaceholder, StockChart } from './StockChart'
import { AnalysisDetails, PatternAnalysisPanel } from './Intelligence'
import { overlays, probability, visibleBars, visibleSignals } from './researchChart'
import { getResearchHistory, refreshResearchMarketData } from '../api/intelligenceService'

const defaults = { interval: '1d', range: '3m', from: null, to: null, type: 'candle', indicators: [],
  drawings: [], comparisons: [], horizon: 5 }
const rangeNames = { '1d': '1D', '5d': '5D', '1w': '1W', '1m': '1M', '3m': '3M', '6m': '6M', ytd: 'YTD',
  '1y': '1Y', '3y': '3Y', '5y': '5Y', all: 'All available', custom: 'Custom dates' }
const isIntraday = (interval) => /^\d+(m|h)$/.test(interval)
const empty = []
const horizons = [1, 3, 5, 10, 20]
const alphaDefaults = { automatic: false, minimum: 0, cooldown: 3 }
const defaultOverlays = { signals: true, historical: true, patterns: false, patternMarkers: false, structure: false,
  levels: false, zones: false, indicators: true, forecast: true, entry: true, target: true, stop: true, hiddenFamilies: [] }
const overlayControls = [
  ['signals', 'BUY, SELL and EXIT labels'], ['historical', 'Historical signals'],
  ['patterns', 'Historical formation drawings'], ['patternMarkers', 'Pattern annotation markers'], ['structure', 'Market structure'],
  ['levels', 'Support and resistance'], ['zones', 'Supply, demand and other zones'], ['indicators', 'Technical indicators'],
  ['forecast', 'Forecast area'], ['entry', 'Entry levels'], ['target', 'Take-profit levels'], ['stop', 'Stop-loss levels'],
]
const replayPath = (symbol) => '/replay/stocks/' + encodeURIComponent(symbol)
const indianMarketTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
})

function intradayRefreshWindow() {
  const parts = Object.fromEntries(indianMarketTime.formatToParts(new Date()).map(({ type, value }) => [type, value]))
  const minute = Number(parts.hour) * 60 + Number(parts.minute)
  return !['Sat', 'Sun'].includes(parts.weekday) && minute >= 555 && minute <= 945
}

function Indicators({ catalog, selected, setSelected, alpha, setAlpha }) {
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const categories = [...new Set(catalog.map(({ category }) => category))]
  const matching = catalog.filter((entry) => (!category || category === entry.category) &&
    (entry.label + ' ' + entry.id).toLowerCase().includes(search.trim().toLowerCase()))
  return <details className="chart-tools">
    <summary>Indicators {selected.length ? `(${selected.length})` : ''}</summary>
    <div className="filters">
      <label className="check-label"><input type="checkbox" checked={alpha.automatic} onChange={(event) =>
        setAlpha({ ...alpha, automatic: event.target.checked })} /> TrendQuant Alpha V2</label>
      <label>Minimum probability <select value={alpha.minimum} onChange={(event) =>
        setAlpha({ ...alpha, minimum: Number(event.target.value) })}>
        <option value={0}>Validated model threshold</option>
        {[55, 65, 75, 85, 90].map((value) => <option key={value} value={value / 100}>At least {value}%</option>)}
      </select></label>
      <label>Signal cooldown <select value={alpha.cooldown} onChange={(event) =>
        setAlpha({ ...alpha, cooldown: Number(event.target.value) })}>
        {[0, 1, 3, 5, 10, 20].map((value) => <option key={value} value={value}>{value} candles</option>)}
      </select></label>
    </div>
    <div className="filters">
      <label>Search <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      <label>Category <select value={category} onChange={(event) => setCategory(event.target.value)}>
        <option value="">All indicators</option>{categories.map((name) => <option key={name}>{name}</option>)}
      </select></label>
    </div>
    <div className="indicator-list" aria-label="Available indicators">
      {matching.length ? matching.map((entry) => {
        const active = selected.some(({ id }) => id === entry.id)
        return <button key={entry.id} type="button" disabled={!entry.available || active || selected.length >= 8}
          title={entry.available ? entry.category : 'Requires validated intraday observations'}
          onClick={() => setSelected([...selected, { id: entry.id, parameters: Object.fromEntries(
            Object.entries(entry.parameters).map(([key, rule]) => [key, rule.default])) }])}>
          {entry.label}{!entry.available ? ' · unavailable' : active ? ' · added' : ''}
        </button>
      }) : <EmptyState>No indicators match your search.</EmptyState>}
    </div>
    <div className="panel-body">
      {selected.map((item) => {
        const entry = catalog.find(({ id }) => id === item.id)
        return entry && <IndicatorParameters key={item.id} {...{ entry, item }}
          save={(parameters) => setSelected(selected.map((row) => row.id === item.id ? { id: item.id, parameters } : row))}
          remove={() => setSelected(selected.filter(({ id }) => id !== item.id))} />
      })}
    </div>
  </details>
}

function IndicatorParameters({ entry, item, save, remove }) {
  const [draft, setDraft] = useState(item.parameters)
  const [error, setError] = useState('')
  const rules = Object.entries(entry.parameters)
  return <form className="indicator-config" onSubmit={(event) => {
    event.preventDefault()
    const values = Object.fromEntries(rules.map(([key]) => [key, Number(draft[key])]))
    if (item.id === 'macd' && values.fast >= values.slow || item.id === 'sar' && values.step > values.maximum ||
        item.id === 'ichimoku' && !(values.conversion < values.base && values.base < values.span)) {
      setError('Check the order of the parameters.')
      return
    }
    setError('')
    save(values)
  }}>
    <strong>{entry.label}</strong>
    {rules.map(([key, { min, max, step }]) => <label key={key}>{key}
      <input required type="number" {...{ min, max, step }} value={draft[key]}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
    {rules.length > 0 && <button>Apply</button>}
    <button aria-label={'Remove ' + entry.label} type="button" onClick={remove}><X size={14} /></button>
    {error && <span role="alert">{error}</span>}
  </form>
}

function Drawings({ values, setValues }) {
  const [level, setLevel] = useState('')
  return <details className="chart-tools">
    <summary>Drawing tools {values.length ? `(${values.length})` : ''}</summary>
    <form className="filters" onSubmit={(event) => {
      event.preventDefault()
      if (Number(level) > 0 && values.length < 10) { setValues([...values, level]); setLevel('') }
    }}>
      <label>Horizontal price level <input value={level} onChange={(event) => setLevel(event.target.value)}
        required inputMode="decimal" pattern="[0-9]{1,12}([.][0-9]{1,8})?" /></label>
      <button disabled={values.length >= 10}><Plus size={14} /> Add level</button>
    </form>
    {!!values.length && <div className="actions panel-body">{values.map((value, index) =>
      <button key={index} onClick={() => setValues(values.filter((_, i) => i !== index))}>Remove {value}</button>)}</div>}
  </details>
}

function useChartData(symbol, options, show, refresh = 0) {
  const { active, revision } = usePaper()
  const load = useCallback((signal) => getCandles(symbol, signal, options), [symbol, options])
  const replayLoad = useCallback((signal, session) => readPaper(replayPath(symbol), signal, session, options).then((data) => data.history),
    [symbol, options])
  const current = useResource(load, show && !active, revision + refresh)
  const replay = usePaperResource(replayLoad, show && Boolean(active))
  return active ? replay : current
}

function ForecastArea({ forecast, horizon, input, signal, unavailable }) {
  return <aside className="alpha-forecast" aria-label="Upcoming directional forecast">
    {input && <div className="alpha-forecast-card">
      <small>Model input</small>
      <strong className={input.status === 'ready' ? 'positive' : undefined}>{input.status === 'ready' ? 'Ready' : 'Incomplete'}</strong>
      <small className="muted">{input.validCandles}/{input.requiredCandles} valid candles</small>
    </div>}
    {forecast ? <>
      <div className="alpha-forecast-card">
        <small>Upcoming direction</small>
        <strong className={forecast.direction === 'bullish' ? 'positive' : forecast.direction === 'bearish' ? 'negative' : undefined}>
          {forecast.direction}</strong>
        <small className="muted">Next {horizon} {horizon === 1 ? 'candle' : 'candles'}</small>
      </div>
      <dl className="alpha-probabilities">{['bullish', 'bearish', 'sideways'].map((direction) => <div key={direction}>
        <dt>{direction}</dt><dd>{probability(forecast.probabilities[direction])}</dd>
        <progress className={direction} aria-label={`${direction[0].toUpperCase()}${direction.slice(1)} probability`}
          value={forecast.probabilities[direction]} max={1} />
      </div>)}</dl>
      <small className="muted">{forecast.calibrated ? 'Calibrated probabilities' : 'Uncalibrated direction scores'}</small>
      {forecast.confidence?.lowSeparation && <small className="muted">Low separation · {probability(forecast.confidence.margin)} lead</small>}
      {signal?.type === 'NO_SIGNAL' && <small className="muted">No qualifying paper signal</small>}
    </> : <p className="muted">{unavailable ?? 'Forecast unavailable for this candle.'}</p>}
    {input?.missingSessions?.length > 0 && <small className="muted">Yahoo data gap · {input.missingSessions.map(marketDate).join(', ')}</small>}
  </aside>
}

function ChartData({ resource, symbol, settings, research, onMarkerClick, onViewport, showIndicators = true, forecastArea }) {
  return <DataState resource={resource} label="Chart data">{(data) => <>
    <div className={forecastArea ? 'alpha-chart' : undefined}>
      <StockChart bars={data.items} type={settings.type} indicators={showIndicators ? data.indicators : empty} drawings={settings.drawings}
        label={`${symbol} ${data.interval} historical chart`} research={research} onMarkerClick={onMarkerClick} onViewport={onViewport} />
      {forecastArea}
    </div>
    {!!data.items.length && <p className="panel-caption">{data.classification} · {data.sources?.join(', ') || data.source} · Through {
      isIntraday(data.interval) ? marketFetchedAt(data.observedAt) : marketDate(data.observedAt)} ·
      {' '}{data.priceAdjustment === 'provider_ohlc' ? 'Provider OHLC' : 'Corporate-action adjusted'}
      {data.coverage?.nextTo && ` · Latest ${data.items.length} of ${data.coverage.total} bars`}</p>}
    {showIndicators && data.items.length > 0 && data.indicators?.filter(({ series }) => !series.some(({ data: points }) => points.length))
      .map(({ id, label }) => <p className="panel-caption" key={id}>{label}: insufficient observations or no confirmed events in this range.</p>)}
  </>}</DataState>
}

function Comparison({ symbol, options, interval, type, label }) {
  const query = useMemo(() => ({ ...options, interval, indicators: undefined }), [options, interval])
  const resource = useChartData(symbol, query, true)
  return <Panel title={label}><ChartData resource={resource} symbol={symbol} settings={{ type }} /></Panel>
}

export default function ChartWorkspace({ symbol, exchange, reviewPaperTrade }) {
  const { active, enabled, revision, refresh } = usePaper()
  const [analysis, setAnalysis] = useState(null)
  const [details, setDetails] = useState(null)
  const [candleRefresh, setCandleRefresh] = useState(0)
  const [category, setCategory] = useState('any')
  const [signalType, setSignalType] = useState('any')
  const [edited, setEdited] = useState(null)
  const [viewport, setViewport] = useState(null)
  const [fullscreenStatus, setFullscreenStatus] = useState('')
  const pane = useRef(null)
  const command = usePaperCommand()
  const preferencePath = '/chart-preferences/' + encodeURIComponent(symbol)
  const loadPreferences = useCallback((signal, session) => readPaper(preferencePath, signal, session), [preferencePath])
  const preferences = usePaperResource(loadPreferences, enabled)
  const settings = edited ?? preferences.data?.settings ?? defaults
  const change = (values) => setEdited({ ...settings, ...values })
  const alpha = settings.alpha ?? alphaDefaults
  const minimum = alpha.minimum
  useEffect(() => {
    if (!alpha.automatic || active) return
    const timer = setInterval(() => {
      if (!document.hidden) setCandleRefresh((value) => value + 1)
    }, 30_000)
    return () => clearInterval(timer)
  }, [alpha.automatic, active])
  useEffect(() => {
    if (!alpha.automatic || active || !isIntraday(settings.interval)) return
    const controller = new AbortController()
    let pending = false
    async function fetchCompleted() {
      if (pending || document.hidden || !intradayRefreshWindow()) return
      pending = true
      try {
        const { intradayRun } = await refreshResearchMarketData(symbol, controller.signal, true)
        if (!controller.signal.aborted && intradayRun.recordsStored > 0) setCandleRefresh((value) => value + 1)
      } catch {
        // Stored candles stay visible during a provider interruption.
      } finally {
        pending = false
      }
    }
    fetchCompleted()
    const timer = setInterval(fetchCompleted, 300_000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [alpha.automatic, active, settings.interval, symbol])
  const visibility = { ...defaultOverlays, ...settings.overlays }
  const setVisibility = (overlays) => change({ overlays })
  const load = useCallback((signal) => read('/market/timeframe-capabilities', { symbol }, signal), [symbol])
  const loadReplay = useCallback((signal, session) => readPaper(replayPath(symbol) + '/timeframe-capabilities', signal, session), [symbol])
  const currentCapabilities = useResource(load, !active, revision + candleRefresh)
  const replayCapabilities = usePaperResource(loadReplay, Boolean(active))
  const capabilities = active ? replayCapabilities : currentCapabilities
  const intervals = capabilities.data?.intervals ?? []
  const selected = intervals.find(({ id }) => id === settings.interval)
  const range = selected?.ranges.find(({ id }) => id === settings.range)
  const custom = settings.range === 'custom'
  const valid = custom ? settings.from && settings.to && settings.from <= settings.to : range?.enabled
  const show = Boolean(selected?.enabled && valid)
  const { interval, indicators, from, to } = settings
  const anchor = selected?.coverage?.to ?? capabilities.data?.asOfDate
  const getCatalog = useCallback((signal) => read('/indicators/catalog',
    { session: isIntraday(interval) ? 'intraday' : undefined }, signal), [interval])
  const catalog = useResource(getCatalog)
  const query = useMemo(() => ({
    interval, indicators: indicators.length ? JSON.stringify(indicators) : undefined,
    ...(custom ? { from, to } : { range: settings.range, to: anchor }),
  }), [interval, indicators, custom, from, to, settings.range, anchor])
  const data = useChartData(symbol, query, show, candleRefresh)
  const comparisonIntervals = intervals.filter((entry) => settings.comparisons.includes(entry.id) &&
    entry.enabled && (custom || entry.ranges.find(({ id }) => id === settings.range)?.enabled))
  const horizon = horizons.includes(settings.horizon) ? settings.horizon : 5
  const bars = data.data?.items ?? empty
  const visible = visibleBars(bars, viewport?.data === data.data ? viewport?.bounds : null)
  const firstTime = bars[0]?.time
  const lastTime = bars.at(-1)?.time
  const loadHistory = useCallback((signal) => getResearchHistory(symbol, interval, horizon, firstTime, lastTime, signal),
    [symbol, interval, horizon, firstTime, lastTime])
  const signalRefresh = useMemo(() => [revision, analysis], [revision, analysis])
  const recorded = useResource(loadHistory, visibility.signals && !active && Boolean(bars.length), signalRefresh)
  const filters = { kind: signalType, category, minimum, horizon, visibility }
  const signalItems = visibility.signals ? visibleSignals(recorded.data?.signals ?? [], visible, filters) : []
  const first = visible[0]
  const last = visible.at(-1)
  const payload = {
    symbol, exchange, interval, startDate: first?.sessionDate, endDate: last?.sessionDate,
    startTime: first?.time, endTime: last?.time, comparisonTimeframes: comparisonIntervals.map(({ id }) => id),
    indicatorFeatures: settings.indicators, forecastHorizon: horizon, minimumConfidence: minimum, cooldownBars: alpha.cooldown,
  }
  const latest = bars.at(-1)
  const followsLatest = !custom || settings.to >= anchor
  const autoPayload = alpha.automatic && exchange && followsLatest && latest?.completed && first && {
    ...payload, startDate: bars[0].sessionDate, startTime: firstTime, endDate: latest.sessionDate, endTime: lastTime,
  }
  const scope = JSON.stringify([symbol, interval, settings.range, from, to, anchor, payload.comparisonTimeframes, indicators, horizon,
    minimum, alpha.cooldown, active?.sessionId, active?.marketTime])
  const current = analysis?.scope === scope ? analysis.result : null
  const research = current?.status === 'OK' || visibility.signals ?
    overlays(current, recorded.data, signalItems, visible, filters) : undefined
  const families = [...new Set(current?.scan?.patterns.map((row) => row.family))].sort()
  const selectMarker = (id) => setDetails(research?.entries.get(id) ?? null)
  const captureViewport = (bounds) => setViewport((previous) => previous?.data === data.data &&
    previous.bounds.from === bounds.from && previous.bounds.to === bounds.to ? previous : { data: data.data, bounds })
  const saveAnalysis = (result) => setAnalysis({ ...result, scope })
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await pane.current.requestFullscreen()
      setFullscreenStatus('')
    } catch { setFullscreenStatus('Fullscreen is unavailable in this browser window.') }
  }
  return <>
    <div className="chart-workspace" ref={pane}>
      <Panel title="Price chart" action={<div className="actions">
        <button type="button" onClick={fullscreen} aria-label="Toggle fullscreen"><Maximize size={16} /></button>
        <button disabled={!enabled || command.busy || custom && !valid}
          onClick={() => command.submit('POST', preferencePath, settings)}>Save layout</button>
      </div>}>
        <details className="chart-tools">
          <summary>Chart visibility</summary>
          <div className="filters">
            {overlayControls.map(([id, name]) => <label key={id} className="check-label">
              <input type="checkbox" checked={visibility[id]} onChange={(event) =>
                setVisibility({ ...visibility, [id]: event.target.checked })} /> {name}
            </label>)}
          </div>
          <div className="filters">
            <label>Pattern category <select value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="any">All</option><option value="candlestick">Candlestick</option><option value="formation">Chart formation</option>
            </select></label>
            <label>Signal type <select value={signalType} onChange={(event) => setSignalType(event.target.value)}>
              {['any', 'BUY', 'SELL', 'EXIT', 'HOLD', 'NO_SIGNAL'].map((value) => <option key={value} value={value}>{value === 'any' ? 'All' : value}</option>)}
            </select></label>
          </div>
          {!!families.length && <div className="filters" aria-label="Pattern categories">
            {families.map((family) => <label key={family} className="check-label">
              <input type="checkbox" checked={!visibility.hiddenFamilies.includes(family)}
                onChange={(event) => setVisibility({ ...visibility, hiddenFamilies: event.target.checked ?
                  visibility.hiddenFamilies.filter((name) => name !== family) : [...visibility.hiddenFamilies, family] })} />
              {family}
            </label>)}
          </div>}
        </details>
        {(command.message || fullscreenStatus) && <p role="status" className="panel-caption">{command.message || fullscreenStatus}</p>}
        <DataState resource={capabilities} label="Timeframe capabilities">{() => <div className="filters chart-toolbar">
          <label>Candle interval <select value={settings.interval} onChange={(event) => change({
            interval: event.target.value, comparisons: settings.comparisons.filter((id) => id !== event.target.value),
            indicators: settings.indicators.filter(({ id }) => id !== 'vwap' || isIntraday(event.target.value)),
          })}>
            {intervals.map((entry) => <option key={entry.id} disabled={!entry.enabled} value={entry.id}>
              {entry.label}{entry.enabled ? '' : ' · unavailable'}
            </option>)}
          </select></label>
          <label>Historical range <select value={settings.range} onChange={(event) => change({ range: event.target.value })}>
            {Object.entries(rangeNames).map(([id, name]) => <option key={id} disabled={id !== 'custom' &&
              !selected?.ranges.find((row) => row.id === id)?.enabled} value={id}>{name}</option>)}
          </select></label>
          {custom && <>
            <label>From <input type="date" value={settings.from ?? ''} max={settings.to ?? anchor}
              onChange={(event) => change({ from: event.target.value })} /></label>
            <label>Through <input type="date" value={settings.to ?? ''} min={settings.from ?? undefined} max={anchor}
              onChange={(event) => change({ to: event.target.value })} /></label>
          </>}
          <label>Chart <select value={settings.type} onChange={(event) => change({ type: event.target.value })}>
            <option value="candle">Candlesticks</option><option value="line">Line</option>
          </select></label>
          {selected?.coverage && <small className="muted">Stored coverage {marketDate(selected.coverage.from)} – {marketDate(selected.coverage.to)}</small>}
        </div>}</DataState>
        <DataState resource={catalog} label="Indicator catalog">{({ items }) => <Indicators catalog={items} alpha={alpha}
          setAlpha={(value) => change({ alpha: value })}
          selected={settings.indicators} setSelected={(indicators) => change({ indicators })} />}</DataState>
        <Drawings values={settings.drawings} setValues={(drawings) => change({ drawings })} />
        {show ? <ChartData resource={data} symbol={symbol} settings={settings} research={research} onMarkerClick={selectMarker}
          showIndicators={visibility.indicators} forecastArea={visibility.forecast && current?.status === 'OK' &&
            <ForecastArea forecast={current.forecast} horizon={horizon} input={current.modelInput} signal={current.signal}
              unavailable={current.forecasts.find((row) => row.horizon === horizon)?.reason} />}
          onViewport={captureViewport} /> : capabilities.status === 'ready' &&
          <ChartPlaceholder>{selected?.reason ?? 'Choose a historical range with complete candles.'}</ChartPlaceholder>}
        {visibility.signals && (current || signalItems.length > 0) && <div className="alpha-legend panel-caption" aria-label="Signal legend">
          <span className="positive">▲ BUY</span><span className="negative">▼ SELL / EXIT</span>
          {visibility.historical && <span>Historical signals use the replay or evaluation clock</span>}
        </div>}
      </Panel>
      <Panel title="Multi-timeframe comparison">
        <div className="filters comparison-controls">
          <label>Analysis <select value={settings.comparisons.length ? 'multiple' : 'single'} onChange={(event) => {
            if (event.target.value === 'single') change({ comparisons: [] })
            else {
              const first = intervals.find(({ id, enabled: available }) => id !== interval && available)
              if (first) change({ comparisons: [first.id] })
            }
          }}>
            <option value="single">Single timeframe</option>
            <option value="multiple" disabled={!intervals.some(({ id, enabled: available }) => available && id !== interval)}>Multiple timeframes</option>
          </select></label>
          {settings.comparisons.length > 0 && <div className="actions">
            {intervals.filter((entry) => entry.enabled && entry.id !== interval).map(({ id, label }) => <label key={id}>
              <input type="checkbox" checked={settings.comparisons.includes(id)}
                disabled={!settings.comparisons.includes(id) && settings.comparisons.length === 3}
                onChange={(event) => change({ comparisons: event.target.checked ? [...settings.comparisons, id] :
                  settings.comparisons.filter((value) => value !== id) })} /> {label}
            </label>)}
          </div>}
          <label>Forecast horizon (candles) <select value={horizon} onChange={(event) => change({ horizon: Number(event.target.value) })}>
            {horizons.map((value) => <option key={value}>{value}</option>)}
          </select></label>
        </div>
        {settings.comparisons.length > comparisonIntervals.length && <p className="panel-caption">Some comparisons have no complete bars in this range.</p>}
        {show && !!comparisonIntervals.length && <div className="research-grid panel-body">
          {comparisonIntervals.map(({ id, label }) => <Comparison key={id} symbol={symbol} options={query}
            interval={id} type={settings.type} label={label} />)}
        </div>}
      </Panel>
    </div>
    <PatternAnalysisPanel payload={payload} automatic={autoPayload || null} ready={Boolean(first && last && exchange)} replay={active}
      data={current} setData={saveAnalysis} open={setDetails} onRefresh={() => { setAnalysis(null); refresh() }}
      paperRevision={revision + candleRefresh} />
    {details && <AnalysisDetails data={details.archive ?? current} selectedSignal={details.signal}
      historicalSignal={details.historicalSignal} annotations={details.annotations}
      reviewPaperTrade={enabled && !active ? reviewPaperTrade : null} close={() => setDetails(null)} />}
  </>
}
