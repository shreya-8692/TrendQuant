import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareBenchmark, completedOutcomes, dailyActivity, riskMetrics, tradingMetrics } from '../src/paper/analytics.js'
import { behavioralFeatures } from '../src/paper/behavioralFeatures.js'
import { performanceSeries, periodReturns } from '../src/paper/performance.js'
import { allocation } from '../src/paper/portfolio.js'

const date = (day) => new Date(Date.UTC(2025, 1, day))
const execution = (side, day, quantity, net, pnl = null) => ({
  side, stock_id: '1', quantity, net_value: String(net), realized_pnl: pnl == null ? null : String(pnl), market_data_timestamp: date(day),
})
test('weighted holding age and one fee-inclusive outcome per partial sale', () => {
  const trades = [
    execution('BUY', 12, 2, 200), execution('BUY', 14, 2, 220), execution('SELL', 16, 1, 140, 35),
    execution('SELL', 17, 1, 125, 20), execution('SELL', 18, 1, 80, -25), execution('SELL', 19, 1, 95, -10),
    execution('BUY', 20, 1, 100), execution('SELL', 21, 1, 100, 0),
  ]
  const outcomes = completedOutcomes(trades)
  assert.deepEqual(outcomes.map(({ holdingDays }) => holdingDays), ['3', '4', '5', '6', '1'])
  assert.deepEqual(outcomes.map(({ removedCost }) => removedCost), ['105', '105', '105', '105', '100'])
  const data = tradingMetrics(trades, outcomes)
  assert.equal(data.winRate, '40')
  assert.equal(data.lossRate, '40')
  assert.equal(data.profitFactor, '1.57142857')
  assert.equal(data.expectancy, '4')
  assert.equal(data.rewardToRisk, '1.57142857')
  assert.equal(data.averageHoldingDays, '3.8')
  assert.equal(data.maximumLosingStreak, 2)
  assert.equal(data.maximumWinningStreak, 2)
  assert.equal(data.consecutiveLosses, 0)
  const activity = dailyActivity(trades, outcomes)
  assert.deepEqual(activity.find(({ date }) => date === '2025-02-18'), {
    date: '2025-02-18', trades: 1, wins: 0, losses: 1, realizedProfitLoss: '-25', activity: 'losing',
  })
  assert.equal(tradingMetrics([], []).winRate, null)
  assert.equal(tradingMetrics([], []).profitFactor, null)
})

test('flow adjustment, grouping and drawdown preserve money-neutral contributions', () => {
  const dates = [17, 18, 19, 20, 21, 24].map(date)
  const inputs = [[1000, 1000], [1300, 1300], [1430, 1300], [1152, 1100], [1000, 1000]]
    .map(([equity, net_contributions], i) => ({ equity, net_contributions, market_time: dates[i === 4 ? 5 : i] }))
  const result = performanceSeries(inputs, dates)
  assert.deepEqual(result.map((row) => row.dailyReturn == null ? null : Number(row.dailyReturn)),
    [null, 0, 0.1, -78 / 1430, null])
  assert.equal(Number(result[4].intervalReturn), -52 / 1152)
  assert.equal(result[1].adjustedProfitLoss, '0')
  assert.equal(result[2].performanceIndex, '110')
  assert.equal(result[3].drawdownPercent, '-5.45454545')
  assert.deepEqual(periodReturns(result.slice(1, 4), 'week'), [{ date: '2025-02-17', returnPercent: '4', observations: 3 }])
  assert.equal(periodReturns(result, 'month')[0].returnPercent, null)
})

