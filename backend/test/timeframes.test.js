import assert from 'node:assert/strict'
import { test } from 'node:test'
import { alignTimeframes, calendarDates, dailyAggregation, intradayAggregation } from '../src/market/timeframes.js'
import { capabilities, chartOptions, historyView } from '../src/market/chartHistory.js'

const at = (date) => Date.parse(date.length === 10 ? date + 'T00:00:00Z' : date) / 1000
const stamp = (date, value, extra) => ({
  time: at(date), endTime: at(date) + 36_000, availableAt: at(date) + 40_000, completed: true, sessionDate: date,
  open: value, high: value + 2, low: value - 1, close: value + 1, volume: 100, source: 'fixture', priceAdjustment: 'provider_ohlc', ...extra,
})

test('completed weekly aggregation combines observed sessions and omits known holidays or gaps', () => {
  const rows = ['2025-02-17', '2025-02-18', '2025-02-20', '2025-02-21', '2025-02-24'].map((s, i) => stamp(s, i + 10))
  const cutoff = at('2025-02-25')
  const dates = calendarDates([...rows.map((row) => row.time), at('2025-02-19')], { holidays: '2025-02-19' }, cutoff)
  const [week] = dailyAggregation(rows, dates, '1w', cutoff)
  assert.deepEqual([week.open, week.high, week.low, week.close, week.volume, week.sessionDate, week.inputCount],
    [10, 15, 9, 14, 400, '2025-02-21', 4])
  assert.equal(week.availableAt, at('2025-02-24') + 36_000)
  assert.equal(dailyAggregation(rows, dates, '1w', at('2025-02-23')).length, 0)
  assert.equal(dailyAggregation(rows.filter((_, i) => i !== 1), dates, '1w', cutoff).length, 0)
  assert.equal(dailyAggregation(rows.map((row, i) => i === 1 ? { ...row, priceAdjustment: 'corporate_action_adjusted' } : row),
    dates, '1w', cutoff).length, 0)
  assert.equal(dailyAggregation(rows, dates, '2d', cutoff).length, 2)
  assert.equal(dailyAggregation(rows, dates, '3d', cutoff).length, 1)
})

test('targets support independent date ranges, warm-up and no fake intraday', () => {
  const bars = ['2025-02-17', '2025-02-18', '2025-02-19'].map((s, i) => stamp(s, i + 10))
  const inputs = { bars, sessions: bars.map((bar) => bar.time), cutoff: at('2025-02-22') }
  const options = chartOptions({ from: '2025-02-19', to: '2025-02-19', indicators: '[{"id":"sma","parameters":{"period":2}}]' })
  const result = historyView(inputs, { symbol: 'A' }, options)
  assert.equal(result.items.length, 1)
  assert.equal(result.indicators[0].series[0].data[0].value, 12.5)
  assert.equal(capabilities(inputs).intervals.find(({ id }) => id === '1d').enabled, true)
  assert.equal(capabilities(inputs).intervals.find(({ id }) => id === '15m').enabled, false)
  assert.throws(() => chartOptions({ interval: '15m' }), { status: 400 })
  assert.throws(() => chartOptions({ indicators: '[{"id":"unknown"}]' }), { status: 400 })
})

test('intraday requires complete constituent bars and respects shortened closing bucket', () => {
  const date = '2025-02-17'
  const open = at(date + 'T03:45:00Z')
  const close = open + 7 * 60
  const bars = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const time = open + i * 60
    return stamp(date, i + 10, { time, endTime: time + 60, availableAt: time + 60, volume: 2 })
  })
  const result = intradayAggregation(bars, [{ date, open, close }], 1, 5, close)
  assert.deepEqual(result.map((bar) => [bar.inputCount, bar.open, bar.close, bar.volume]), [[5, 10, 15, 10], [2, 15, 17, 4]])
  assert.equal(intradayAggregation(bars, [{ date, open, close }], 1, 5, close - 1).length, 1)
  assert.equal(intradayAggregation(bars.slice(1), [{ date, open, close }], 1, 5, close).length, 1)
})

test('as-of alignment excludes unclosed, unpublished and missing higher intervals', () => {
  const bar = (endTime, availableAt, completed = true) => ({ endTime, availableAt, completed })
  const higher = [bar(10, 15), bar(20, 22, false), bar(30, 41), bar(25, 45)]
  const base = [bar(10, 11), bar(15, 16), bar(30, 35), bar(41, 42), bar(45, 46)]
  const aligned = alignTimeframes(base, higher, (row) => row.endTime >= 30 ? 30 : 0)
  assert.deepEqual(aligned.map((row) => row.higher?.endTime ?? null), [null, 10, null, 30, 30])
})

test('complete two-week, month, quarter, half-year and year windows use calendar boundaries', () => {
  const records = []
  for (let stampTime = at('2024-01-01'); stampTime <= at('2025-01-07'); stampTime += 86_400) {
    const date = new Date(stampTime * 1000)
    if ([0, 6].includes(date.getUTCDay()) || stampTime === at('2024-01-26')) continue
    records.push(stamp(date.toISOString().slice(0, 10), records.length + 10))
  }
  const sessions = records.map((row) => row.time)
  const cutoff = at('2025-01-08')
  const expected = { '2d': 2, '3d': 3, '1w': 5, '2w': 10, '1mo': 22, '3mo': 64, '6mo': 129, '1y': 261 }
  for (const [interval, count] of Object.entries(expected)) {
    const groups = dailyAggregation(records, sessions, interval, cutoff)
    const initial = interval === '2w' && groups[0].time !== at('2024-01-01')
      ? groups.find((row) => row.time === at('2024-02-05')) : groups[0]
    assert.equal(initial.inputCount, count, interval)
    assert.equal(initial.volume, 100 * count, interval)
  }
})

test('aggregation waits for the actual reference date publication timestamp', () => {
  const bars = ['2025-02-17', '2025-02-18', '2025-02-19', '2025-02-20', '2025-02-21']
    .map((d, i) => stamp(d, i + 10))
  const next = at('2025-02-24')
  const late = at('2025-02-28')
  const sessions = [...bars.map((row) => row.time), next]
  const clock = new Map([[next, late]])
  assert.equal(dailyAggregation(bars, sessions, '1w', at('2025-02-25'), false, clock).length, 0)
  assert.equal(dailyAggregation(bars, sessions, '1w', late, false, clock)[0].availableAt, late)
})
