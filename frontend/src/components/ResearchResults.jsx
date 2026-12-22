import { useState } from 'react'
import { EmptyState, PortfolioTable, marketDate, marketFetchedAt, number } from './Data'
import { probability } from './researchChart'

const tabs = ['Overview', 'Technical Analysis', 'Price Action', 'Candlestick Patterns', 'Chart Patterns',
  'Multi-Timeframe', 'Historical Similarity', 'AI Forecast', 'Trading Signals', 'Signal Diagnostics', 'Model Performance']
const formatTime = (seconds) => Number.isFinite(seconds) ? marketFetchedAt(new Date(seconds * 1000).toISOString()) : '—'
const summary = (value) => {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return number(value)
  if (value && typeof value === 'object') return Object.entries(value).map(([key, item]) =>
    key.replace(/([a-z])([A-Z])/g, '$1 $2') + ' ' + summary(item)).join(' · ')
  return value ?? '—'
}

export function MarketAssessment({ market }) {
  if (!market) return null
  return <>
    <dl className="metrics">
      <div><dt>Expected completed session</dt><dd>{marketDate(market.expectedSession)}</dd></div>
      <div><dt>Latest available session</dt><dd>{marketDate(market.availableSession)}</dd></div>
      <div><dt>{market.historical ? 'Historical assessment' : 'Quote fetched'}</dt>
        <dd>{marketFetchedAt(market.historical ? market.assessedAt : market.quoteFetchedAt)}</dd></div>
    </dl>
    <p className="muted">{[market.reason, market.quoteReason, market.source, market.calendar].filter(Boolean).join(' · ')}</p>
  </>
}

function TechnicalTable({ rows }) {
  const groups = Map.groupBy(rows, (row) => row.category)
  return [...groups].map(([group, items]) => <section key={group}>
    <h3>{group}</h3>
    <PortfolioTable rows={items} columns={[
      ['label', 'Indicator'],
      ['series', 'Completed value', (row) => row.series.map(({ name, value }) => name + ' ' + number(value)).join(' · ') || '—'],
      ['parameters', 'Settings', (row) => summary(row.parameters)],
      ['interpretation', 'Interpretation'],
    ]} />
  </section>)
}

