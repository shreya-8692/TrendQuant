export function marketStructure(bars, strength) {
  const output = Object.fromEntries(['swingHigh', 'swingLow', 'higherHigh', 'higherLow', 'lowerHigh', 'lowerLow',
    'bos', 'choch', 'resistance', 'support'].map((name) => [name, bars.map(() => null)]))
  const pivots = []
  let high, low
  let trend = 0
  for (let i = 0; i < bars.length; i++) {
    const center = i - strength
    if (center >= strength) {
      const candidate = bars[center]
      const peers = bars.slice(center - strength, i + 1).filter((_, index) => index !== strength)
      if (peers.every((peer) => candidate.high > peer.high)) {
        output.swingHigh[i] = candidate.high
        if (high && candidate.high !== high.value) output[candidate.high > high.value ? 'higherHigh' : 'lowerHigh'][i] = candidate.high
        high = { value: candidate.high, crossed: false }
        pivots.push({ side: 'high', value: high.value, confirmed: i })
      }
      if (peers.every((peer) => candidate.low < peer.low)) {
        output.swingLow[i] = candidate.low
        if (low && candidate.low !== low.value) output[candidate.low > low.value ? 'higherLow' : 'lowerLow'][i] = candidate.low
        low = { value: candidate.low, crossed: false }
        pivots.push({ side: 'low', value: low.value, confirmed: i })
      }
    }
    output.support[i] = low?.value ?? null
    output.resistance[i] = high?.value ?? null
    const close = bars[i].close
    const previous = bars[i - 1]?.close
    const direction = high && !high.crossed && previous <= high.value && close > high.value ? 1 :
      low && !low.crossed && previous >= low.value && close < low.value ? -1 : 0
    if (direction) {
      const level = direction > 0 ? high : low
      level.crossed = true
      output[trend && trend !== direction ? 'choch' : 'bos'][i] = close
      trend = direction
    }
  }
  return { ...output, pivots }
}

export function breakoutRetest(bars, period, maximumBars, tolerance) {
  const breakout = []
  const retest = []
  let active
  bars.forEach((bar, i) => {
    breakout.push(null)
    retest.push(null)
    if (i < period) return
    const prior = bars.slice(i - period, i)
    const high = Math.max(...prior.map((row) => row.high))
    const low = Math.min(...prior.map((row) => row.low))
    if (active) {
      const { direction, level, start } = active
      const buffer = level * tolerance / 100
      if (i - start > maximumBars || direction * (bar.close - level) < -buffer) active = null
      else if (direction > 0 ? bar.low <= level + buffer && bar.close >= level : bar.high >= level - buffer && bar.close <= level) {
        retest[i] = level
        active = null
      }
    }
    if (bar.close > high || bar.close < low) {
      breakout[i] = bar.close
      if (!active) active = { direction: bar.close > high ? 1 : -1, level: bar.close > high ? high : low, start: i }
    }
  })
  return { breakout, retest }
}

export function fibonacci(bars, strength, extension) {
  const { pivots } = marketStructure(bars, strength)
  const ratios = extension ? [0.618, 1, 1.618, 2.618] : [0.236, 0.382, 0.5, 0.618, 0.786]
  const alternating = []
  let cursor = 0
  const levels = bars.map((_, index) => {
    while (pivots[cursor]?.confirmed === index) {
      const pivot = pivots[cursor++]
      if (alternating.at(-1)?.side === pivot.side) alternating[alternating.length - 1] = pivot
      else alternating.push(pivot)
    }
    if (alternating.length < (extension ? 3 : 2)) return []
    const [a, b, c] = alternating.slice(extension ? -3 : -2).map((pivot) => pivot.value)
    return ratios.map((ratio) => extension ? c + (b - a) * ratio : b - (b - a) * ratio)
  })
  return ratios.map((ratio, index) => [String(ratio), levels.map((row) => row[index] ?? null)])
}
