import { integer, invalid, symbol } from '../http.js'
import { parseDate } from '../market/validation.js'
import { allocation, portfolio } from './portfolio.js'
import { benchmark, calendar, dailyActivity, riskMetrics, tradeHistory, tradingMetrics } from './analytics.js'
import { filterDates, performance, periodReturns } from './performance.js'
import { journalEntry, journalList, journalWrite } from './journal.js'
import { sessionStatus } from '../market/quality.js'

const dates = ['from', 'to']

function filters(query) {
  const from = query.from == null ? null : new Date(parseDate(query.from, 'from'))
  const to = query.to == null ? null : new Date(parseDate(query.to, 'to'))
  if (from && to && from > to) throw invalid('The from date must precede or equal to.')
  return { from, to }
}

function page(items, query, max = 1000) {
  const limit = integer(query.limit ?? max, 'limit', max)
  const number = integer(query.page ?? 1, 'page', 10_000)
  return { items: items.slice((number - 1) * limit, number * limit), total: items.length, page: number, limit }
}

export function analyticsRoutes(router, { read, mode, key, service }) {
  const selectedPerformance = async (db, { wallet, replay }, _now, request) =>
    filterDates(await performance(db, wallet.account_id, replay?.stock_id), filters(request.query))
  router.get('/portfolio/allocation', read(async (db, { wallet, replay }, now) => allocation(await portfolio(db, wallet, replay, now))))
  router.get('/portfolio/performance', read(async (...args) => {
    const rows = await selectedPerformance(...args)
    return { ...page(rows, args[3].query, 4000), weekly: periodReturns(rows, 'week'), monthly: periodReturns(rows, 'month') }
  }, [...dates, 'limit', 'page']))
  router.get('/portfolio/drawdown', read(async (...args) => {
    const rows = await selectedPerformance(...args)
    const { currentDrawdown, maximumDrawdown } = riskMetrics(rows)
    const result = rows.map(({ market_time, drawdownPercent }) => ({ market_time, drawdownPercent }))
    return { ...page(result, args[3].query, 4000), currentDrawdown, maximumDrawdown }
  }, [...dates, 'limit', 'page']))
  router.get('/portfolio/benchmark', read((db, { wallet, replay }, _now, request) => benchmark(db, wallet.account_id,
    replay, filters(request.query), symbol(request.query.symbol ?? 'NIFTY50')), [...dates, 'symbol']))

  const activity = (query, select) => read(async (db, { wallet }, _now, request) => {
    const { trades, outcomes } = await tradeHistory(db, wallet.account_id, filters(request.query))
    return select(trades, outcomes, request.query)
  }, [...dates, ...query])
  router.get('/analytics/trading-summary', activity([], tradingMetrics))
  router.get('/analytics/profit-loss', activity(['limit', 'page'], (trades, outcomes, query) => page(dailyActivity(trades, outcomes).reverse(), query)))
  router.get('/analytics/trade-performance', activity(['limit', 'page'], (_trades, outcomes, query) => page(outcomes.reverse(), query, 200)))
  router.get('/analytics/risk-metrics', read(async (...args) => riskMetrics(await selectedPerformance(...args)), dates))
  router.get('/analytics/trading-calendar', read(async (db, { wallet, replay }, now, request) => {
    const effective = replay?.market_time ?? new Date(sessionStatus(now).date + 'T00:00:00Z')
    const month = request.query.month ?? effective.toISOString().slice(0, 7)
    if (!/^\d{4}-\d{2}$/.test(month)) throw invalid('Specify a month as YYYY-MM.')
    const from = new Date(parseDate(month + '-01', 'month'))
    const to = new Date(from)
    to.setUTCMonth(to.getUTCMonth() + 1, 0)
    if (request.query.date != null) {
      const date = new Date(parseDate(request.query.date, 'trade date'))
      if (date < from || date > to) throw invalid('Trade date must be in the selected month.')
      const { trades } = await tradeHistory(db, wallet.account_id, { from: date, to: date })
      return page(trades.reverse(), request.query, 200)
    }
    return calendar(db, wallet.account_id, from, to, effective)
  }, ['month', 'date', 'limit', 'page']))

  router.get('/journal', read((db, { wallet }, _now, request) =>
    journalList(db, wallet.account_id, request.query, filters(request.query)), [...dates, 'q', 'strategy', 'planFollowed', 'before', 'limit']))
  router.get('/journal/:id', read((db, { wallet }, _now, request) => journalEntry(db, wallet.account_id, integer(request.params.id, 'journal ID'))))
  router.post('/journal', async (request, response) =>
    response.status(201).json(await journalWrite(service, mode(request), key(request), null, request.body, 'POST')))
  router.patch('/journal/:id', async (request, response) => response.json(await journalWrite(service, mode(request), key(request),
    integer(request.params.id, 'journal ID'), request.body, 'PATCH')))
  router.delete('/journal/:id', async (request, response) => {
    await journalWrite(service, mode(request), key(request), integer(request.params.id, 'journal ID'), request.body, 'DELETE')
    response.sendStatus(204)
  })
}
