import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calculateIndicators, indicatorCatalog, indicatorSelection } from '../src/market/indicators.js'
import { breakoutRetest, marketStructure } from '../src/market/structure.js'

const bar = (close, i, high = close + 1, low = close - 1, volume = 10) => ({
  time: i * 86_400, availableAt: (i + 1) * 86_400, open: close, high, low, close, volume,
  sessionDate: '2025-02-17', completed: true,
})
const rising = [10, 11, 12, 13, 14, 15, 16, 17].map((close, i) => bar(close, i))
const parameters = (id, p) => indicatorSelection([{ id, parameters: p }], id === 'vwap')
const latest = (id, p, bars = rising) => calculateIndicators(bars, parameters(id, p))[0].series
  .map(({ data }) => data.at(-1)?.value ?? null)

const half = { period: 2 }
const near = (actual, expected) => {
  assert.equal(actual.length, expected.length)
  expected.forEach((value, i) => value === null ? assert.equal(actual[i], null) : assert.ok(
    Math.abs(actual[i] - value) < 1e-7, `series ${i + 1}: expected ${value}, got ${actual[i]}`))
}

const cases = {
  sma: [half, [16.5]], ema: [half, [16.5]], wma: [half, [50 / 3]], hma: [half, [52 / 3]],
  dema: [half, [17]], tema: [half, [17]], supertrend: [{ ...half, multiplier: 2 }, [13]],
  adx: [half, [100]], dmi: [half, [50, 0]], aroon: [half, [100, 0]],
  ichimoku: [{ conversion: 2, base: 3, span: 4 }, [16.5, 16, 16.25, 15.5]],
  rsi: [half, [100]], macd: [{ fast: 2, slow: 3, signal: 2 }, [0.5, 0.5, 0]],
  stochastic: [{ ...half, signal: 2 }, [200 / 3, 200 / 3]],
  roc: [half, [200 / 15]], cci: [half, [200 / 3]], williams: [half, [-100 / 3]], momentum: [half, [2]],
  atr: [half, [2]], bollinger: [{ ...half, multiplier: 2 }, [17.5, 16.5, 15.5]],
  keltner: [{ ...half, atr: 2, multiplier: 2 }, [20.5, 16.5, 12.5]],
  donchian: [half, [18, 16.5, 15]], stdev: [half, [0.5]],
  'volume-ma': [half, [10]], 'relative-volume': [half, [1]], vwma: [half, [16.5]],
  obv: [{}, [70]], mfi: [half, [100]], cmf: [half, [0]], 'ad-line': [{}, [0]],
  pivots: [{}, [16, 17, 15, 18, 14, 19, 13]], cpr: [{}, [16, 16, 16]],
}
for (const [id, [p, values]] of Object.entries(cases)) {
  test(`${id} agrees with independently calculated fixture values`, () => near(latest(id, p), values))
}

test('Parabolic SAR clamps against prior lows and reverses to prior highs', () => {
  const bars = [10, 11, 13, 8].map((close, i) => bar(close, i))
  assert.deepEqual(calculateIndicators(bars, parameters('sar', { step: 0.02, maximum: 0.2 }))[0].series[0].data.map(({ value }) => value),
    [9, 9, 14])
})

test('Stochastic RSI normalizes within RSI range and waits for the signal warm-up', () => {
  const bars = [10, 11, 12, 11, 10, 11].map((close, i) => bar(close, i))
  const result = calculateIndicators(bars, parameters('stochrsi', { period: 2, window: 2, signal: 2 }))[0].series
  assert.deepEqual(result.map(({ data }) => data.map(({ value }) => value)), [[0, 0, 100], [0, 50]])
})

test('VWAP uses volume weights, skips unavailable points, and resets at the next session', () => {
  const bars = [bar(10, 0, 11, 9, 1), bar(14, 1, 15, 13, 3),
    { ...bar(20, 2), sessionDate: '2025-02-18' }, { ...bar(32, 3), completed: false }]
  const series = calculateIndicators(bars, parameters('vwap', {}))[0].series[0].data
  assert.deepEqual(series.map(({ value }) => value), [10, 13, 20])
  assert.equal(indicatorCatalog().find(({ id }) => id === 'vwap').available, false)
})

