import { invalid, symbol } from '../http.js'
import { findStock } from '../market/repository.js'
import { indicatorSelection } from '../market/indicators.js'
import { intradayMinutes, ranges, storedIntervals } from '../market/timeframes.js'
import { historyOptions } from '../market/validation.js'
import { amount, object } from './policy.js'
import { first } from './execution.js'

const intervals = [...storedIntervals, ...Object.keys(intradayMinutes)]
const overlayFields = ['signals', 'historical', 'patterns', 'patternMarkers', 'structure', 'levels', 'zones',
  'indicators', 'forecast', 'entry', 'stop', 'target']

function settings(body) {
  const input = object(body, ['type', 'interval', 'range', 'from', 'to', 'indicators', 'drawings', 'comparisons', 'horizon', 'overlays', 'alpha'])
  const { type, interval, range, from, to } = input
  if (!['candle', 'line'].includes(type) || !intervals.includes(interval) || ![...Object.keys(ranges), 'custom'].includes(range)) {
    throw invalid('Invalid chart preferences.')
  }
  if (range === 'custom') {
    if (!from || !to) throw invalid('Enter both dates for a custom range.')
    historyOptions({ from, to })
  }
  const drawings = input.drawings ?? []
  const comparisons = input.comparisons ?? []
  if (!Array.isArray(drawings) || drawings.length > 10 || !Array.isArray(comparisons) || comparisons.length > 3 ||
    new Set(comparisons).size !== comparisons.length || comparisons.some((value) => value === interval || !intervals.includes(value))) {
    throw invalid('Invalid drawing or comparison preferences.')
  }
  const horizon = input.horizon ?? 5
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 60) throw invalid('Forecast horizon must be 1 to 60 candles.')
  const overlays = input.overlays === undefined ? undefined : object(input.overlays, [...overlayFields, 'hiddenFamilies'])
  const hidden = overlays?.hiddenFamilies === undefined ? [] : overlays.hiddenFamilies
  if (overlays && (overlayFields.some((key) => Object.hasOwn(overlays, key) && typeof overlays[key] !== 'boolean') ||
    !Array.isArray(hidden) || hidden.length > 16 || new Set(hidden).size !== hidden.length ||
    hidden.some((name) => typeof name !== 'string' || !/^[A-Za-z ]{1,40}$/.test(name)))) {
    throw invalid('Invalid research overlay preferences.')
  }
  const alpha = input.alpha === undefined ? undefined : object(input.alpha, ['automatic', 'minimum', 'cooldown'])
  if (alpha && (typeof alpha.automatic !== 'boolean' ||
    alpha.minimum !== 0 && (!Number.isFinite(alpha.minimum) || alpha.minimum < .55 || alpha.minimum > 1) ||
    !Number.isInteger(alpha.cooldown) || alpha.cooldown < 0 || alpha.cooldown > 20)) {
    throw invalid('Invalid TrendQuant Alpha V2 preferences.')
  }
  return { type, interval, range, from: range === 'custom' ? from : null, to: range === 'custom' ? to : null,
    indicators: indicatorSelection(input.indicators ?? [], Object.hasOwn(intradayMinutes, interval)),
    drawings: drawings.map((value) => amount(value, 'price level')),
    comparisons, horizon, ...(overlays ? { overlays } : {}), ...(alpha ? { alpha } : {}) }
}

export function chartPreferenceRoutes(router, { read, mode, key, service }) {
  router.get('/chart-preferences/:symbol', read(async (db, { wallet }, _now, request) => {
    const stock = await findStock(db, symbol(request.params.symbol), true)
    const row = await first(db, 'SELECT settings FROM chart_preferences WHERE account_id=$1 AND stock_id=$2', [wallet.account_id, stock.id])
    return { settings: row?.settings ?? null }
  }))
  router.post('/chart-preferences/:symbol', async (request, response) => {
    const ticker = symbol(request.params.symbol)
    const updated = settings(request.body)
    response.json(await service.mutate(mode(request), key(request), JSON.stringify(['chart-preferences', ticker, updated]),
      async (db, { wallet }) => {
        const stock = await findStock(db, ticker, true)
        await db.query(`INSERT INTO chart_preferences VALUES($1,$2,$3)
          ON CONFLICT (account_id,stock_id) DO UPDATE SET settings=excluded.settings`, [wallet.account_id, stock.id, updated])
        return { data: { settings: updated }, events: [] }
      }))
  })
}
