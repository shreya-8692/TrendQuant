import { calculateIndicators, indicatorCatalog, indicatorSelection } from './indicators.js'
import { breakoutRetest, marketStructure } from './structure.js'

const movingAverages = new Set(['sma', 'ema', 'wma', 'hma', 'dema', 'tema', 'supertrend', 'sar', 'vwma', 'vwap'])
const oscillatorLimits = { rsi: [30, 70], stochastic: [20, 80], stochrsi: [20, 80], cci: [-100, 100],
  williams: [-80, -20], mfi: [20, 80] }

function interpretation(id, values, close, previous) {
  const [a, b, c] = values
  const compare = (first, second, upper, lower, equal) => first > second ? upper : first < second ? lower : equal
  if (movingAverages.has(id)) return compare(close, a, 'Close above reference', 'Close below reference', 'Close at reference')
  if (oscillatorLimits[id]) {
    const [low, high] = oscillatorLimits[id]
    return a >= high ? 'Upper extreme' : a <= low ? 'Lower extreme' : 'Between extreme thresholds'
  }
  if (id === 'macd' || id === 'dmi' || id === 'aroon') return compare(a, b, 'Bullish component leads', 'Bearish component leads', 'Components equal')
  if (id === 'adx') return a >= 25 ? 'Established trend strength (≥25)' : 'Low trend strength (<25)'
  if (id === 'bollinger' || id === 'keltner' || id === 'donchian' || id === 'cpr') {
    return close > a ? 'Close above upper band' : close < c ? 'Close below lower band' : 'Close within bands'
  }
  if (id === 'ichimoku') {
    const d = values[3]
    return close > Math.max(c, d) ? 'Above the unshifted cloud' : close < Math.min(c, d) ? 'Below the unshifted cloud' : 'Within the unshifted cloud'
  }
  if (id === 'atr') return `${(100 * a / close).toFixed(2)}% of completed close`
  if (id === 'relative-volume') return compare(a, 1, 'Above 20-candle average', 'Below 20-candle average', 'At 20-candle average')
  if (['volume-ma', 'obv', 'ad-line', 'stdev'].includes(id) && Number.isFinite(previous)) {
    return compare(a, previous, 'Rising from prior candle', 'Falling from prior candle', 'Unchanged from prior candle')
  }
  if (['cmf', 'roc', 'momentum'].includes(id)) return compare(a, 0, 'Above zero', 'Below zero', 'At zero')
  if (id === 'pivots') return compare(close, a, 'Close above pivot', 'Close below pivot', 'Close at pivot')
  if (id === 'swing-levels') return close > b ? 'Above confirmed swing resistance' : close < a ? 'Below confirmed swing support' : 'Close within confirmed levels'
  if (id.startsWith('fib-')) return 'Levels from confirmed swing pivots'
  return 'Confirmed on this candle'
}

export function technicalStudy(bars, intraday, selected) {
  const last = bars.at(-1)
  if (!last) return []
  const registry = indicatorCatalog(intraday ? 'intraday' : 'daily')
  const custom = new Map(selected.map((item) => [item.id, item]))
  const applicable = registry.filter((item) => item.available).map(({ id }) => custom.get(id) ?? { id })
  const results = new Map()
  for (let i = 0; i < applicable.length; i += 8) {
    const group = indicatorSelection(applicable.slice(i, i + 8), intraday)
    for (const result of calculateIndicators(bars, group)) results.set(result.id, result)
  }
  return registry.map(({ id, label, category, display, reason }) => {
    const result = results.get(id)
    const series = result?.series.map(({ name, data }) => ({ name, value: data.at(-1)?.time === last.time ? data.at(-1).value : null })) ?? []
    const values = series.map(({ value }) => value)
    const ready = values.length && values.every(Number.isFinite)
    return { id, label, category, parameters: result?.parameters, series, time: last.time,
      status: ready ? 'observed' : reason ? 'unsupported' : display === 'markers' ? 'no_event' : 'warming_up',
      interpretation: ready ? interpretation(id, values, last.close, result.series[0].data.at(-2)?.value) :
        reason ?? (display === 'markers' ? 'No event confirmed on this candle.' : 'Requires more consecutive observations or confirmed pivots.') }
  })
}

const swingNames = { swingHigh: 'Swing high', swingLow: 'Swing low', higherHigh: 'Higher high',
  higherLow: 'Higher low', lowerHigh: 'Lower high', lowerLow: 'Lower low' }