test('swing and structural events use confirmation timestamps; historical feature values do not move', () => {
  const bars = [10, 14, 11, 16, 12, 17, 8, 13, 9, 15, 10].map((close, i) => bar(close, i, close + 0.25, close - 0.25))
  const output = marketStructure(bars, 1)
  const events = (key) => output[key].flatMap((value, i) => value == null ? [] : [[i, value]])
  assert.deepEqual(events('swingHigh'), [[2, 14.25], [4, 16.25], [6, 17.25], [8, 13.25], [10, 15.25]])
  assert.deepEqual(events('swingLow'), [[3, 10.75], [5, 11.75], [7, 7.75], [9, 8.75]])
  assert.deepEqual(events('higherHigh'), [[4, 16.25], [6, 17.25], [10, 15.25]])
  assert.deepEqual(events('lowerHigh'), [[8, 13.25]])
  assert.deepEqual(events('higherLow'), [[5, 11.75], [9, 8.75]])
  assert.deepEqual(events('lowerLow'), [[7, 7.75]])
  assert.deepEqual(events('bos'), [[3, 16], [5, 17]])
  assert.deepEqual(events('choch'), [[6, 8], [9, 15]])
  const slice = marketStructure(bars.slice(0, 6), 1)
  for (const [key, values] of Object.entries(slice)) assert.deepEqual(values, key === 'pivots' ? output[key].filter(({ confirmed }) => confirmed < 6) : output[key].slice(0, 6))
  for (const key of ['swingHigh', 'swingLow', 'higherHigh', 'lowerHigh', 'higherLow', 'lowerLow', 'bos', 'choch']) {
    assert.deepEqual(latest(key, { strength: 1 }, bars), [events(key).at(-1)[1]])
  }
  near(latest('swing-levels', { strength: 1 }, bars), [8.75, 15.25])
  const retrace = latest('fib-retracement', { strength: 1 }, bars)
  near(retrace, [0.236, 0.382, 0.5, 0.618, 0.786].map((r) => 15.25 - 6.5 * r))
  near(latest('fib-extension', { strength: 1 }, bars), [0.618, 1, 1.618, 2.618].map((r) => 15.25 - 4.5 * r))
})

test('breakout is a strict prior-channel close and retest is a later level touch', () => {
  const bars = [[10, 11, 9], [11, 12, 10], [14, 15, 13], [13, 14, 12], [11, 13, 10]]
    .map(([close, high, low], i) => bar(close, i, high, low))
  const p = { period: 2, retestBars: 4, tolerance: 0 }
  const { breakout, retest } = breakoutRetest(bars, 2, 4, 0)
  assert.deepEqual(breakout, [null, null, 14, null, 11])
  assert.deepEqual(retest, [null, null, null, 12, null])
  near(latest('breakout', p, bars), [11])
  near(latest('retest', p, bars), [12])
})

test('rejects unknown, duplicate and incompatible requests and preserves delayed input availability', () => {
  assert.throws(() => parameters('macd', { fast: 40, slow: 20 }), { status: 400 })
  assert.throws(() => parameters('sma', { period: '14' }), { status: 400 })
  assert.throws(() => indicatorSelection([{ id: 'vwap' }]), { status: 400 })
  assert.throws(() => indicatorSelection([{ id: 'sma' }, { id: 'sma' }]), { status: 400 })
  const bars = rising.slice(0, 2).map((row, i) => i ? row : { ...row, availableAt: 999_999 })
  const [indicator] = calculateIndicators(bars, parameters('sma', half))
  assert.deepEqual(indicator.series[0].data, [{ time: 86_400, availableAt: 999_999, value: 10.5 }])
})

test('Ichimoku displacement is visual and records the true source and availability', () => {
  const bars = rising.slice(0, 7)
  const [study] = calculateIndicators(bars, parameters('ichimoku', { conversion: 2, base: 3, span: 4 }))
  const firstSpan = study.series[2].data[0]
  assert.equal(firstSpan.time, bars[2].time)
  assert.equal(firstSpan.availableAt, bars[2].availableAt)
  assert.deepEqual(study.visualSeries[2].data[0], { ...firstSpan, time: bars[5].time, sourceTime: bars[2].time })
  assert.deepEqual(study.visualSeries[4].data[0], {
    time: bars[0].time, sourceTime: bars[3].time, availableAt: bars[3].availableAt, value: bars[3].close,
  })
})
