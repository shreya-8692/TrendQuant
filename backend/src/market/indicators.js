import { invalid } from '../http.js'
import {
  atr, average, changes, channels, directional, divide, ema, mapPair, parabolicSar, rolling, rsi, sma,
  stdev, supertrend, typical, wma,
} from './indicatorMath.js'
import { breakoutRetest, fibonacci, marketStructure } from './structure.js'

const trend = 'Trend'
const momentum = 'Momentum'
const volatility = 'Volatility'
const volume = 'Volume'
const levels = 'Support and resistance'
const structure = 'Market structure'
const period = (value) => ({ period: { default: value, min: 2, max: 250, step: 1 } })
const parameter = (value, min, max, step = 1) => ({ default: value, min, max, step })
const single = (values, label = 'Value') => [[label, values]]
const midpoint = (bars, size) => mapPair(...channels(bars, size), (upper, lower) => (upper + lower) / 2)
const bands = (center, width) => [['Upper', mapPair(center, width, (a, b) => a + b)], ['Middle', center],
  ['Lower', mapPair(center, width, (a, b) => a - b)]]
const cumulative = (values) => {
  let current = 0
  return values.map((value) => current += value)
}
const movingRatio = (a, b, size) => mapPair(sma(a, size), sma(b, size), divide)

const catalog = new Map()
function add(id, label, category, display, parameters, calculate, intradayOnly = false) {
  catalog.set(id, { id, label, category, display, parameters, calculate, intradayOnly })
}
for (const [id, name, formula] of [['sma', 'SMA', sma], ['ema', 'EMA', ema], ['wma', 'WMA', wma]]) {
  add(id, name, trend, 'overlay', period(20), ({ close }, p) => single(formula(close, p.period)))
}
add('hma', 'HMA', trend, 'overlay', period(20), ({ close }, p) =>
  single(wma(mapPair(wma(close, Math.floor(p.period / 2)), wma(close, p.period), (a, b) => 2 * a - b), Math.round(Math.sqrt(p.period)))))
add('dema', 'DEMA', trend, 'overlay', period(20), ({ close }, p) => {
  const first = ema(close, p.period)
  return single(mapPair(first, ema(first, p.period), (a, b) => 2 * a - b))
})
add('tema', 'TEMA', trend, 'overlay', period(20), ({ close }, p) => {
  const a = ema(close, p.period)
  const b = ema(a, p.period)
  return single(mapPair(mapPair(a, b, (x, y) => 3 * (x - y)), ema(b, p.period), (x, y) => x + y))
})
add('supertrend', 'Supertrend', trend, 'overlay', { ...period(10), multiplier: parameter(3, 0.1, 20, 0.1) },
  ({ bars }, p) => single(supertrend(bars, p.period, p.multiplier)))
add('adx', 'ADX', trend, 'pane', period(14), ({ bars }, p) => single(directional(bars, p.period).adx))
add('dmi', 'DMI', trend, 'pane', period(14), ({ bars }, p) => {
  const { plus, minus } = directional(bars, p.period)
  return [['+DI', plus], ['−DI', minus]]
})
add('sar', 'Parabolic SAR', trend, 'overlay', { step: parameter(0.02, 0.01, 0.5, 0.01), maximum: parameter(0.2, 0.01, 1, 0.01) },
  ({ bars }, p) => single(parabolicSar(bars, p.step, p.maximum)))
