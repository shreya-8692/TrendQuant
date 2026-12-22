import { Router } from 'express'
import { checkQuery, integer, invalid, missing, symbol, text } from '../http.js'
import { first } from './execution.js'
import { object, replayClock } from './policy.js'
import { portfolio } from './portfolio.js'
import { analyticsRoutes } from './analyticsRoutes.js'
import { candleInputs, capabilities, chartOptions, historyView } from '../market/chartHistory.js'
import { chartPreferenceRoutes } from './chartPreferences.js'

const orderStates = ['PENDING', 'TRIGGERED', 'EXECUTED', 'CANCELLED', 'REJECTED', 'EXPIRED']
const paths = ['/wallet', '/orders', '/trades', '/portfolio', '/positions', '/notifications', '/replay', '/analytics', '/journal', '/chart-preferences']
const walletView = (wallet, replay) => ({
  currency: wallet.currency, availableFunds: wallet.available_balance, reservedFunds: wallet.reserved_balance,
  mode: replay ? 'REPLAY' : 'MARKET_DATA',
})

const orderSelect = `SELECT x.*,s.provider_symbol AS symbol,x.created_at AS time,x.order_type AS type,
  x.limit_price AS "limitPrice",s.currency FROM orders x JOIN stocks s ON s.id=x.stock_id`
const tradeSelect = `SELECT x.*,s.provider_symbol AS symbol,x.executed_at AS time,s.currency
  FROM trades x JOIN stocks s ON s.id=x.stock_id`

