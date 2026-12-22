import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analysisOptions } from '../src/intelligence/routes.js'
import { capabilities, chartOptions, historyView } from '../src/market/chartHistory.js'
import { researchFeatures } from '../src/market/researchBridge.js'

const day = Date.parse('2025-01-09') / 1000
const session = (time) => new Date(time * 1000).toISOString().slice(0, 10)

function nativeBar(time, open, duration, storedAt = time + duration) {
  return { time, endTime: time + duration, sessionDate: session(time), storedAt,
    completed: true, availableAt: storedAt, open, high: open + 1, low: open - 1, close: open + .5,
    volume: 10, source: 'RESEARCH TEST FIXTURE', priceAdjustment: 'provider_ohlc' }
}

test('analysis validates exact chart viewport, interval and horizon', () => {
  const payload = { symbol: 'TEST.NS', exchange: 'NSE', interval: '5m', startDate: '2025-01-09',
    endDate: '2025-01-10', startTime: day + 13500, endTime: day + 14400, indicatorFeatures: [{ id: 'vwap' }],
    forecastHorizon: 10 }
  assert.equal(analysisOptions(payload).startTime, payload.startTime)
  assert.throws(() => analysisOptions({ ...payload, endTime: payload.startTime - 1 }), { status: 400 })
  assert.throws(() => analysisOptions({ ...payload, interval: '1d' }), { status: 400 })
  assert.throws(() => analysisOptions({ ...payload, forecastHorizon: 2 }), { status: 400 })
})

test('authorized native chart uses only complete bars and matching causal indicator formulas', () => {
  const native = { '1m': Array.from({ length: 12 }, (_, index) => nativeBar(day + 13500 + 60 * index, 100 + index, 60)) }
  const cutoff = day + 36000
  const query = chartOptions({ interval: '3m', to: session(day), indicators: '[{"id":"vwap"}]' }, undefined, true)
  const inputs = { bars: [], sessions: [day], native, cutoff }
  const chart = historyView(inputs, { symbol: 'TEST.NS' }, query)
  assert.equal(chart.items.length, 4)
  assert.equal(chart.items[0].inputCount, 3)
  assert.equal(chart.items[0].open, 100)
  assert.equal(chart.items[0].close, 102.5)
  assert.equal(capabilities({ ...inputs, native: {} }).intervals.find(({ id }) => id === '3m').enabled, false)
  const research = researchFeatures({ native, cutoff, interval: '3m', indicators: [{ id: 'vwap' }], contextTime: chart.items[1].time })
  assert.equal(research.context[0].series[0].value, chart.indicators[0].series[0].data[1].value)
  assert.equal(research.contextTime, chart.items[1].time)
  assert.deepEqual(research.bars.map(({ time }) => time), chart.items.map(({ time }) => time))
})

test('comparison uses the availability of both observations and excludes a later closing candle', () => {
  const open = day + 13500
  const primary = Array.from({ length: 16 }, (_, index) => nativeBar(open + 60 * index, 100 + index, 60))
  const previous = nativeBar(open, 90, 300, open + 840)
  const latest = nativeBar(open + 300, 100, 300)
  const result = researchFeatures({ native: { '1m': primary, '5m': [previous, latest] },
    cutoff: day + 36000, interval: '1m', comparisons: ['5m'], retrospective: false })
  assert.equal(result.bars[9].comparisons['5m'], null)
  assert.equal(result.bars[13].comparisons['5m'].storedAt, previous.storedAt)
  assert.equal(result.bars[13].comparisons['5m'].trend, 100.5 / 90.5 - 1)
})

test('reviewed Muhurat day stays in the calendar and a missing Yahoo row has its own feature', () => {
  const [friday, sunday, monday] = ['2026-11-06', '2026-11-08', '2026-11-09'].map((value) => Date.parse(value) / 1000)
  const daily = [nativeBar(friday, 100, 36000), nativeBar(monday, 109, 36000)]
  const options = { daily, cutoff: monday + 40000, exchange: 'NSE', interval: '1d', retrospective: false }
  assert.deepEqual(researchFeatures(options).bars.map(({ segment }) => segment), [0, 1])
  const gap = researchFeatures({ ...options, gapAware: true }).bars
  assert.deepEqual(gap.map(({ time }) => time), [friday, monday])
  assert.deepEqual(gap.map(({ elapsedMarketSessions }) => elapsedMarketSessions), [1, 2])
  assert.deepEqual(gap[1].missingSessions, ['2026-11-08'])
  const archived = { ...nativeBar(sunday, 105, 36300), source: 'NSE archive', storedAt: monday + 39000 }
  const mixed = researchFeatures({ ...options, daily: [daily[0], archived, daily[1]] }).bars
  assert.deepEqual(mixed.map(({ segment }) => segment), [0, 1, 2])
  assert.equal(mixed[1].openTime, sunday + 31800)
  assert.equal(mixed[1].endTime, sunday + 36300)
})
