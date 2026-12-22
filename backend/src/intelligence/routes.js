import axios from 'axios'
import { Router } from 'express'
import { HttpError, checkQuery, integer, invalid, missing, requireDatabase, symbol, text } from '../http.js'
import { providerCapabilities } from '../market/timeframes.js'
import { indicatorSelection } from '../market/indicators.js'
import { findStock } from '../market/repository.js'
import { parseDate } from '../market/validation.js'
import { first } from '../paper/execution.js'
import { object } from '../paper/policy.js'

const intervals = providerCapabilities.yahoo.intervals.map((item) => item.id)
const horizons = [1, 3, 5, 10, 20]
const validTimeRange = (start, end) => Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
  start >= -62135596800 && end <= 253402300799 && 0 <= end - start && end - start <= 60 * 366 * 86_400
const fields = ['symbol', 'exchange', 'interval', 'startDate', 'endDate', 'startTime', 'endTime', 'comparisonTimeframes', 'indicatorFeatures',
  'forecastHorizon', 'minimumConfidence', 'cooldownBars']

export function analysisOptions(body) {
  object(body, fields)
  const { exchange, interval, startDate, endDate, startTime, endTime, comparisonTimeframes = [], indicatorFeatures = [],
    forecastHorizon = 5, minimumConfidence = 0, cooldownBars = 3 } = body
  if (!['NSE', 'BSE'].includes(exchange) || !intervals.includes(interval) || !horizons.includes(forecastHorizon)) {
    throw invalid('Choose a supported exchange, interval and forecast horizon.')
  }
  if (typeof startDate !== 'string' || typeof endDate !== 'string') throw invalid('Specify both chart dates.')
  const from = parseDate(startDate, 'start')
  const to = parseDate(endDate, 'end')
  if (from > to || to - from > 60 * 366 * 86_400_000) throw invalid('Choose an ordered chart range of up to 60 years.')
  if ((startTime !== undefined || endTime !== undefined) && !validTimeRange(startTime, endTime)) {
    throw invalid('Use ordered viewport bounds in Unix seconds.')
  }
  if (!Array.isArray(comparisonTimeframes) || comparisonTimeframes.length > 3 || new Set(comparisonTimeframes).size !== comparisonTimeframes.length ||
    comparisonTimeframes.some((id) => id === interval || !intervals.includes(id))) throw invalid('Invalid comparison intervals.')
  if (minimumConfidence !== 0 && (!Number.isFinite(minimumConfidence) || minimumConfidence < .55 || minimumConfidence > 1)) {
    throw invalid('Invalid confidence threshold.')
  }
  if (!Number.isInteger(cooldownBars) || cooldownBars < 0 || cooldownBars > 20) throw invalid('Invalid signal cooldown.')
  const intraday = /^(\d+m|\d+h)$/.test(interval)
  return { symbol: symbol(body.symbol), exchange, interval, startDate, endDate, startTime, endTime, comparisonTimeframes, forecastHorizon,
    minimumConfidence, cooldownBars, indicatorFeatures: indicatorSelection(indicatorFeatures, intraday) }
}

