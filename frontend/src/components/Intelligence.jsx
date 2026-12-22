import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Sparkles } from 'lucide-react'
import { analyzePattern, getModelMetrics, getResearchMarketData, refreshResearchMarketData } from '../api/intelligenceService'
import { DataState, EmptyState, Panel, PortfolioTable, marketFetchedAt, money, number, timestamp, useResource } from './Data'
import { Modal } from './Trading'
import ResearchResults, { MarketAssessment } from './ResearchResults'

import { actionable, probability } from './researchChart'

function ForecastMetrics({ modelId, horizon }) {
  const load = useCallback((signal) => getModelMetrics(modelId, signal), [modelId])
  const resource = useResource(load, Boolean(modelId))
  return <DataState resource={resource} label="Model evaluation">{({ metrics, model }) => {
    const result = metrics.test?.direction?.[horizon]
    return result ? <>
      <dl className="metrics">
        <div><dt>Held-out macro F1</dt><dd>{number(result.macroF1)}</dd></div>
        <div><dt>Held-out balanced accuracy</dt><dd>{probability(result.balancedAccuracy)}</dd></div>
        <div><dt>Brier score</dt><dd>{number(result.brier)}</dd></div>
        <div><dt>Log loss</dt><dd>{number(result.logLoss)}</dd></div>
      </dl>
      {model.retrospective && <p className="muted">Historical release times were modeled for this evaluation.</p>}
    </> : <EmptyState>No held-out directional evaluation for this horizon.</EmptyState>
  }}</DataState>
}

