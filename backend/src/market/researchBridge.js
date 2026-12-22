import { stdin, stdout } from 'node:process'
import { pathToFileURL } from 'node:url'
import { candleSeries, contiguousRuns, dailySessionBounds, reviewedDailySessions } from './candleSeries.js'
import { calculateIndicators, indicatorSelection } from './indicators.js'
import { priceActionStudy, technicalStudy } from './researchStudies.js'
import { marketStructure } from './structure.js'
import { alignTimeframes, calendarDates, DAY, intradayMinutes, providerCapabilities } from './timeframes.js'

const coreIndicators = ['ema', 'rsi', 'atr', 'relative-volume', 'adx', 'macd', 'swing-levels',
  'higherHigh', 'higherLow', 'lowerHigh', 'lowerLow', 'bos', 'choch', 'breakout', 'retest', 'swingHigh', 'swingLow']
const extendedIndicators = ['sma', 'wma', 'hma', 'dema', 'tema', 'stochastic', 'stochrsi', 'dmi', 'bollinger',
  'supertrend', 'ichimoku', 'vwma', 'obv', 'mfi', 'cmf', 'cci', 'roc', 'williams', 'keltner', 'donchian', 'sar',
  'aroon', 'pivots', 'cpr', 'fib-retracement', 'fib-extension']
const legacyRatios = new Set(['ema', 'atr', 'macd', 'swing-levels'])
const markerIds = coreIndicators.slice(7)
const defaultComparisons = {
  '1m': ['5m', '15m'], '3m': ['15m', '1h'], '5m': ['15m', '1h'], '10m': ['30m', '2h'],
  '15m': ['1h', '4h'], '30m': ['2h', '4h'], '45m': ['1d', '1w'], '1h': ['4h', '1d'],
  '2h': ['4h', '1d'], '4h': ['1d', '1w'], '1d': ['1w', '1mo'], '2d': ['1w', '1mo'],
  '3d': ['1w', '1mo'], '1w': ['1mo', '3mo'], '2w': ['1mo', '3mo'], '1mo': ['3mo', '1y'],
  '3mo': ['6mo', '1y'], '6mo': ['1y'], '1y': [],
}
const expiryDays = { '1d': 5, '2d': 6, '3d': 8, '1w': 16, '2w': 30, '1mo': 65,
  '3mo': 190, '6mo': 370, '1y': 740 }
const date = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10)

function indicatorInputs(bars, interval, extended) {
  const intraday = Boolean(intradayMinutes[interval])
  const ids = extended ? [...coreIndicators, ...extendedIndicators, ...(intraday ? ['vwap'] : [])] : coreIndicators
  const selection = []
  for (let offset = 0; offset < ids.length; offset += 8) {
    selection.push(...indicatorSelection(ids.slice(offset, offset + 8).map((id) => ({ id })), intraday))
  }
  const byTime = new Map(bars.map((bar, index) => [bar.time, { bar, index }]))
  bars.forEach((bar) => { bar.technical = Object.fromEntries(markerIds.map((id) => [id, 0])) })
  for (const result of calculateIndicators(bars, selection)) {
    result.series.forEach(({ data }, series) => data.forEach(({ time, value }, point) => {
      const { bar, index } = byTime.get(time)
      const key = result.series.length > 1 ? result.id + series : result.id
      if (result.display === 'markers') bar.technical[key] = 1
      else if (legacyRatios.has(result.id)) bar.technical[key] = value / bar.close
      else if (result.display === 'overlay') bar.technical[key] = value / bar.close - 1
      else if (result.id === 'obv') {
        const previous = data[point - 20]
        const volume = index >= 20 ? bars.slice(index - 19, index + 1).reduce((sum, row) => sum + row.volume, 0) : 0
        if (previous && volume > 0) bar.technical[key] = (value - previous.value) / volume
      } else bar.technical[key] = value
    }))
  }
}