function PatternTable({ rows, open }) {
  const [family, setFamily] = useState('')
  const [page, setPage] = useState(0)
  const families = [...new Set(rows.map((row) => row.family ?? row.category))].sort()
  const filtered = rows.filter((row) => !family || family === (row.family ?? row.category)).toReversed()
  const pageSize = 40
  return <>
    {families.length > 1 && <label className="research-filter">Category
      <select value={family} onChange={(event) => { setFamily(event.target.value); setPage(0) }}>
        <option value="">All categories</option>{families.map((value) => <option key={value}>{value}</option>)}
      </select></label>}
    <PortfolioTable rows={filtered.slice(page * pageSize, (page + 1) * pageSize)} empty="No qualifying detections in this range."
      columns={[
        ['name', 'Detection', (row) => <button type="button" onClick={() => open({ annotations: [row] })}>{row.name}</button>],
        ['startTime', 'Start', (row) => marketFetchedAt(row.startTime)],
        ['confirmationTime', 'Confirmation', (row) => marketFetchedAt(row.confirmationTime)],
        ['confidence', 'CNN score', (row) => probability(row.confidence)],
        ['evidence', 'Evidence'],
      ]} />
    {filtered.length > pageSize && <div className="actions">
      <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
      <span>{page * pageSize + 1}–{Math.min((page + 1) * pageSize, filtered.length)} of {filtered.length}</span>
      <button type="button" disabled={(page + 1) * pageSize >= filtered.length} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
  </>
}

const directionColumns = ['bullish', 'bearish', 'sideways'].map((direction) => [
  direction, direction[0].toUpperCase() + direction.slice(1), (row) => probability(row.probabilities?.[direction]),
])

function ForecastTable({ forecasts }) {
  const rows = forecasts.flatMap((row) => row.models?.length ? row.models : [row])
  return <PortfolioTable rows={rows} columns={[
    ['horizon', 'Candles'], ['architecture', 'Model', (row) => row.architecture ?? 'Unavailable'],
    ['direction', 'Leading direction', (row) => row.direction ?? '—'], ...directionColumns,
    ['dataCutoff', 'Data cutoff', (row) => row.dataCutoff ? marketFetchedAt(row.dataCutoff) : '—'],
    ['expectedReturn', 'Estimated return', (row) => probability(row.outcomes?.expectedReturn)],
    ['expectedDownside', 'Estimated downside', (row) => probability(row.outcomes?.expectedDownside)],
    ['futureVolatility', 'Future volatility', (row) => probability(row.outcomes?.futureVolatility)],
    ['modelId', 'Model version', (row) => row.modelId ?? row.reason],
  ]} />
}

function Diagnostics({ rows }) {
  return <PortfolioTable rows={rows} columns={[
    ['label', 'Check'], ['status', 'Status', (row) => <strong className={'diagnostic-' + row.status}>{row.status}</strong>],
    ['value', 'Observed', (row) => {
      const value = row.value
      if (row.key === 'forecast') return `${probability(value.probability)} · lead ${probability(value.margin)}`
      if (row.key === 'history' && value.validCandles != null) {
        return [`${value.validCandles}/${value.requiredCandles} valid candles`, value.source,
          value.missingSessions.length ? `Missing ${value.missingSessions.map(marketDate).join(', ')}` : null,
          ...(value.recoveredSessions ?? []).map(({ session, source }) => `${marketDate(session)} on chart via ${source}`),
        ].filter(Boolean).join(' · ')
      }
      if (row.key === 'threshold') return `${probability(value.qualified)} qualified · ${probability(value.userMinimum)} requested`
      if (row.key === 'patternScore' && value) return `${value.name} · ${probability(value.score)} · threshold ${probability(value.threshold)}`
      if (row.key === 'costs') return `${probability(value.feePerSide)} fee + ${probability(value.slippagePerSide)} slippage per side`
      return row.key === 'volatility' ? probability(value) : summary(value)
    }], ['evidence', 'Evidence'],
  ]} />
}

export default function ResearchResults({ data, open, evaluation, forecastHorizon }) {
  const [tab, setTab] = useState(tabs[0])
  const { forecast, historicalSignals, scan, signal, similarity } = data
  const forecastReason = data.forecasts.find(({ horizon }) => horizon === forecastHorizon)?.reason
  const decision = signal.type.replaceAll('_', ' ')
  const group = (category) => scan.patterns.filter((row) => row.category === category)
  let content
  switch (tab) {
    case 'Overview':
      content = <>
        <dl className="metrics">
          <div><dt>Completed candles scanned</dt><dd>{number(scan.candles)}</dd></div>
          <div><dt>Completed candle assessed</dt><dd>{marketFetchedAt(data.candleTime)}</dd></div>
          <div><dt>Latest completed chart candle</dt><dd>{marketFetchedAt(data.latestCompleted.candleTime)}</dd></div>
          <div><dt>Primary forecast</dt><dd>{forecast
            ? `${forecast.direction} · ${probability(forecast.probability)} · ${forecast.horizon} candles`
            : forecastReason ?? 'Unavailable'}</dd></div>
          {data.modelInput && <div><dt>Model input</dt><dd>{data.modelInput.validCandles}/{data.modelInput.requiredCandles} valid candles</dd></div>}
          <div><dt>Experimental decision</dt><dd>{decision}</dd></div>
        </dl>
        <p>{number(scan.countByCategory.candlestick)} candlestick detections · {number(scan.countByCategory.formation)} chart patterns · {number(data.structure.length)} price action events</p>
        {!!data.patterns.length && <p>{data.patterns.slice(0, 3).map((row) =>
          `${row.name} (${probability(row.confidence)} raw CNN score)`).join(' · ')}</p>}
        {data.latestCompleted.chartTime !== data.chartTime && <p>Latest completed candle forecast ·
          {' '}{data.latestCompleted.forecast?.direction ?
            `${data.latestCompleted.forecast.direction} · ${probability(data.latestCompleted.forecast.probability)} · ${data.latestCompleted.forecast.horizon} candles` :
            data.latestCompleted.forecast?.reason ?? 'Unavailable'}</p>}
        {data.uncertainty.map((reason) => <p key={reason} className="muted">{reason}</p>)}
        <div className="actions"><button type="button" onClick={() => open({})}>Inspect assessed candle</button></div>
      </>
      break
    case 'Technical Analysis':
      content = <TechnicalTable rows={data.technical} />
      break
    case 'Price Action':
    case 'Candlestick Patterns':
    case 'Chart Patterns':
      content = <PatternTable key={tab} open={open} rows={tab === 'Price Action' ? data.structure :
        group(tab === 'Candlestick Patterns' ? 'candlestick' : 'formation')} />
      break
    case 'Multi-Timeframe':
      content = <PortfolioTable rows={data.comparisonTimeframes} empty="Select comparison intervals above, then analyze the chart."
        columns={[
          ['interval', 'Interval'], ['endTime', 'Completed', (row) => formatTime(row.endTime)],
          ['trend', 'Last candle return', (row) => probability(row.trend)],
          ['alignment', 'Trend alignment', (row) => {
            if (!forecast || !Number.isFinite(row.trend)) return row.reason ?? 'Unavailable'
            const sign = { bullish: 1, bearish: -1, sideways: 0 }[forecast.direction]
            return sign * row.trend < -.004 || sign * row.structure < 0 ? 'Conflict' :
              sign * row.trend > .004 || sign * row.structure > 0 ? 'Aligned' : 'Neutral'
          }], ['indicators', 'Completed indicators', (row) => summary(row.indicators)],
          ['forecast', 'Forecast', (row) => row.forecast?.status === 'available' ?
            `${row.forecast.direction} · ${probability(row.forecast.probability)} · ${row.forecast.horizon} candles` : row.forecast?.reason],
        ]} />
      break
    case 'Historical Similarity':
      content = <>
        <p>{number(similarity.candidates)} eligible prior windows · {similarity.windowCandles} candles per window · {similarity.method}</p>
        <PortfolioTable rows={similarity.matches} empty="No comparable prior windows with completed outcomes."
          columns={ [['startTime', 'Start', (row) => marketFetchedAt(row.startTime)],
            ['endTime', 'End', (row) => marketFetchedAt(row.endTime)],
            ['distance', 'Sequence distance', (row) => row.distance.toPrecision(4)],
            ['observedReturns', 'Observed returns', (row) => Object.entries(row.observedReturns)
              .map(([horizon, value]) => `${horizon} candles ${probability(value)}`).join(' · ')]] } />
        {!!similarity.observedOutcomes.length && <PortfolioTable rows={similarity.observedOutcomes} columns={[
          ['horizon', 'Candles'], ['count', 'Comparable samples'],
          ...['bullish', 'bearish', 'sideways'].map((direction) =>
            [direction, direction, (row) => probability(row.frequencies?.[direction])]),
          ['range', 'Observed return range', (row) => row.observedReturnRange?.map(probability).join(' to ')],
        ]} />}
      </>
      break
    case 'AI Forecast':
      content = <ForecastTable forecasts={data.forecasts} />
      break
    case 'Trading Signals':
      content = <>
        <h3>{decision}</h3>
        {signal.reasons.map((reason) => <p key={reason}>{reason}</p>)}
        {signal.id && <button type="button" onClick={() => open({ signal })}>Inspect recorded signal</button>}
        <h3>Historical evaluation</h3>
        <p>{historicalSignals.reason} {number(historicalSignals.evaluatedWindows)} eligible decisions evaluated.</p>
        <PortfolioTable rows={historicalSignals.markers} empty="No qualifying historical BUY, SELL or EXIT markers."
          columns={ [['type', 'Decision', (row) => <button type="button" onClick={() => open({ historicalSignal: row })}>{row.type}</button>],
            ['decisionAt', 'Decision time', (row) => marketFetchedAt(row.decisionAt)],
            ['eligibleOpenTime', 'Next eligible open', (row) => marketFetchedAt(row.eligibleOpenTime)],
            ['forecast', 'Probability', (row) => probability(row.forecast.probability)]] } />
      </>
      break
    case 'Signal Diagnostics':
      content = <><MarketAssessment market={data.market} /><Diagnostics rows={data.diagnostics} /></>
      break
    case 'Model Performance':
      content = <>
        {data.patternValidation && <p>CNN validation macro F1 {number(data.patternValidation.validationMacroF1)} ·
          {' '}Weak-rule agreement · {number(data.patternValidation.independentReviews)} independently reviewed held-out examples</p>}
        <PortfolioTable rows={data.modelPerformance} empty="No directional evaluation is available for this decision."
          columns={[
            ['architecture', 'Architecture'], ['horizon', 'Candles'], ['modelId', 'Model version'],
            ['validation', 'Validation macro F1', (row) => number(row.validation.validationMacroF1)],
            ['test', 'Held-out macro F1', (row) => number(row.validation.testMacroF1)],
            ['eligible', 'Signal validated', (row) => row.validation.signalsEligible ? 'Yes' : 'No'],
          ]} />
        {evaluation}
      </>
      break
    default:
      content = <EmptyState>Analysis unavailable.</EmptyState>
  }
  return <>
    <nav className="research-tabs" aria-label="Analysis views">
      {tabs.map((name) => <button key={name} type="button" aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}
    </nav>
    <div className="panel-body research-results" aria-label={tab}>{content}</div>
  </>
}
