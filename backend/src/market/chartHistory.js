import { calculateIndicators, indicatorSelection } from './indicators.js'
import { candleSeries, contiguousRuns, dailySessionBounds, reviewedDailySessions } from './candleSeries.js'
import { calendarDates, intradayMinutes, providerCapabilities, ranges } from './timeframes.js'
import { historyOptions } from './validation.js'
import { invalid } from '../http.js'

const date = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10)

async function researchBars(db, entity, cutoff) {
  const { rows } = await db.query(`SELECT candle_interval AS interval,extract(epoch FROM timestamp)::float8 AS time,
    extract(epoch FROM end_at)::float8 AS "endTime",extract(epoch FROM available_at)::float8 AS "storedAt",
    session_date::text AS "sessionDate",open::float8,high::float8,low::float8,close::float8,volume::float8,
    price_adjustment AS "priceAdjustment",source FROM ml_imported_candles WHERE stock_id=$1
    AND end_at<=$2 AND available_at<=$2 AND volume>0 ORDER BY timestamp`, [entity.id, new Date(cutoff * 1000)])
  return Object.groupBy(rows.map((row) => ({ ...row, completed: true, availableAt: row.storedAt,
    openTime: row.interval === '1d' ? dailySessionBounds(row.time, entity.exchange).openTime : row.time })), ({ interval }) => interval)
}

export async function candleInputs(db, entity, kind, { cutoff = Date.now() / 1000, replay = false, needCalendar = true, research = false } = {}) {
  const [table, field] = kind === 'index' ? ['market_index_prices', 'index_id'] : ['stock_prices', 'stock_id']
  const settings = { holidays: process.env.MARKET_HOLIDAYS, tradingDays: process.env.MARKET_TRADING_DAYS }
  const limit = new Date(cutoff * 1000)
  const { rows } = await db.query(`SELECT extract(epoch FROM timestamp)::float8 AS time, open::float8, high::float8,
    low::float8, close::float8, volume::float8, price_adjustment AS "priceAdjustment", data_source AS source,
    extract(epoch FROM available_at)::float8 AS "storedAt"
    FROM ${table} WHERE ${field}=$1 AND candle_interval='1d' AND timestamp <= $2
    AND (NOT $3 OR (price_adjustment='provider_ohlc' AND volume>0))
    ORDER BY timestamp`, [entity.id, limit, replay])
  const native = research && !replay && kind === 'stock' ? await researchBars(db, entity, cutoff) : {}
  const authorizedDaily = native['1d'] ?? []
  delete native['1d']
  const reviewed = calendarDates([...rows, ...authorizedDaily].map((row) => row.time), settings, cutoff)
  const allowed = new Set(reviewed)
  const bars = rows.filter((row) => allowed.has(row.time)).map((row) => {
    const bounds = dailySessionBounds(row.time, entity.exchange)
    return { ...row, ...bounds, sessionDate: date(row.time), completed: true,
      availableAt: replay ? bounds.endTime : Math.max(bounds.endTime, row.storedAt) }
  }).filter((row) => row.availableAt <= cutoff)
  const observed = new Set(bars.map(({ time }) => time))
  for (const row of authorizedDaily) {
    if (!observed.has(row.time) && allowed.has(row.time)) bars.push(row)
  }
  bars.sort((a, b) => a.time - b.time)
  if (!needCalendar || !bars.length && !Object.keys(native).length) return { bars, native, sessions: reviewed, cutoff, replay }

  // Use all observations from the listing's exchange to detect a missing
  // instrument candle. Reviewed dates also establish sessions with no feed.
  const reference = await db.query(`SELECT extract(epoch FROM timestamp)::float8 AS time,
    extract(epoch FROM min(available_at))::float8 AS "storedAt" FROM (
      SELECT p.timestamp, min(p.available_at) AS available_at FROM stock_prices p JOIN stocks s ON s.id=p.stock_id
      WHERE s.exchange=$1 AND p.candle_interval='1d' AND p.timestamp<=$2 AND ($3 OR p.available_at<=$2)
      GROUP BY p.timestamp
      UNION ALL
      SELECT p.timestamp, min(p.available_at) AS available_at FROM market_index_prices p JOIN market_indices i ON i.id=p.index_id
      WHERE i.exchange=$1 AND p.candle_interval='1d' AND p.timestamp<=$2 AND ($3 OR p.available_at<=$2)
      GROUP BY p.timestamp
    ) observations GROUP BY timestamp`, [entity.exchange, limit, replay])
  const knownAt = new Map(reference.rows.map(({ time, storedAt }) => {
    const { endTime } = dailySessionBounds(time, entity.exchange)
    return [time, replay ? endTime : Math.max(endTime, storedAt)]
  }))
  if (research) {
    const { rows: importedDates } = await db.query(`SELECT extract(epoch FROM p.timestamp)::float8 AS time,
      extract(epoch FROM min(p.available_at))::float8 AS "storedAt" FROM ml_imported_candles p JOIN stocks s ON s.id=p.stock_id
      WHERE s.exchange=$1 AND p.candle_interval='1d' AND p.available_at<=$2 AND p.volume>0 GROUP BY p.timestamp`,
    [entity.exchange, limit])
    for (const { time, storedAt } of importedDates) knownAt.set(time, Math.min(knownAt.get(time) ?? Infinity, storedAt))
  }
  const dates = calendarDates(reviewedDailySessions(entity.exchange, cutoff), settings, cutoff)
  for (const time of dates) {
    if (!knownAt.has(time)) knownAt.set(time, dailySessionBounds(time, entity.exchange).endTime)
  }
  const sessions = calendarDates([...bars.map((row) => row.time), ...knownAt.keys()], settings, cutoff)
  return { bars, native, sessions, cutoff, replay, knownAt }
}