function higherInputs(series, inputs, interval, study) {
  return contiguousRuns(series, inputs, interval).flatMap((run) => {
    const structure = marketStructure(run, 2)
    const indicators = study ? calculateIndicators(run, indicatorSelection(['rsi', 'ema', 'relative-volume'].map((id) => ({ id })))) : []
    const values = new Map(indicators.map(({ id, series: [series] }) => [id, new Map(series.data.map(({ time, value }) => [time, value]))]))
    let availableAt = -Infinity
    let storedAt = -Infinity
    return run.map((bar, index) => {
      availableAt = Math.max(availableAt, bar.availableAt)
      storedAt = Math.max(storedAt, bar.storedAt)
      const close = bar.close
      const broken = structure.bos[index] != null || structure.choch[index] != null
      return { ...bar, availableAt, storedAt, trend: index ? close / run[index - 1].close - 1 : null,
        indicators: Object.fromEntries([...values].map(([id, points]) => [id, points.get(bar.time) ?? null])),
        structure: broken ? Math.sign(close - run[index - 1].close) : 0 }
    })
  })
}

const directionalEvents = new Map([
  ['Bullish fair value gap candidate', ['fair_value_gap', 1]], ['Bearish fair value gap candidate', ['fair_value_gap', -1]],
  ['Bullish order block candidate', ['order_block', 1]], ['Bearish order block candidate', ['order_block', -1]],
  ['High liquidity sweep candidate', ['liquidity_sweep', -1]], ['Low liquidity sweep candidate', ['liquidity_sweep', 1]],
  ['Supply zone candidate', ['supply_demand', -1]], ['Demand zone candidate', ['supply_demand', 1]],
])

function structureFeatures(bars) {
  const byTime = new Map(bars.map((bar) => [bar.time, bar]))
  for (const event of priceActionStudy(bars, bars[0].time, bars.at(-1).time)) {
    const feature = directionalEvents.get(event.name)
    if (!feature) continue
    const [key, direction] = feature
    const bar = byTime.get(event.chartTime)
    bar.alphaStructure ??= {}
    bar.alphaStructure[key] = (bar.alphaStructure[key] ?? 0) + direction
  }
}

