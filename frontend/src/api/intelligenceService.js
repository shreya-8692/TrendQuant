import { api, read } from './api'

export async function analyzePattern(selection, signal, replaySession) {
  const headers = replaySession ? { 'X-Replay-Session': replaySession } : undefined
  const { data } = await api.post('/api/intelligence/analyze', selection, { signal, headers, timeout: 60_000 })
  return data
}

const marketDataPath = (symbol) => '/intelligence/market-data/' + encodeURIComponent(symbol)
export const getResearchMarketData = (symbol, signal) => read(marketDataPath(symbol), undefined, signal)
export async function refreshResearchMarketData(symbol, signal, intradayOnly = false) {
  const body = intradayOnly ? { intradayOnly } : {}
  const { data } = await api.post('/api' + marketDataPath(symbol) + '/refresh', body, { signal, timeout: 70_000 })
  return data
}

export const getModels = (signal) => read('/intelligence/models', undefined, signal)
export const getSignalPerformance = (signal) => read('/intelligence/signal-performance', undefined, signal)
export const getModelMetrics = (model, signal) => read('/intelligence/model-metrics/' + encodeURIComponent(model), undefined, signal)
export async function getResearchHistory(symbol, interval, horizon, fromTime, toTime, signal) {
  const load = (kind, extra) => read('/intelligence/' + kind + '/' + encodeURIComponent(symbol),
    { interval, fromTime, toTime, limit: 200, ...extra }, signal)
  const [signals, predictions, patterns] = await Promise.all([
    load('signals', { horizon }), load('predictions', { horizon }), load('patterns'),
  ])
  return { signals: signals.items, predictions: predictions.items, patterns: patterns.items }
}