test('risk ratios use observed daily returns, valid variance and downside denominators', () => {
  const rows = ['0.02', '-0.01'].flatMap((_, index, values) => Array(10).fill(values[index]))
    .map((dailyReturn, i) => ({ dailyReturn, drawdownPercent: i < 10 ? '0' : '-10' }))
  const risk = riskMetrics(rows)
  assert.equal(risk.observations, 20)
  assert.equal(risk.maximumDrawdown, '-10')
  assert.ok(Math.abs(Number(risk.sharpe) - 0.005 * Math.sqrt(252) / Math.sqrt(20 * 0.015 ** 2 / 19)) < 1e-7)
  assert.ok(Math.abs(Number(risk.sortino) - 0.005 * Math.sqrt(252) / Math.sqrt(0.01 ** 2 / 2)) < 1e-7)
  assert.equal(riskMetrics(rows.slice(0, 8)).sharpe, null)
  assert.equal(riskMetrics(Array(20).fill({ dailyReturn: '0.02', drawdownPercent: '0' })).sortino, null)
  assert.equal(riskMetrics(Array(20).fill({ dailyReturn: '0.02', drawdownPercent: '0' })).sharpe, null)
})

test('benchmark excludes mismatched endpoints and uses paired sample covariance', () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ dailyReturn: i % 2 ? '0.02' : '0.04',
    previousDate: date(i + 1), market_time: date(i + 2) }))
  let close = 100
  const prices = Array.from({ length: 22 }, (_, i) => {
    if (i) close *= i % 2 ? 1.02 : 1.01
    return { timestamp: date(i + 1), close: String(close), data_source: 'fixture', price_adjustment: 'provider_ohlc' }
  })
  const result = compareBenchmark(rows, prices)
  assert.equal(result.observations, 21)
  assert.equal(result.beta, '2')
  assert.equal(result.correlation, '1')
  assert.ok(Number(result.portfolioReturn) > Number(result.benchmarkReturn))
  assert.equal(compareBenchmark(rows, prices.filter((_, i) => i !== 5)).observations, 19)
  assert.equal(compareBenchmark(rows, prices.slice(0, 9)).beta, null)
})

test('allocation does not report portions when the denominator is unmarked', () => {
  const holdings = [{ sector: 'Industrial', marketValue: '300' }, { sector: 'Industrial', marketValue: '100' },
    { sector: 'Technology', marketValue: '100' }]
  const result = allocation({ holdings, marketValue: '500', valuation: 'available' })
  assert.deepEqual(result.sectors, [
    { sector: 'Industrial', marketValue: '400', allocationPercent: '80' },
    { sector: 'Technology', marketValue: '100', allocationPercent: '20' },
  ])
  assert.equal(allocation({ holdings, marketValue: null }).sectors[0].allocationPercent, null)
})

test('behavioral feature fixture is point-in-time and optional journal data is explicit', () => {
  const at = (day, hour = 0) => new Date(+date(day) + hour * 3_600_000)
  const input = { asOf: at(20), windowStart: at(15), trades: [
    { side: 'BUY', gross: '100', at: at(16) }, { side: 'SELL', gross: '70', realizedPnl: '-30', at: at(16, 1) },
    { side: 'BUY', gross: '200', at: at(17) }, { side: 'BUY', gross: '300', at: at(18) },
    { side: 'BUY', gross: '400', at: at(19) }, { side: 'SELL', gross: '100', realizedPnl: '-5', at: at(21) },
  ], events: [
    { type: 'ORDER_PLACED', orderId: 12, at: at(16) }, { type: 'ORDER_MODIFIED', orderId: 12, at: at(16, 1) },
    { type: 'ORDER_MODIFIED', orderId: 12, at: at(16, 2) }, { type: 'ORDER_CANCELLED', orderId: 12, at: at(16, 3) },
  ], deposits: [{ at: at(16, 3) }, { at: at(19) }], journals: [{ at: at(18), planFollowed: false }] }
  const features = behavioralFeatures(input)
  assert.deepEqual(features.tradesPerDay.map(({ count }) => count), [2, 1, 1, 1])
  assert.equal(features.tradesPerActiveHour, null)
  assert.equal(features.averagePositionSize, '250')
  assert.equal(features.consecutiveLosses, 1)
  assert.equal(features.positionSizeChangeAfterLossPercent, '100')
  assert.equal(features.recentPositionSizeChangePercent, '200')
  assert.equal(features.repeatedModifications, 1)
  assert.equal(features.cancellationFrequency, '1')
  assert.equal(features.depositsFollowingLosses, 1)
  assert.equal(features.planDeviations, 1)
  assert.equal(behavioralFeatures({ ...input, journals: [] }).planDeviations, null)
})
