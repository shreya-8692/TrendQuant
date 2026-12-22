import { Router } from 'express'
import { checkQuery, invalid, requireDatabase, symbol } from '../http.js'
import { candleInputs, capabilities, chartOptions } from './chartHistory.js'
import { indicatorCatalog } from './indicators.js'
import { sessionStatus } from './quality.js'
import { findIndex, findStock, history, listIndices, listStocks, marketDataStatus, overview, rankings } from './repository.js'
import { listingOptions, rankingLimit } from './validation.js'

export function marketRoutes(database, intelligence) {
  const router = Router()
  const db = () => requireDatabase(database)
  const status = () => sessionStatus(new Date(), process.env.MARKET_HOLIDAYS, process.env.MARKET_TRADING_DAYS)
  const research = (request) => Boolean(intelligence?.token && intelligence.access?.permits(request))
  router.get('/market/timeframe-capabilities', async (request, response) => {
    checkQuery(request.query, ['symbol', 'kind'])
    const kind = request.query.kind ?? 'stock'
    if (!['stock', 'index'].includes(kind)) throw invalid('Invalid instrument kind.')
    const ticker = request.query.symbol
    const authorized = kind === 'stock' && research(request)
    const inputs = ticker ? await candleInputs(db(), await (kind === 'index' ? findIndex : findStock)(db(), symbol(ticker), true, authorized),
      kind, { research: authorized })
      : { bars: [], sessions: [], cutoff: Date.now() / 1000 }
    response.json(capabilities(inputs))
  })
  router.get('/indicators/catalog', (request, response) => {
    checkQuery(request.query, ['session'])
    const session = request.query.session
    if (session !== undefined && session !== 'intraday') throw invalid('Invalid indicator session.')
    response.json({ items: indicatorCatalog(research(request) ? session : undefined), drawingTools: ['Horizontal price level'], chartPatterns: [] })
  })
  router.get('/market/status', async (request, response) => {
    checkQuery(request.query, [])
    const data = database ? await marketDataStatus(database) : { latest: null, providerStatus: 'not_configured' }
    response.json({ ...status(), ...data })
  })
  router.get('/market/overview', async (request, response) => {
    checkQuery(request.query, [])
    response.json(await overview(db(), status()))
  })
  router.get('/market/indices', async (request, response) => {
    checkQuery(request.query, [])
    response.json({ items: await listIndices(db()) })
  })
  router.get('/market/indices/:symbol/history', async (request, response) => {
    const options = chartOptions(request.query)
    const index = await findIndex(db(), symbol(request.params.symbol))
    response.json(await history(db(), index, options, 'index'))
  })
  for (const [path, kind] of [['gainers', 'gainers'], ['losers', 'losers'], ['most-active', 'active']]) {
    router.get(`/market/${path}`, async (request, response) => {
      const limit = rankingLimit(request.query)
      response.json({ items: await rankings(db(), kind, limit) })
    })
  }
  router.get(['/stocks', '/stocks/search'], async (request, response) => {
    const options = listingOptions(request.query, request.path === '/stocks/search')
    response.json(await listStocks(db(), options, research(request)))
  })
  router.get('/stocks/:symbol/history', async (request, response) => {
    const authorized = research(request)
    const options = chartOptions(request.query, undefined, authorized)
    const stock = await findStock(db(), symbol(request.params.symbol), true, authorized)
    response.json(await history(db(), stock, options, 'stock', authorized))
  })
  router.get(['/stocks/:symbol', '/stocks/:symbol/quote', '/stocks/:symbol/company'], async (request, response) => {
    checkQuery(request.query, [])
    const code = symbol(request.params.symbol)
    response.json(await findStock(db(), code, request.path.endsWith('/company'), research(request)))
  })
  return router
}