const visible = (bars, options) => {
  const from = options.from == null ? -Infinity : Date.parse(options.from) / 1000
  const to = Date.parse(options.to) / 1000
  return bars.filter((bar) => bar.sessionDate >= (from === -Infinity ? '' : date(from)) && bar.sessionDate <= date(to))
}

export function historyView(inputs, entity, options) {
  const series = candleSeries(inputs, options.interval)
  if (Object.hasOwn(intradayMinutes, options.interval) && !series.length) throw invalid('This interval has no validated provider data.')
  const matched = visible(series, options)
  const items = matched.slice(-options.limit)
  const latest = items.at(-1)
  const selection = options.indicators ?? []
  const keys = new Set(items.map((row) => row.time))
  // Warm-up comes from real older bars and uses the same provider and adjustment regime.
  const runs = selection.length && latest ? contiguousRuns(series.slice(0, series.indexOf(latest) + 1), inputs, options.interval) : []
  const indicators = selection.map(({ id }) => ({ id, series: [] }))
  for (const run of runs) {
    calculateIndicators(run, selection).forEach((indicator, index) => {
      const entry = indicators[index]
      Object.assign(entry, { label: indicator.label, display: indicator.display })
      for (const type of ['series', 'visualSeries']) {
        if (!indicator[type]) continue
        entry[type] ??= []
        indicator[type].forEach(({ name, data }, i) => {
          const buffer = entry[type][i] ?? { name, data: [] }
          buffer.data.push(...data.filter((point) => keys.has(point.time)))
          entry[type][i] = buffer
        })
      }
    })
  }
  const intraday = Object.hasOwn(intradayMinutes, options.interval)
  return {
    symbol: entity.symbol, interval: options.interval, from: options.from?.slice(0, 10) ?? null, to: options.to.slice(0, 10),
    classification: inputs.replay ? 'Historical replay' : options.interval === '1d' ? 'Historical daily OHLCV' :
      intraday ? 'Completed intraday OHLCV' : inputs.native?.[options.interval]?.length ? 'Historical OHLCV' : 'Aggregated historical OHLCV',
    observedAt: latest ? (intraday ? new Date(latest.endTime * 1000).toISOString() : latest.sessionDate + 'T00:00:00.000Z') : null,
    source: latest?.source ?? null, sources: [...new Set(items.map(({ source }) => source))], priceAdjustment: latest?.priceAdjustment ?? null,
    availability: inputs.replay ? 'simulated_session_clock' : 'stored_revision',
    coverage: items.length ? { from: items[0].sessionDate, to: latest.sessionDate, total: matched.length,
      nextTo: matched.length > options.limit ? matched.at(-options.limit - 1).sessionDate : null } : null,
    items, indicators,
  }
}

export function capabilities(inputs) {
  const provider = providerCapabilities.yahoo
  const records = provider.intervals.map((entry) => ({ ...entry, items: candleSeries(inputs, entry.id) }))
  const anchor = records.map(({ items }) => items.at(-1)?.sessionDate).filter(Boolean).sort().at(-1) ?? null
  return { provider: 'Yahoo Finance via yfinance', calendar: provider.calendar, asOfDate: anchor,
    intervals: records.map(({ stored, reason, items, ...entry }) => {
      return { ...entry, enabled: items.length > 0, reason: items.length ? null : reason ?? 'No complete bars for this instrument.',
        coverage: items.length ? { from: items[0].sessionDate, to: items.at(-1).sessionDate } : null,
        ranges: Object.keys(ranges).map((id) => ({
          id, enabled: Boolean(items.length && visible(items, historyOptions({ range: id, to: items.at(-1).sessionDate })).length),
        })),
      }
    }),
  }
}

export function chartOptions(query, now, research = false) {
  const options = historyOptions(query, now, research)
  if (query.indicators !== undefined) {
    let indicators
    try { indicators = JSON.parse(query.indicators) } catch { indicators = null }
    options.indicators = indicatorSelection(indicators, Object.hasOwn(intradayMinutes, options.interval))
  }
  return options
}