export function paperRoutes(service, access) {
  const router = Router()
  router.use(paths, (request, response, next) => {
    if (!service || !access?.permits(request)) throw missing('Development paper trading is unavailable.')
    response.set('Cache-Control', 'no-store')
    if (!['GET', 'HEAD'].includes(request.method)) checkQuery(request.query, [])
    if (request.method !== 'GET' && request.method !== 'HEAD' && !request.is('application/json')) throw invalid('Send a JSON body.')
    next()
  })

  const mode = (request) => {
    const session = request.get('x-replay-session')
    return session == null ? 'MARKET_DATA' : String(integer(session, 'replay session ID'))
  }
  const key = (request) => text(request.get('idempotency-key'), 'Idempotency-Key', 100)
  const read = (handler, queryFields = []) => async (request, response) => {
    checkQuery(request.query, queryFields)
    response.json(await service.read(mode(request), (db, ctx, now) => handler(db, ctx, now, request)))
  }
  const list = (select, scopeField, { orders = false } = {}) => read(async (db, { wallet }, _now, request) => {
    const limit = request.query.limit == null ? 100 : integer(request.query.limit, 'limit', 200)
    const before = request.query.before == null ? null : integer(request.query.before, 'before')
    const values = [scopeField === 'wallet_id' ? wallet.id : wallet.account_id, before, limit + 1]
    let filters = ''
    if (orders) {
      const { q, status } = request.query
      if (status != null && !orderStates.includes(status)) throw invalid('Invalid order status.')
      values.push(status ?? null, q == null ? null : text(q, 'order search', 100))
      filters = `AND ($4::text IS NULL OR x.status=$4)
        AND ($5::text IS NULL OR strpos(lower(concat_ws(' ', x.id, s.provider_symbol, x.order_type,
          x.side, x.quantity, x.status)),lower($5))>0)`
    }
    const { rows } = await db.query(`${select} WHERE x.${scopeField}=$1 AND ($2::bigint IS NULL OR x.id<$2)
      ${filters} ORDER BY x.id DESC LIMIT $3`, values)
    const items = rows.slice(0, limit)
    return { items, nextBefore: rows.length > limit ? items.at(-1).id : null }
  }, orders ? ['limit', 'before', 'q', 'status'] : ['limit', 'before'])
  const detail = (select, alias) => read(async (db, { wallet }, _now, request) => {
    const id = integer(request.params.id, 'ID')
    const data = await first(db, select + ` WHERE ${alias}.account_id=$1 AND ${alias}.id=$2`, [wallet.account_id, id])
    if (!data) throw missing('Paper account entry was not found.')
    return data
  })
  const summary = (pick) => read(async (db, { wallet, replay }, now) => pick(await portfolio(db, wallet, replay, now)))

  router.get('/wallet', read((_db, { wallet, replay }) => walletView(wallet, replay)))
  router.get('/wallet/transactions', list(`SELECT x.*,x.transaction_type AS type,x.created_at AS time,
    x.balance_after AS balance,x.reserved_after AS "reservedFunds",'INR' AS currency FROM wallet_transactions x`, 'wallet_id'))
  for (const operation of ['deposit', 'withdraw']) {
    router.post('/wallet/' + operation, async (request, response) =>
      response.json(await service.funds(mode(request), key(request), request.body, operation === 'withdraw')))
  }

  router.get('/orders', list(orderSelect, 'account_id', { orders: true }))
  router.get('/orders/:id', detail(orderSelect, 'x'))
  router.post('/orders', async (request, response) =>
    response.status(201).json(await service.place(mode(request), key(request), request.body)))
  router.patch('/orders/:id', async (request, response) =>
    response.json(await service.amend(mode(request), key(request), integer(request.params.id, 'order ID'), request.body)))
  router.post('/orders/:id/cancel', async (request, response) => {
    object(request.body, [])
    response.json(await service.cancel(mode(request), key(request), integer(request.params.id, 'order ID')))
  })

  router.get('/trades', list(tradeSelect, 'account_id'))
  router.get('/trades/:id', detail(tradeSelect, 'x'))
  router.get('/notifications', list(`SELECT x.id,x.event_type AS type,x.created_at AS time,x.reference_id,
    replace(x.event_type,'_',' ') AS message,x.payload FROM trading_events x`, 'account_id'))
  router.get('/portfolio/summary', summary((data) => data))
  router.get(['/portfolio/holdings', '/positions'], summary((data) => ({ items: data.holdings })))
  analyticsRoutes(router, { read, mode, key, service })
  chartPreferenceRoutes(router, { read, mode, key, service })

  router.get('/replay', async (request, response) => {
    checkQuery(request.query, [])
    response.json({ replay: (await service.getReplay()) ?? null })
  })
  router.post('/replay/start', async (request, response) =>
    response.status(201).json(await service.startReplay(key(request), request.body)))
  router.post('/replay/advance', async (request, response) =>
    response.json(await service.advanceReplay(key(request), request.body)))
  router.post('/replay/stop', async (request, response) =>
    response.json(await service.stopReplay(key(request), request.body)))
  router.get(['/replay/stocks/:symbol', '/replay/stocks/:symbol/timeframe-capabilities'], read(async (db, { replay }, _now, request) => {
    if (!replay) throw missing('No historical replay is active.')
    const ticker = symbol(request.params.symbol)
    const stock = await first(db, `SELECT id, provider_symbol AS symbol, symbol AS ticker, company_name AS name,
      exchange,sector,industry,currency FROM stocks WHERE is_active AND (provider_symbol=$1 OR symbol=$1)
      ORDER BY (provider_symbol=$1) DESC,(exchange='NSE') DESC,id LIMIT 1`, [ticker])
    if (!stock) throw missing('Stock was not found.')
    const cutoff = +replayClock(replay) / 1000
    const isCapabilities = request.path.endsWith('/timeframe-capabilities')
    const options = chartOptions(request.query, +replay.market_time)
    if (isCapabilities) checkQuery(request.query, [])
    const inputs = await candleInputs(db, stock, 'stock', { cutoff, replay: true, needCalendar: isCapabilities || options.interval !== '1d' })
    if (isCapabilities) return capabilities(inputs)
    const bar = inputs.bars.at(-1)
    const previous = inputs.bars.at(-2)
    return {
      quote: { ...stock, ...bar, classification: 'Historical replay', observedAt: bar ? bar.sessionDate + 'T00:00:00.000Z' : null,
        quality: !bar ? 'unavailable' : bar.time < +replay.market_time / 1000 ? 'stale' : 'last_available',
        price: bar?.close, previousClose: previous?.close },
      history: historyView(inputs, stock, options),
    }
  }, ['interval', 'range', 'from', 'to', 'limit', 'indicators']))
  return router
}