export function AnalysisDetails({ data, reviewPaperTrade, selectedSignal, historicalSignal, annotations, close }) {
  const packet = selectedSignal ?? historicalSignal ?? data
  const signal = selectedSignal ?? historicalSignal ?? data?.signal
  if (!packet) return null
  const forecast = packet.forecast
  const patterns = packet.patterns ?? []
  if (annotations?.length && !selectedSignal && !historicalSignal) return <Modal title="Chart annotations" close={close}>
    {annotations.map((row) => <section className="panel-body" key={row.name + row.confirmationTime}>
      <h3>{row.name}</h3><p>{row.evidence}</p>
      <dl className="metrics">
        <div><dt>Formation start</dt><dd>{marketFetchedAt(row.startTime)}</dd></div>
        <div><dt>Confirmed</dt><dd>{marketFetchedAt(row.confirmationTime)}</dd></div>
        <div><dt>Reference price</dt><dd>{money(row.level, 'INR')}</dd></div>
        <div><dt>Raw CNN score</dt><dd>{probability(row.confidence)}</dd></div>
        <div><dt>Model version</dt><dd>{row.modelId ?? '—'}</dd></div>
      </dl>
    </section>)}
  </Modal>
  return <Modal title={signal && actionable.has(signal.type) ? signal.type + ' · Research signal' : 'Model analysis'} close={close}>
    {packet.historic && <p className="panel-caption">Retrospective pattern review for the selected chart range.</p>}
    <dl className="metrics panel-body">
      <div><dt>Instrument</dt><dd>{packet.symbol ?? data?.symbol} · {packet.interval ?? data?.interval}</dd></div>
      <div><dt>{historicalSignal ? 'Historical decision' : 'Model generated at'}</dt>
        <dd>{marketFetchedAt(packet.decisionAt ?? packet.generatedAt ?? packet.patternRecordedAt)}</dd></div>
      {historicalSignal && <div><dt>Next eligible open</dt><dd>{marketFetchedAt(packet.eligibleOpenTime)}</dd></div>}
      <div><dt>Completed candle</dt><dd>{timestamp(packet.candleTime)}</dd></div>
      <div><dt>Input cutoff</dt><dd>{timestamp(packet.data?.cutoff ?? packet.dataCutoff)}</dd></div>
      <div><dt>Data freshness</dt><dd>{packet.data?.freshness ?? '—'}</dd></div>
      <div><dt>Source</dt><dd>{packet.data?.source ?? '—'}</dd></div>
      <div><dt>Forecast</dt><dd>{forecast?.direction ?? '—'} · {probability(forecast?.probability)}</dd></div>
      <div><dt>Forecast horizon</dt><dd>{forecast ? forecast.horizon + ' candles' : '—'}</dd></div>
      <div><dt>Estimated downside</dt><dd>{probability(signal?.estimatedDownside)}</dd></div>
      <div><dt>Estimated trading costs</dt><dd>{probability(signal?.estimatedTransactionCosts)}</dd></div>
      <div><dt>Forecast model</dt><dd>{forecast?.modelId ?? '—'}</dd></div>
      <div><dt>Pattern model</dt><dd>{packet.patternModelId ?? (forecast ? '—' : packet.modelId) ?? '—'}</dd></div>
      <div><dt>Feature schema</dt><dd>{forecast?.featureVersion ?? packet.patternValidation?.featureVersion ?? packet.featureVersion ?? '—'}</dd></div>
      {signal?.outcomeObservedAt && <div><dt>Observed research outcome</dt>
        <dd>{probability(signal.observedNetReturn)} · {timestamp(signal.outcomeObservedAt)}</dd></div>}
      {!!signal?.lifecycle?.length && <div><dt>Signal status</dt>
        <dd>{signal.lifecycle.at(-1).type.replaceAll('_', ' ')} · {marketFetchedAt(signal.lifecycle.at(-1).observedAt)}</dd></div>}
    </dl>
    {packet.patternValidation?.basis === 'weak_rule_agreement' && <p className="panel-caption">
      Pattern evaluation measures agreement with rule-generated labels. Independently reviewed held-out examples {number(packet.patternValidation.independentReviews)}.
    </p>}
    {!!patterns.length && <PortfolioTable rows={patterns.map((item) => ({ ...item, id: item.name }))}
      columns={ [['name', 'Pattern'], ['confidence', 'CNN score', (row) => probability(row.confidence)],
        ['confirmationTime', 'Confirmation candle close', (row) => timestamp(row.confirmationTime)],
        ['startTime', 'Geometry starts', (row) => timestamp(row.startTime)]] } />}
    {!!Object.entries(packet.features?.comparison ?? {}).length && <details>
      <summary>Completed comparison features</summary>
      <dl className="metrics">{Object.entries(packet.features.comparison).map(([key, row]) =>
        <div key={key}><dt>{key} return</dt><dd>{Number.isFinite(row?.availableAt) ?
          `${probability(row.trend)} · ${timestamp(new Date(row.availableAt * 1000).toISOString())}` : 'Unavailable'}</dd></div>)}</dl>
    </details>}
    {!!packet.features?.selectedIndicators?.length && <details>
      <summary>Selected chart indicators</summary>
      <dl className="metrics">{packet.features.selectedIndicators.flatMap((indicator) => indicator.series.map((series) =>
        <div key={indicator.id + series.name}><dt>{indicator.label} · {series.name}</dt><dd>{number(series.value)}</dd></div>))}</dl>
    </details>}
    {!!Object.keys(packet.features?.model ?? {}).length && <details>
      <summary>Supporting model features</summary>
      <dl className="metrics">{Object.entries(packet.features.model).map(([key, value]) =>
        <div key={key}><dt>{key}</dt><dd>{number(value)}</dd></div>)}</dl>
    </details>}
    {!!packet.features?.confirmations?.length && <PortfolioTable rows={packet.features.confirmations}
      columns={ [['label', 'Supporting check'], ['status', 'Status'], ['evidence', 'Evidence']] } />}
    {!!annotations?.length && <details><summary>Other detections on this candle</summary>
      <PortfolioTable rows={annotations} columns={ [['name', 'Detection'], ['evidence', 'Evidence']] } />
    </details>}
    {signal?.levels && <dl className="metrics">{Object.entries(signal.levels).map(([key, value]) =>
      <div key={key}><dt>{key}</dt><dd>{money(value, 'INR')}</dd></div>)}</dl>}
    {forecast && <details><summary>Held-out evaluation</summary><ForecastMetrics modelId={forecast.modelId} horizon={forecast.horizon} /></details>}
    {(packet.uncertainty ?? []).concat(signal?.reasons ?? []).map((reason, index) => <p key={index} className="panel-caption">{reason}</p>)}
    {signal?.id && actionable.has(signal.type) && reviewPaperTrade &&
      !signal.lifecycle?.some(({ type }) => ['invalidated', 'expired', 'target_reached', 'stop_triggered'].includes(type)) &&
      <button className="primary" type="button"
      onClick={() => reviewPaperTrade(signal)}>Review Paper Trade</button>}
  </Modal>
}