export function priceActionStudy(bars, firstTime, lastTime) {
  const strengths = 2
  const structure = marketStructure(bars, strengths)
  const { breakout, retest } = breakoutRetest(bars, 20, 5, .25)
  const events = []
  const active = new Map()
  const point = (index, price) => ({ time: bars[index].time, price })
  const iso = (seconds) => new Date(seconds * 1000).toISOString()
  let lastBreak, rangeActive = false, pivotIndex = 0, supportIndex, resistanceIndex

  function event(name, category, start, index, level, evidence, options = {}) {
    if (bars[index].time < firstTime || bars[index].time > lastTime) return undefined
    const row = { name, category, level, evidence, startTime: iso(bars[start].time), endTime: iso(bars[index].endTime),
      confirmationTime: iso(bars[index].endTime), chartTime: bars[index].time, ...options }
    events.push(row)
    return row
  }

  function zone(name, key, start, index, low, high, evidence, direction, expiry = 20) {
    const bounds = { from: bars[start].time, to: bars[index].time, low, high }
    const row = event(name, key, start, index, (low + high) / 2, evidence, { zone: bounds })
    if (row) active.set(row, { expiry: index + expiry, direction })
  }

  bars.forEach((bar, i) => {
    if (bar.time > lastTime) return
    for (const [row, { expiry, direction }] of active) {
      const { zone: bounds } = row
      const invalidated = direction > 0 ? bar.close < bounds.low : direction < 0 ? bar.close > bounds.high :
        bar.close < bounds.low || bar.close > bounds.high
      if (i > expiry) active.delete(row)
      else {
        bounds.to = bar.time
        if (invalidated) active.delete(row)
      }
    }
    for (const [id, name] of Object.entries(swingNames)) {
      const level = structure[id][i]
      if (level == null || id === 'swingHigh' && (structure.higherHigh[i] ?? structure.lowerHigh[i]) != null ||
        id === 'swingLow' && (structure.higherLow[i] ?? structure.lowerLow[i]) != null) continue
      event(name, 'structure', i - strengths, i, level, 'Strict two-bar swing, confirmed after two completed candles.',
        { paths: [[point(i - strengths, level), point(i, level)]] })
    }
    while (structure.pivots[pivotIndex]?.confirmed === i) {
      const pivot = structure.pivots[pivotIndex++]
      if (pivot.side === 'high') resistanceIndex = i - strengths
      else supportIndex = i - strengths
    }
    const support = structure.support[i], resistance = structure.resistance[i]
    const cross = structure.bos[i] != null || structure.choch[i] != null
    if (cross) {
      const up = resistance != null && bar.close > resistance && bars[i - 1].close <= resistance
      const [start, level] = up ? [resistanceIndex, resistance] : [supportIndex, support]
      event(`${structure.choch[i] == null ? 'Break of structure' : 'Change of character'} ${up ? '↑' : '↓'}`, 'structure', start, i, level,
        'Close crossed a confirmed swing level. A change of character reverses the previous break direction.',
        { paths: [[point(start, level), point(i, level)]] })
      const prior = bars.slice(Math.max(start, i - 5), i)
      const offset = prior.findLastIndex((row) => up ? row.close < row.open : row.close > row.open)
      if (offset >= 0) {
        const origin = i - prior.length + offset
        const { low, high } = bars[origin]
        zone(`${up ? 'Bullish' : 'Bearish'} order block candidate`, 'zones', origin, i, low, high,
          'Last opposite-bodied candle within five bars before a confirmed structure break. Zone ends at invalidation or 20 bars.', up ? 1 : -1)
      }
    }
    if (retest[i] != null && lastBreak) {
      const level = retest[i]
      event('Retest', 'structure', lastBreak.index, i, level, 'Price revisited the breakout level, then closed on the breakout side within five candles.',
        { paths: [[point(lastBreak.index, level), point(i, level)]] })
      lastBreak = undefined
    }
    if (breakout[i] != null) {
      const prior = bars.slice(i - 20, i)
      const upper = Math.max(...prior.map((row) => row.high))
      const lower = Math.min(...prior.map((row) => row.low))
      const up = bar.close > upper
      const level = up ? upper : lower
      if (!lastBreak || i - lastBreak.index > 5 || lastBreak.direction * (bar.close - lastBreak.level) < -.0025 * lastBreak.level) {
        lastBreak = { index: i, level, direction: up ? 1 : -1 }
      }
      event(up ? 'Breakout' : 'Breakdown', 'structure', i - 20, i, level, 'Close outside the preceding 20-candle high–low range.',
        { paths: [[point(i - 20, level), point(i, level)]] })
    }
    if (structure.swingHigh[i] != null) {
      const pivot = bars[i - strengths]
      zone('Supply zone candidate', 'zones', i - strengths, i, Math.max(pivot.open, pivot.close), pivot.high,
        'Upper wick of a confirmed swing high. Zone ends above the wick or after 20 candles.', -1)
    }
    if (structure.swingLow[i] != null) {
      const pivot = bars[i - strengths]
      zone('Demand zone candidate', 'zones', i - strengths, i, pivot.low, Math.min(pivot.open, pivot.close),
        'Lower wick of a confirmed swing low. Zone ends below the wick or after 20 candles.', 1)
    }
    if (i >= 2 && bar.low > bars[i - 2].high) zone('Bullish fair value gap candidate', 'zones', i - 2, i, bars[i - 2].high,
      bar.low, 'Third candle low above the first candle high. Ends after a close through the gap or 20 candles.', 1)
    if (i >= 2 && bar.high < bars[i - 2].low) zone('Bearish fair value gap candidate', 'zones', i - 2, i, bar.high,
      bars[i - 2].low, 'Third candle high below the first candle low. Ends after a close through the gap or 20 candles.', -1)
    const before = bars[i - 1]
    if (resistanceIndex != null && before.high <= resistance && bar.high > resistance && bar.close <= resistance) {
      event('High liquidity sweep candidate', 'structure', resistanceIndex, i, resistance,
        'Wick above the confirmed swing high with close back at or below the level.', { paths: [[point(resistanceIndex, resistance), point(i, resistance)]] })
    }
    if (supportIndex != null && before.low >= support && bar.low < support && bar.close >= support) {
      event('Low liquidity sweep candidate', 'structure', supportIndex, i, support,
        'Wick below the confirmed swing low with close back at or above the level.', { paths: [[point(supportIndex, support), point(i, support)]] })
    }
    if (i >= 19) {
      const recent = bars.slice(i - 7, i + 1)
      const low = Math.min(...recent.map((row) => row.low)), high = Math.max(...recent.map((row) => row.high))
      const meanRange = bars.slice(i - 19, i + 1).reduce((sum, row) => sum + row.high - row.low, 0) / 20
      const compressed = high - low <= 2.5 * meanRange
      if (compressed && !rangeActive) zone('Consolidation zone', 'zones', i - 7, i, low, high,
        'Eight-candle high–low range at most 2.5 times the 20-candle mean range. Ends on a closing break or after 20 candles.', 0)
      rangeActive = compressed
    }
  })
  return events
}