add('aroon', 'Aroon', trend, 'pane', period(25), ({ bars }, p) => {
  const age = (values, extreme) => rolling(values, p.period + 1, (window) =>
    100 * window.lastIndexOf(extreme(...window)) / p.period)
  return [['Up', age(bars.map((bar) => bar.high), Math.max)], ['Down', age(bars.map((bar) => bar.low), Math.min)]]
})
add('ichimoku', 'Ichimoku Cloud', trend, 'overlay', {
  conversion: parameter(9, 2, 250), base: parameter(26, 2, 250), span: parameter(52, 2, 250),
}, ({ bars }, p) => {
  const conversion = midpoint(bars, p.conversion)
  const base = midpoint(bars, p.base)
  return [['Conversion', conversion], ['Base', base],
    ['Span A (unshifted)', mapPair(conversion, base, (a, b) => (a + b) / 2)], ['Span B (unshifted)', midpoint(bars, p.span)]]
})
add('rsi', 'RSI', momentum, 'pane', period(14), ({ close }, p) => single(rsi(close, p.period)))
add('macd', 'MACD', momentum, 'pane', { fast: parameter(12, 2, 250), slow: parameter(26, 2, 250), signal: parameter(9, 2, 250) },
  ({ close }, p) => {
    const macd = mapPair(ema(close, p.fast), ema(close, p.slow), (a, b) => a - b)
    const signal = ema(macd, p.signal)
    return [['MACD', macd], ['Signal', signal], ['Histogram', mapPair(macd, signal, (a, b) => a - b)]]
  })
add('stochastic', 'Stochastic Oscillator', momentum, 'pane', { ...period(14), signal: parameter(3, 2, 250) }, ({ bars, close }, p) => {
  const [high, low] = channels(bars, p.period)
  const k = close.map((value, i) => high[i] == null ? null : divide(100 * (value - low[i]), high[i] - low[i]))
  return [['%K', k], ['%D', sma(k, p.signal)]]
})
add('stochrsi', 'Stochastic RSI', momentum, 'pane', { ...period(14), window: parameter(14, 2, 250), signal: parameter(3, 2, 250) },
  ({ close }, p) => {
    const k = rolling(rsi(close, p.period), p.window, (window) => {
      const low = Math.min(...window)
      return divide(100 * (window.at(-1) - low), Math.max(...window) - low)
    })
    return [['%K', k], ['%D', sma(k, p.signal)]]
  })
add('roc', 'ROC', momentum, 'pane', period(12), ({ close }, p) =>
  single(changes(close, p.period).map((value, i) => value == null ? null : divide(value * 100, close[i - p.period]))))
add('cci', 'CCI', momentum, 'pane', period(20), ({ bars }, p) => single(rolling(bars.map(typical), p.period, (window) => {
  const center = average(window)
  return divide(window.at(-1) - center, 0.015 * average(window.map((price) => Math.abs(price - center))))
})))
add('williams', 'Williams %R', momentum, 'pane', period(14), ({ bars, close }, p) => {
  const [high, low] = channels(bars, p.period)
  return single(close.map((value, i) => high[i] == null ? null : divide(-100 * (high[i] - value), high[i] - low[i])))
})
add('momentum', 'Momentum', momentum, 'pane', period(10), ({ close }, p) => single(changes(close, p.period)))
add('atr', 'ATR', volatility, 'pane', period(14), ({ bars }, p) => single(atr(bars, p.period)))
add('bollinger', 'Bollinger Bands', volatility, 'overlay', { ...period(20), multiplier: parameter(2, 0.1, 20, 0.1) },
  ({ close }, p) => bands(sma(close, p.period), stdev(close, p.period).map((v) => v == null ? null : v * p.multiplier)))
add('keltner', 'Keltner Channels', volatility, 'overlay', { ...period(20), atr: parameter(10, 2, 250), multiplier: parameter(2, 0.1, 20, 0.1) },
  ({ bars, close }, p) => bands(ema(close, p.period), atr(bars, p.atr).map((v) => v == null ? null : v * p.multiplier)))
add('donchian', 'Donchian Channels', volatility, 'overlay', period(20), ({ bars }, p) => {
  const [high, low] = channels(bars, p.period)
  return [['Upper', high], ['Middle', mapPair(high, low, (a, b) => (a + b) / 2)], ['Lower', low]]
})
add('stdev', 'Rolling Standard Deviation', volatility, 'pane', period(20), ({ close }, p) => single(stdev(close, p.period)))
add('volume-ma', 'Volume Moving Average', volume, 'pane', period(20), ({ volumes }, p) => single(sma(volumes, p.period)))
add('relative-volume', 'Relative Volume', volume, 'pane', period(20), ({ volumes }, p) =>
  single(mapPair(volumes, [null, ...sma(volumes, p.period).slice(0, -1)], divide)))