export function intelligenceRoutes({ database, mlServiceUrl, intelligence, paper, access }) {
  const router = Router()
  router.use('/intelligence', (request, response, next) => {
    if (!intelligence?.token || !intelligence.access?.permits(request)) throw missing('Local intelligence is unavailable.')
    response.set('Cache-Control', 'no-store')
    next()
  })

  async function remote(path, options = {}) {
    try {
      const url = new URL('/internal/intelligence/' + path, mlServiceUrl)
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) ||
        url.username || url.password) throw new Error('Local ML service is required.')
      const { data } = await axios.request({ url: url.href, timeout: 25_000, maxRedirects: 0, proxy: false,
        headers: { 'X-TrendQuant-ML-Key': intelligence.token }, ...options })
      return data
    } catch (error) {
      if (error.response?.status === 404 && path.startsWith('model-metrics/')) throw missing('Model metrics are unavailable.')
      if (error.response?.status === 422) throw invalid('The analysis input could not be validated.')
      if (error.response?.status === 429) throw new HttpError(429, 'analysis_busy', 'Another analysis is running. Try again shortly.')
      throw new HttpError(503, 'intelligence_unavailable', 'The local intelligence service is unavailable.')
    }
  }

  async function context(request, stockId, analysis = false) {
    const requestedReplay = request.get('x-replay-session')
    if (!paper || !access?.permits(request)) {
      if (requestedReplay != null) throw missing('Historical replay is unavailable.')
      return {}
    }
    const replay = await paper.getReplay()
    if (requestedReplay != null && requestedReplay !== replay?.sessionId) throw missing('Historical replay is unavailable.')
    if (analysis && replay && requestedReplay !== replay.sessionId) {
      throw new HttpError(409, 'replay_active', 'Use the active replay session for historical analysis.')
    }
    if (replay) return { replayTime: replay.marketTime }
    const row = await first(requireDatabase(database), `SELECT a.id, EXISTS (
      SELECT 1 FROM holdings h WHERE h.account_id=a.id AND h.stock_id=$1 AND h.quantity>h.reserved_quantity
    ) AS holding FROM paper_accounts a WHERE a.account_key='development'`, [stockId ?? null])
    if (!row) return {}
    const marketObservation = analysis ? await paper.marketObservation(stockId) : undefined
    return { accountId: Number(row.id), hasHolding: row.holding, marketObservation }
  }

  router.post('/intelligence/analyze', async (request, response) => {
    checkQuery(request.query, [])
    const query = analysisOptions(request.body)
    const stock = await findStock(requireDatabase(database), query.symbol, true, true)
    if (stock.exchange !== query.exchange) throw missing('Stock was not found on the requested exchange.')
    const account = await context(request, stock.id, true)
    response.json(await remote('analyze', { method: 'POST', timeout: 55_000, data: { ...query, ...account, symbol: stock.symbol } }))
  })
  router.get('/intelligence/market-data/:symbol', async (request, response) => {
    checkQuery(request.query, [])
    const stock = await findStock(requireDatabase(database), symbol(request.params.symbol), true, true)
    response.json(await remote('market-data/' + encodeURIComponent(stock.symbol)))
  })
  router.post('/intelligence/market-data/:symbol/refresh', async (request, response) => {
    checkQuery(request.query, [])
    const { intradayOnly } = object(request.body ?? {}, ['intradayOnly'])
    if (intradayOnly !== undefined && typeof intradayOnly !== 'boolean') throw invalid('Invalid market refresh mode.')
    const account = await context(request)
    if (account.replayTime) throw new HttpError(409, 'replay_active', 'Market refresh is a current-market operation.')
    const stock = await findStock(requireDatabase(database), symbol(request.params.symbol), true, true)
    response.json(await remote('market-data/' + encodeURIComponent(stock.symbol) + '/refresh', {
      method: 'POST', timeout: 65_000, params: intradayOnly ? { intraday_only: true } : undefined,
    }))
  })
  router.get('/intelligence/models', async (request, response) => {
    checkQuery(request.query, [])
    response.json(await remote('models'))
  })
  router.get('/intelligence/live-quotes', async (request, response) => {
    checkQuery(request.query, [])
    if (paper && await paper.getReplay()) return response.json({ enabled: false, quotes: {} })
    response.json(await remote('live-quotes', { timeout: 3000 }))
  })
  router.get('/intelligence/signal-performance', async (request, response) => {
    checkQuery(request.query, [])
    const account = await context(request)
    if (!account.accountId || account.replayTime) return response.json({ items: [] })
    response.json(await remote('signal-performance', { params: { account_id: account.accountId } }))
  })
  router.get('/intelligence/model-metrics/:id', async (request, response) => {
    checkQuery(request.query, [])
    const id = text(request.params.id, 'model ID', 60)
    if (!/^(cnn|lstm|cnn-lstm|gru)-[a-z0-9]+-[0-9a-f]{20}$/.test(id)) throw invalid('Invalid model ID.')
    response.json(await remote('model-metrics/' + id))
  })
  for (const resource of ['patterns', 'predictions', 'signals']) {
    router.get(`/intelligence/${resource}/:symbol`, async (request, response) => {
      checkQuery(request.query, ['interval', 'limit', 'before', 'fromTime', 'toTime', ...(resource === 'patterns' ? [] : ['horizon'])])
      const stock = await findStock(requireDatabase(database), symbol(request.params.symbol), true, true)
      const { interval, limit, before, fromTime, toTime, horizon } = request.query
      if (interval != null && !intervals.includes(interval)) throw invalid('Invalid timeframe.')
      if ((fromTime !== undefined || toTime !== undefined) && (!/^-?\d+$/.test(fromTime) || !/^-?\d+$/.test(toTime) ||
        !validTimeRange(Number(fromTime), Number(toTime)))) throw invalid('Use ordered history bounds in Unix seconds.')
      if (horizon !== undefined && !horizons.map(String).includes(horizon)) throw invalid('Invalid forecast horizon.')
      const params = { interval, limit: integer(limit ?? 40, 'limit', 200), before: before == null ? null : integer(before, 'cursor'),
        from_time: fromTime, to_time: toTime, horizon }
      if (resource === 'signals') {
        const account = await context(request)
        if (!account.accountId || account.replayTime) return response.json({ items: [], nextBefore: null })
        params.account_id = account.accountId
      }
      response.json(await remote(resource + '/' + encodeURIComponent(stock.symbol), { params }))
    })
  }
  return router
}