function MarketDataRefresh({ symbol, paperRevision, onRefresh }) {
  const load = useCallback((signal) => getResearchMarketData(symbol, signal), [symbol])
  const resource = useResource(load, Boolean(symbol), paperRevision)
  const request = useRef()
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const snapshot = resource.data?.intraday
  useEffect(() => () => request.current?.abort(), [])
  async function refresh() {
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setMessage('')
    try {
      const { run, intradayRun } = await refreshResearchMarketData(symbol, controller.signal)
      if (controller.signal.aborted) return
      const daily = run.status === 'success' ? `Checked ${run.records_processed} daily candles.` :
        [run.reason, ...(run.errors ?? [])].filter(Boolean).join(' · ') || 'Daily refresh failed.'
      let intraday = intradayRun?.message
      if (intradayRun?.status === 'success') {
        intraday = intradayRun.recordsStored ?
          `Stored ${intradayRun.recordsStored} five-minute candles.` : 'Checked five-minute history.'
      }
      setMessage([daily, intraday].filter(Boolean).join(' '))
      resource.retry()
      if (run.instruments_succeeded || intradayRun?.recordsStored) onRefresh()
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error.response?.data?.error?.message ?? 'Market data refresh is unavailable.')
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }
  if (resource.status === 'unavailable') return null
  return <div className="panel-body research-market">
    <div className="actions"><button type="button" onClick={refresh} disabled={pending}>
      {pending ? 'Refreshing market data…' : 'Refresh Market Data'}
    </button>{message && <span role="status">{message}</span>}</div>
    {resource.status === 'error' && <p role="status">Market session status is unavailable.</p>}
    {snapshot && <div>
      <strong>{money(snapshot.price, snapshot.currency)}</strong>
      <p className="muted">Completed 5-minute close · {marketFetchedAt(snapshot.observedAt)} · {snapshot.source}
        {snapshot.delayMinutes && ` · ${snapshot.delayMinutes}-minute provider delay`}
        {' · '}Stored {marketFetchedAt(snapshot.fetchedAt)}</p>
    </div>}
    <MarketAssessment market={resource.data} />
  </div>
}

export function PatternAnalysisPanel({ payload, automatic, ready, data, setData, open, replay, onRefresh, paperRevision }) {
  const [pending, setPending] = useState(false)
  const [autoPending, setAutoPending] = useState(false)
  const [failure, setFailure] = useState('')
  const request = useRef()
  const completedKey = useRef('')
  const fingerprint = JSON.stringify([payload, replay?.sessionId, replay?.marketTime])
  const autoKey = automatic && JSON.stringify([automatic.symbol, automatic.exchange, automatic.interval, automatic.endTime,
    automatic.forecastHorizon, automatic.minimumConfidence, automatic.cooldownBars, automatic.comparisonTimeframes,
    automatic.indicatorFeatures, replay?.sessionId, replay?.marketTime])
  const analyzeCompleted = useEffectEvent(async (signal, key, retriesLeft) => {
    setAutoPending(true)
    setFailure('')
    let retry = false
    try {
      const result = await analyzePattern(automatic, signal, replay?.sessionId)
      if (!signal.aborted) {
        completedKey.current = key
        setData({ key, result })
      }
    } catch (error) {
      retry = !signal.aborted && retriesLeft > 0 && error.response?.status === 429
      if (!signal.aborted && !retry) setFailure(error.response?.data?.error?.message ?? 'The local analysis service could not be reached.')
    } finally {
      if (!signal.aborted && !retry) setAutoPending(false)
    }
    return retry
  })
  useEffect(() => {
    if (!autoKey || completedKey.current === autoKey) {
      setAutoPending(false)
      return
    }
    const controller = new AbortController()
    let timer
    async function attempt(index) {
      const retry = await analyzeCompleted(controller.signal, autoKey, 4 - index)
      if (retry && !controller.signal.aborted) timer = setTimeout(() => attempt(index + 1), 750 * 2 ** index)
    }
    attempt(0)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [autoKey])
  useEffect(() => () => request.current?.abort(), [fingerprint])
  useEffect(() => { setPending(false); setFailure('') }, [fingerprint])
  async function analyze() {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setFailure('')
    try {
      const result = await analyzePattern(payload, controller.signal, replay?.sessionId)
      if (!controller.signal.aborted) setData({ key: fingerprint, result })
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error.response?.data?.error?.message ?? 'The local analysis service could not be reached.')
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }
  const forecast = data?.forecast
  const model = forecast?.modelId ?? data?.patternModelId ?? data?.models?.pattern ?? data?.models?.forecast
  const evaluation = new URLSearchParams(model ? { model } : {})
  if (forecast) evaluation.set('horizon', forecast.horizon)
  return <Panel title="TrendQuant Alpha V2" action={<button className="primary" onClick={analyze} disabled={!ready || pending || autoPending}>
    <Sparkles size={16} /> {pending || autoPending ? 'Analyzing completed candles…' : 'Analyze Pattern with AI'}
  </button>}>
    {!replay && <MarketDataRefresh key={payload.symbol} symbol={payload.symbol} paperRevision={paperRevision} onRefresh={onRefresh} />}
    {failure && <p className="panel-caption" role="alert">{failure}</p>}
    {data?.status !== 'OK' && data?.message && <p className="panel-caption" role="status">{data.status} · {data.message}</p>}
    {data?.status === 'OK' && <ResearchResults data={data} open={open} forecastHorizon={payload.forecastHorizon} evaluation={model &&
      <Link to={{ pathname: '/intelligence', search: evaluation.toString() }}>Full model evaluation</Link>} />}
  </Panel>
}
