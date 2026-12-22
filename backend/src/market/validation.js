import { checkQuery, integer, invalid, text } from '../http.js'
import { intradayMinutes, ranges, storedIntervals } from './timeframes.js'

export const SORT_COLUMNS = {
  symbol: '"ticker"', name: 'name', price: 'price', changePercent: '"changePercent"', volume: 'volume',
}

export function listingOptions(query, searchRoute = false) {
  checkQuery(query, ['exchange', 'sector', 'search', 'sort', 'order', 'limit', 'page', ...(searchRoute ? ['q'] : [])])
  if (searchRoute && (!query.q || query.search !== undefined)) throw invalid('Specify a search term with q.')
  const search = query.q ?? query.search
  const sort = query.sort ?? 'symbol'
  const order = query.order ?? (['price', 'changePercent', 'volume'].includes(sort) ? 'desc' : 'asc')
  if (!Object.hasOwn(SORT_COLUMNS, sort) || !['asc', 'desc'].includes(order)) throw invalid('Invalid sorting options.')
  return {
    exchange: query.exchange === undefined ? null : text(query.exchange, 'exchange', 12).toUpperCase(),
    sector: query.sector === undefined ? null : text(query.sector, 'sector', 80),
    search: search === undefined ? null : text(search, 'search', 80),
    sort: SORT_COLUMNS[sort], order: order.toUpperCase(),
    limit: integer(query.limit ?? 20, 'limit', 100),
    page: integer(query.page ?? 1, 'page', 10000),
  }
}

const day = 86_400_000

export function parseDate(value, field) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) throw invalid(`Invalid ${field} date.`)
  const at = Date.parse(`${value}T00:00:00Z`)
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== value) throw invalid(`Invalid ${field} date.`)
  return at
}

export function historyOptions(query, now = Date.now(), research = false) {
  checkQuery(query, ['range', 'interval', 'from', 'to', 'limit', 'indicators'])
  const range = query.range ?? 'all'
  const interval = query.interval ?? '1d'
  if (!storedIntervals.includes(interval) && !(research && Object.hasOwn(intradayMinutes, interval))) {
    throw invalid('This interval has no validated provider data.')
  }
  if (!Object.hasOwn(ranges, range) || (query.range !== undefined && query.from !== undefined)) {
    throw invalid('Use a supported range or an explicit from date.')
  }
  const to = query.to === undefined ? Math.floor(now / day) * day : parseDate(query.to, 'to')
  const start = range === 'ytd' ? Date.UTC(new Date(to).getUTCFullYear(), 0, 1)
    : ranges[range] ? to - (ranges[range] - 1) * day : null
  const from = query.from === undefined ? start : parseDate(query.from, 'from')
  if (from !== null && from > to) throw invalid('The from date must precede or equal to.')
  return {
    interval, range,
    from: from === null ? null : new Date(from).toISOString(),
    to: new Date(to).toISOString(), limit: integer(query.limit ?? 3000, 'limit', 3000),
  }
}

export function rankingLimit(query) {
  checkQuery(query, ['limit'])
  return integer(query.limit ?? 10, 'limit', 100)
}