export function researchFeatures({ daily = [], native = {}, reference = [], cutoff, exchange, interval, comparisons = [], indicators = [],
  retrospective, extended = true, contextDate, contextTime, contextStartDate, contextStartTime, study = false, coverageOnly = false,
  gapAware = false, stressOffset = null }) {
  if (gapAware && (exchange !== 'NSE' || interval !== '1d')) throw new Error('The gap policy applies to NSE daily candles.')
  const toBar = ({ time, endTime, storedAt, sessionDate, ...row }, primaryInterval) => {
    const bounds = primaryInterval === '1d' ? dailySessionBounds(time, exchange) : { openTime: time }
    const end = endTime ?? bounds.endTime
    return { ...row, time, endTime: end, storedAt, sessionDate: sessionDate ?? date(time),
      openTime: bounds.openTime, completed: true,
      availableAt: retrospective ? end : Math.max(storedAt, end) }
  }
  const settings = { holidays: process.env.MARKET_HOLIDAYS, tradingDays: process.env.MARKET_TRADING_DAYS }
  const allDaily = daily.map((row) => toBar(row, '1d'))
  const knownAt = new Map(reference.map(([time, storedAt]) => {
    const { endTime } = dailySessionBounds(time, exchange)
    return [time, retrospective ? endTime : Math.max(endTime, storedAt)]
  }))
  const dates = calendarDates(reviewedDailySessions(exchange, cutoff), settings, cutoff)
  for (const time of dates) {
    if (!knownAt.has(time)) knownAt.set(time, dailySessionBounds(time, exchange).endTime)
  }
  const sessions = calendarDates([...knownAt.keys(), ...allDaily.map(({ time }) => time)], settings, cutoff)
  const permitted = new Set(sessions)
  // The stress view withholds a real input row on a fixed schedule. Its exchange session stays in the calendar.
  const withheld = new Set(stressOffset === null ? [] : sessions.filter((_, index) => index % 97 === stressOffset))
  const holidays = new Set((settings.holidays ?? '').split(',').map((value) => value.trim()))
  const inputs = { bars: allDaily.filter((row) => permitted.has(row.time) && !withheld.has(row.time)), sessions, cutoff, knownAt,
    native: Object.fromEntries(Object.entries(native).map(([id, rows]) => [id, rows.map((row) => toBar(row, id))
      .filter(({ availableAt, sessionDate }) => availableAt <= cutoff && !holidays.has(sessionDate))])) }
  if (coverageOnly) return providerCapabilities.yahoo.intervals.flatMap(({ id }) => {
    const series = candleSeries(inputs, id)
    if (!series.length) return []
    const runs = contiguousRuns(series, inputs, id)
    return [{ interval: id, candles: series.length, longestRun: Math.max(...runs.map((run) => run.length)),
      first: series[0].sessionDate, last: series.at(-1).sessionDate }]
  })
  const primary = candleSeries(inputs, interval)
  const runs = contiguousRuns(primary, inputs, interval, gapAware ? 1 : 0)
  const sessionIndex = gapAware ? new Map(sessions.map((time, index) => [time, index])) : null
  for (const [segment, bars] of runs.entries()) {
    let availableAt = -Infinity
    let storedAt = -Infinity
    for (const [index, bar] of bars.entries()) {
      bar.segment = segment
      if (gapAware) {
        bar.sessionOrdinal = sessionIndex.get(bar.time)
        const previous = index ? bars[index - 1].sessionOrdinal : bar.sessionOrdinal - 1
        bar.elapsedMarketSessions = bar.sessionOrdinal - previous
        bar.missingSessions = sessions.slice(previous + 1, bar.sessionOrdinal).map(date)
      }
      availableAt = Math.max(availableAt, bar.availableAt)
      storedAt = Math.max(storedAt, bar.storedAt)
      bar.featureAvailableAt = availableAt
      bar.featureStoredAt = storedAt
    }
    indicatorInputs(bars, interval, extended)
    if (extended) structureFeatures(bars)
  }
  const modelIntervals = defaultComparisons[interval] ?? []
  const aligned = [...new Set([...modelIntervals, ...comparisons])]
  for (const id of aligned) {
    const higher = higherInputs(candleSeries(inputs, id), inputs, id, study)
    const age = intradayMinutes[id] ? intradayMinutes[id] * 60 * 2 : expiryDays[id] * DAY
    const decision = primary.map((bar) => ({ ...bar, availableAt: bar.featureAvailableAt, bar }))
    for (const { base, higher: row } of alignTimeframes(decision, higher, (bar) => bar.endTime - age)) {
      const bar = base.bar
      bar.comparisons ??= {}
      bar.comparisons[id] = row?.trend != null && row.endTime <= bar.endTime && row.source === bar.source &&
        row.priceAdjustment === bar.priceAdjustment
        ? { trend: row.trend, structure: row.structure, endTime: row.endTime, availableAt: row.availableAt, storedAt: row.storedAt,
          ...(study ? { chartTime: row.time, indicators: row.indicators } : {}) }
        : null
    }
  }
  const last = primary.findLast((bar) => (contextTime == null || bar.time <= contextTime) &&
    (!contextDate || bar.sessionDate <= contextDate))
  const prefix = last ? runs[last.segment].filter((bar) => bar.time <= last.time) : []
  const requested = indicatorSelection(indicators, Boolean(intradayMinutes[interval]))
  const context = last && requested.length ? calculateIndicators(prefix, requested).map(({ id, label, series: results }) => ({
    id, label, series: results.map(({ name, data }) => ({ name, value: data.at(-1)?.time === last.time ? data.at(-1).value : null })),
  })) : []
  const first = study && last ? primary.find((bar) => (contextStartTime == null || bar.time >= contextStartTime) &&
    (!contextStartDate || bar.sessionDate >= contextStartDate)) : null
  const studies = first && first.time <= last.time ? {
    technical: technicalStudy(prefix, Boolean(intradayMinutes[interval]), requested),
    structure: runs.filter((run) => run[0].time <= last.time && run.at(-1).time >= first.time)
      .flatMap((run) => priceActionStudy(run, first.time, last.time)),
  } : null
  return { bars: primary, context, contextTime: last?.time ?? null, modelIntervals, ...(study ? { study: studies } : {}),
    ...(stressOffset === null ? {} : { withheldSessions: allDaily.filter(({ time }) => withheld.has(time)).map(({ sessionDate }) => sessionDate) }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = ''
  for await (const chunk of stdin) input += chunk
  stdout.write(JSON.stringify(JSON.parse(input).map(researchFeatures)))
}