add('vwap', 'Session VWAP', volume, 'overlay', {}, ({ bars }) => {
  let total = 0
  let volume = 0
  let date
  return single(bars.map((bar) => {
    if (!bar.sessionDate || bar.completed !== true) return null
    if (bar.sessionDate !== date) {
      date = bar.sessionDate
      total = 0
      volume = 0
    }
    volume += bar.volume
    total += typical(bar) * bar.volume
    return divide(total, volume)
  }))
}, true)
add('vwma', 'VWMA', volume, 'overlay', period(20), ({ close, volumes }, p) =>
  single(movingRatio(close.map((v, i) => v * volumes[i]), volumes, p.period)))
add('obv', 'OBV', volume, 'pane', {}, ({ close, volumes }) =>
  single(cumulative(changes(close).map((v, i) => Math.sign(v ?? 0) * volumes[i]))))
add('mfi', 'MFI', volume, 'pane', period(14), ({ bars }, p) => {
  const prices = bars.map(typical)
  const flow = changes(prices).map((v, i) => v == null ? null : Math.sign(v) * prices[i] * bars[i].volume)
  const positive = sma(flow.map((v) => v == null ? null : Math.max(0, v)), p.period)
  const negative = sma(flow.map((v) => v == null ? null : Math.max(0, -v)), p.period)
  return single(mapPair(positive, negative, (a, b) => divide(a * 100, a + b)))
})
const moneyFlow = ({ close, high, low, volume }) => (divide(2 * close - high - low, high - low) ?? 0) * volume
add('cmf', 'CMF', volume, 'pane', period(20), ({ bars, volumes }, p) => single(movingRatio(bars.map(moneyFlow), volumes, p.period)))
add('ad-line', 'Accumulation/Distribution', volume, 'pane', {}, ({ bars }) => single(cumulative(bars.map(moneyFlow))))
add('pivots', 'Traditional Pivot Points', levels, 'overlay', {}, ({ bars }) => {
  const pivot = (b) => typical(b)
  const formulas = [
    ['Pivot', pivot], ['R1', (b) => 2 * pivot(b) - b.low], ['S1', (b) => 2 * pivot(b) - b.high],
    ['R2', (b) => pivot(b) + b.high - b.low], ['S2', (b) => pivot(b) - b.high + b.low],
    ['R3', (b) => b.high + 2 * (pivot(b) - b.low)], ['S3', (b) => b.low - 2 * (b.high - pivot(b))],
  ]
  return formulas.map(([name, fn]) => [name, bars.map((_, i) => i ? fn(bars[i - 1]) : null)])
})
add('cpr', 'Central Pivot Range', levels, 'overlay', {}, ({ bars }) => {
  const center = (b) => (b.high + b.low) / 2
  const opposite = (b) => 2 * typical(b) - center(b)
  return [['Top', (b) => Math.max(center(b), opposite(b))], ['Pivot', typical], ['Bottom', (b) => Math.min(center(b), opposite(b))]]
    .map(([name, fn]) => [name, bars.map((_, i) => i ? fn(bars[i - 1]) : null)])
})
const strength = { strength: parameter(2, 1, 20) }
add('fib-retracement', 'Fibonacci Retracement', levels, 'overlay', strength, ({ bars }, p) => fibonacci(bars, p.strength, false))
add('fib-extension', 'Fibonacci Extension', levels, 'overlay', strength, ({ bars }, p) => fibonacci(bars, p.strength, true))
add('swing-levels', 'Swing Support and Resistance', levels, 'overlay', strength, ({ bars }, p) => {
  const { support, resistance } = marketStructure(bars, p.strength)
  return [['Support', support], ['Resistance', resistance]]
})
for (const [id, name] of Object.entries({ swingHigh: 'Swing Highs', swingLow: 'Swing Lows', higherHigh: 'Higher Highs',
  higherLow: 'Higher Lows', lowerHigh: 'Lower Highs', lowerLow: 'Lower Lows', bos: 'Break of Structure', choch: 'Change of Character' })) {
  add(id, name, structure, 'markers', strength, ({ bars }, p) => single(marketStructure(bars, p.strength)[id], name))
}
for (const [id, name] of [['breakout', 'Breakouts'], ['retest', 'Retests']]) {
  add(id, name, structure, 'markers', { ...period(20), retestBars: parameter(5, 1, 60), tolerance: parameter(0.25, 0, 5, 0.05) },
    ({ bars }, p) => single(breakoutRetest(bars, p.period, p.retestBars, p.tolerance)[id], name))
}

