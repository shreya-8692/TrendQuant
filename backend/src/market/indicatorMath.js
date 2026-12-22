export const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length
export const divide = (num, den) => den ? num / den : null
export const rolling = (values, size, calculate) => values.map((_, i) => {
  if (i < size - 1) return null
  const window = values.slice(i - size + 1, i + 1)
  return window.every(Number.isFinite) ? calculate(window) : null
})

export function smooth(values, size, alpha) {
  let count = 0
  let sum = 0
  let previous = null
  return values.map((value) => {
    if (!Number.isFinite(value)) {
      count = 0
      sum = 0
      previous = null
      return null
    }
    if (previous != null) return previous += alpha * (value - previous)
    sum += value
    if (++count === size) previous = sum / size
    return previous
  })
}

export const ema = (values, size) => smooth(values, size, 2 / (size + 1))
export const wilder = (values, size) => smooth(values, size, 1 / size)
export const sma = (values, size) => rolling(values, size, average)
export const wma = (values, size) => rolling(values, size, (window) =>
  window.reduce((sum, value, index) => sum + value * (index + 1), 0) / (size * (size + 1) / 2))
export const stdev = (values, size) => rolling(values, size, (window) => {
  const center = average(window)
  return Math.sqrt(average(window.map((value) => (value - center) ** 2)))
})
export const changes = (values, size = 1) => values.map((value, index) => index < size ? null : value - values[index - size])
export const mapPair = (a, b, calculate) => a.map((value, index) =>
  value == null || b[index] == null ? null : calculate(value, b[index]))
export const trueRange = (bars) => bars.map(({ high, low }, index) => {
  const prior = bars[index - 1]?.close
  return prior == null ? high - low : Math.max(high - low, Math.abs(high - prior), Math.abs(low - prior))
})
export const typical = ({ high, low, close }) => (high + low + close) / 3
export const atr = (bars, size) => wilder(trueRange(bars), size)

export function rsi(close, size) {
  const d = changes(close)
  const up = wilder(d.map((v) => v == null ? null : Math.max(v, 0)), size)
  const down = wilder(d.map((v) => v == null ? null : Math.max(-v, 0)), size)
  return mapPair(up, down, (gain, loss) => gain + loss ? 100 * gain / (gain + loss) : 50)
}

export function channels(bars, size) {
  return [
    rolling(bars.map((b) => b.high), size, (window) => Math.max(...window)),
    rolling(bars.map((b) => b.low), size, (window) => Math.min(...window)),
  ]
}

export function directional(bars, size) {
  const up = changes(bars.map((b) => b.high))
  const down = changes(bars.map((b) => -b.low))
  const range = wilder(trueRange(bars).map((value, i) => i ? value : null), size)
  const plus = mapPair(wilder(up.map((v, i) => v == null ? null : v > Math.max(0, down[i]) ? v : 0), size), range,
    (v, tr) => divide(v * 100, tr) ?? 0)
  const minus = mapPair(wilder(down.map((v, i) => v == null ? null : v > Math.max(0, up[i]) ? v : 0), size), range,
    (v, tr) => divide(v * 100, tr) ?? 0)
  const dx = mapPair(plus, minus, (a, b) => divide(100 * Math.abs(a - b), a + b) ?? 0)
  return { plus, minus, adx: wilder(dx, size) }
}

export function supertrend(bars, size, multiplier) {
  let upper, lower, bullish
  return atr(bars, size).map((range, index) => {
    if (range == null) return null
    const { high, low, close } = bars[index]
    const center = (high + low) / 2
    const candidateUpper = center + multiplier * range
    const candidateLower = center - multiplier * range
    const prior = bars[index - 1]?.close
    upper = upper == null || candidateUpper < upper || prior > upper ? candidateUpper : upper
    lower = lower == null || candidateLower > lower || prior < lower ? candidateLower : lower
    bullish = bullish ? close >= lower : close > upper
    return bullish ? lower : upper
  })
}

export function parabolicSar(bars, step, maximum) {
  if (bars.length < 2) return bars.map(() => null)
  let bullish = bars[1].close >= bars[0].close
  let sar = bullish ? bars[0].low : bars[0].high
  let extreme = bullish ? bars[0].high : bars[0].low
  let acceleration = step
  return bars.map(({ high, low }, i) => {
    if (!i) return null
    const previous = bars[i - 1]
    const earlier = bars[i - 2] ?? previous
    sar += acceleration * (extreme - sar)
    sar = bullish ? Math.min(sar, previous.low, earlier.low) : Math.max(sar, previous.high, earlier.high)
    if (bullish ? low < sar : high > sar) {
      sar = bullish ? Math.max(extreme, high, previous.high) : Math.min(extreme, low, previous.low)
      bullish = !bullish
      extreme = bullish ? high : low
      acceleration = step
    } else if (bullish ? high > extreme : low < extreme) {
      extreme = bullish ? high : low
      acceleration = Math.min(maximum, acceleration + step)
    }
    return sar
  })
}
