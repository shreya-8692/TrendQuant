import assert from 'node:assert/strict'
import { test } from 'node:test'
import { overlays, visibleBars, visibleSignals } from '../src/components/researchChart.js'

const settings = { horizon: 5, minimum: .65, kind: 'any', category: 'any' }
const bars = [{ time: 10 }, { time: 20 }, { time: 30 }, { time: 40 }]
const signal = (id, type, chartTime, probability) => ({
  id, type, chartTime, forecast: { calibrated: true, horizon: 5, probability },
  patterns: [{ name: 'Doji', category: 'candlestick' }],
})

test('research chart filters comparable signals within the exact viewport', () => {
  const candidates = [signal(1, 'BUY', 10, .85), signal(2, 'SELL', 20, .7),
    signal(3, 'EXIT', 30, .95), signal(4, 'BUY', 40, .8), signal(5, 'BUY', 30, .90)]
  const visible = visibleBars(bars, { from: 10, to: 30 })
  assert.deepEqual(visibleSignals(candidates, visible, settings).map(({ id }) => id), [5, 1, 2, 3])
  assert.deepEqual(visibleSignals(candidates, visible, { ...settings, horizon: 1 }), [])
  assert.deepEqual(visibleSignals(candidates, visible, { ...settings, category: 'formation' }), [])
})

test('only archived candidates produce trade arrows, while retrospective starts stay annotated', () => {
  const buy = signal(1, 'BUY', 10, .85)
  const sell = signal(2, 'SELL', 20, .7)
  const exit = signal(3, 'EXIT', 30, .95)
  const result = { chartTime: 40, historic: true, signal: { type: 'BUY' },
    patterns: [{ name: 'Double Top', category: 'formation', startTime: '1970-01-01T00:00:20Z' }] }
  const output = overlays(result, {}, [buy, sell, exit], bars, settings)
  assert.deepEqual(output.markers.map(({ shape, position }) => [shape, position]), [
    ['arrowUp', 'belowBar'], ['arrowDown', 'aboveBar'], ['arrowDown', 'aboveBar'], ['circle', 'aboveBar'], ['square', 'aboveBar'],
  ])
  assert.equal(output.entries.get('signal-1').signal, buy)
  assert.equal(output.markers.find(({ id }) => id === 'latest-analysis').text, 'Retrospective · Double Top')
})

test('Alpha V2 renders qualifying trade labels without a chart-wide pattern dot series', () => {
  const archived = { ...signal(7, 'BUY', 20, .85), levels: { entryLow: 99, entryHigh: 101, stop: 97, target: 106 } }
  const result = {
    scan: { patterns: bars.map(({ time }) => ({ chartTime: time, name: 'Doji', category: 'candlestick' })) },
    historicalSignals: { markers: [] }, structure: [],
  }
  const options = { ...settings, visibility: { signals: true, hiddenFamilies: [], entry: true, stop: true, target: true } }
  assert.deepEqual(overlays(result, {}, [], bars, options).markers, [])
  const research = overlays(result, {}, [archived], bars, options)
  assert.deepEqual(research.markers.map(({ shape }) => shape), ['arrowUp'])
  assert.equal(research.levels.length, 4)
  assert.deepEqual(research.geometry.map(({ category }) => category), ['reward', 'risk'])
})