export function indicatorCatalog(interval) {
  return [...catalog.values()].map(({ calculate: _calculate, intradayOnly, ...entry }) => ({
    ...entry, available: !intradayOnly || interval === 'intraday',
    reason: intradayOnly && interval !== 'intraday' ? 'Requires validated intraday session observations.' : null,
  }))
}

export function indicatorSelection(items, intraday = false) {
  if (!Array.isArray(items) || items.length > 8) throw invalid('Select up to eight indicators.')
  const seen = new Set()
  return items.map((item) => {
    const entry = catalog.get(item?.id)
    if (!entry || seen.has(entry.id) || entry.intradayOnly && !intraday) throw invalid('Invalid, duplicate, or unsupported indicator.')
    seen.add(entry.id)
    const input = item.parameters ?? {}
    if (typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some((key) => !Object.hasOwn(entry.parameters, key))) throw invalid('Invalid indicator parameters.')
    const parameters = Object.fromEntries(Object.entries(entry.parameters).map(([key, rule]) => {
      const value = input[key] ?? rule.default
      if (!Number.isFinite(value) || value < rule.min || value > rule.max ||
          Math.abs((value - rule.min) / rule.step - Math.round((value - rule.min) / rule.step)) > 1e-7) throw invalid(`Invalid ${key} for ${entry.label}.`)
      return [key, value]
    }))
    if (entry.id === 'macd' && parameters.fast >= parameters.slow || entry.id === 'sar' && parameters.step > parameters.maximum ||
        entry.id === 'ichimoku' && !(parameters.conversion < parameters.base && parameters.base < parameters.span)) {
      throw invalid(`Invalid parameter ordering for ${entry.label}.`)
    }
    return { id: entry.id, parameters }
  })
}

export function calculateIndicators(bars, selection) {
  const inputs = { bars, close: bars.map((bar) => bar.close), volumes: bars.map((bar) => bar.volume) }
  let latest = -Infinity
  const availability = bars.map((bar) => {
    latest = Math.max(latest, bar.availableAt)
    return latest
  })
  return selection.map(({ id, parameters }) => {
    const { display, label, calculate } = catalog.get(id)
    const series = calculate(inputs, parameters).map(([name, values]) => ({
      name, data: values.flatMap((value, i) => Number.isFinite(value) ? [{
        time: bars[i].time, availableAt: availability[i], value,
      }] : []),
    }))
    const result = { id, label, parameters, display, series }
    if (id === 'ichimoku') {
      const index = new Map(bars.map((bar, i) => [bar.time, i]))
      const displace = (data, offset) => data.flatMap((point) => {
        const target = bars[index.get(point.time) + offset]
        return target ? [{ ...point, time: target.time, sourceTime: point.time }] : []
      })
      const closes = bars.map((bar, i) => ({ time: bar.time, availableAt: availability[i], value: bar.close }))
      result.visualSeries = [series[0], series[1],
        { name: 'Span A (visual)', data: displace(series[2].data, parameters.base) },
        { name: 'Span B (visual)', data: displace(series[3].data, parameters.base) },
        { name: 'Lagging close (visual)', data: displace(closes, -parameters.base) },
      ]
    }
    return result
  })
}
