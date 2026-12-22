import { first } from './execution.js'
import { filterDates, performance } from './performance.js'
import { asAmount, day, decimal } from './policy.js'

const sum = (values) => values.reduce((total, value) => total.plus(value), decimal(0))
const mean = (values) => values.length ? sum(values).div(values.length) : null
const divide = (a, b) => a != null && b != null && !decimal(b).isZero() ? a.div(b) : null

export function tradingMetrics(trades, outcomes) {
  const values = outcomes.map((row) => decimal(row.realized_pnl))
  const winning = values.filter((value) => value.gt(0))
  const losing = values.filter((value) => value.lt(0))
  const grossProfit = sum(winning)
  const grossLoss = sum(losing).neg()
  const averageWin = mean(winning)
  const averageLoss = mean(losing)
  let wins = 0
  let losses = 0
  let maximumLosingStreak = 0
  let maximumWinningStreak = 0
  for (const value of values) {
    wins = value.gt(0) ? wins + 1 : 0
    losses = value.lt(0) ? losses + 1 : 0
    maximumLosingStreak = Math.max(maximumLosingStreak, losses)
    maximumWinningStreak = Math.max(maximumWinningStreak, wins)
  }
  return {
    totalExecutedTrades: trades.length, completedOutcomes: values.length,
    profitableTrades: winning.length, losingTrades: losing.length, breakEvenTrades: values.length - winning.length - losing.length,
    winRate: asAmount(divide(decimal(winning.length * 100), values.length)),
    lossRate: asAmount(divide(decimal(losing.length * 100), values.length)),
    grossProfit: asAmount(grossProfit), grossLoss: asAmount(grossLoss), netProfit: asAmount(grossProfit.minus(grossLoss)),
    profitFactor: asAmount(divide(grossProfit, grossLoss)), expectancy: asAmount(mean(values)),
    averageWin: asAmount(averageWin), averageLoss: asAmount(averageLoss),
    largestProfit: asAmount(winning.length ? winning.reduce((a, b) => a.gt(b) ? a : b) : null),
    largestLoss: asAmount(losing.length ? losing.reduce((a, b) => a.lt(b) ? a : b) : null),
    rewardToRisk: asAmount(divide(averageWin, averageLoss?.abs())),
    averageHoldingDays: asAmount(mean(outcomes.map((row) => row.holdingDays).filter((value) => value != null))),
    consecutiveWins: wins, consecutiveLosses: losses, maximumWinningStreak, maximumLosingStreak,
    simulatedFeesIncluded: true,
  }
}

// Shares retain the average acquisition session of the position's weighted-average cost pool.
// A partial sale removes the same proportion of every open acquisition.
export function completedOutcomes(trades) {
  const positions = new Map()
  const outcomes = []
  for (const trade of trades) {
    const session = +trade.market_data_timestamp / 86_400_000
    const state = positions.get(trade.stock_id) ?? { shares: decimal(0), averageDay: decimal(0) }
    const oldShares = state.shares
    if (trade.side === 'BUY') {
      state.shares = oldShares.plus(trade.quantity)
      state.averageDay = state.averageDay.mul(oldShares).plus(decimal(session).mul(trade.quantity)).div(state.shares)
    } else {
      const covered = oldShares.gte(trade.quantity)
      outcomes.push({ ...trade, holdingDays: covered ? asAmount(decimal(session).minus(state.averageDay)) : null,
        removedCost: asAmount(decimal(trade.net_value).minus(trade.realized_pnl)),
        outcome: decimal(trade.realized_pnl).gt(0) ? 'win' : decimal(trade.realized_pnl).lt(0) ? 'loss' : 'break_even' })
      state.shares = covered ? oldShares.minus(trade.quantity) : decimal(0)
    }
    positions.set(trade.stock_id, state)
  }
  return outcomes
}

export async function tradeHistory(db, account, { from, to }) {
  const { rows } = await db.query(`SELECT t.*, s.provider_symbol AS symbol, s.currency
    FROM trades t JOIN stocks s ON s.id=t.stock_id WHERE t.account_id=$1
    AND ($2::timestamptz IS NULL OR t.market_data_timestamp <= $2) ORDER BY t.id`, [account, to])
  const filtered = (row) => !from || row.market_data_timestamp >= from
  return { trades: rows.filter(filtered), outcomes: completedOutcomes(rows).filter(filtered) }
}

export function dailyActivity(trades, outcomes) {
  const days = new Map()
  for (const trade of trades) {
    const date = day(trade.market_data_timestamp)
    const entry = days.get(date) ?? { date, trades: 0, wins: 0, losses: 0, realized: decimal(0) }
    entry.trades++
    days.set(date, entry)
  }
  for (const outcome of outcomes) {
    const entry = days.get(day(outcome.market_data_timestamp))
    entry.wins += Number(outcome.outcome === 'win')
    entry.losses += Number(outcome.outcome === 'loss')
    entry.realized = entry.realized.plus(outcome.realized_pnl)
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map(({ realized, ...entry }) =>
    ({ ...entry, realizedProfitLoss: asAmount(realized),
      activity: realized.gt(0) ? 'profitable' : realized.lt(0) ? 'losing' : 'break_even' }))
}

export async function calendar(db, account, from, to, bounds) {
  const { trades, outcomes } = await tradeHistory(db, account, { from, to })
  const { rows } = await db.query(`SELECT DISTINCT market_time FROM portfolio_snapshots
    WHERE account_id=$1 AND event_id IS NULL AND market_time BETWEEN $2 AND $3`, [account, from, to])
  const { firstDate } = await first(db, `SELECT min(market_time) AS "firstDate" FROM portfolio_snapshots WHERE account_id=$1`, [account])
  const verified = new Set(rows.map((row) => day(row.market_time)))
  const { rows: sessions } = await db.query(`SELECT DISTINCT timestamp FROM stock_prices
    WHERE candle_interval='1d' AND timestamp BETWEEN $1 AND $2`, [from, to])
  const reviewed = new Set([...sessions.map((row) => day(row.timestamp)), ...(process.env.MARKET_TRADING_DAYS ?? '').split(',').map((value) => value.trim())])
  for (const holiday of (process.env.MARKET_HOLIDAYS ?? '').split(',')) reviewed.delete(holiday.trim())
  const activity = new Map(dailyActivity(trades, outcomes).map((row) => [row.date, row]))
  const items = []
  for (let date = +from; date <= +to; date += 86_400_000) {
    const key = day(new Date(date))
    items.push({ date: key, trades: 0, wins: 0, losses: 0, realizedProfitLoss: '0', activity: 'no_activity',
      ...activity.get(key), valuation: verified.has(key) ? 'available' :
        activity.has(key) ? 'missing' : firstDate && date >= +firstDate && date <= +bounds
          ? reviewed.has(key) ? 'missing' : 'no_observed_session' : 'outside_history' })
  }
  return { items }
}

const minimum = 20
const variance = (values, center) => sum(values.map((value) => value.minus(center).pow(2))).div(values.length - 1)

export function riskMetrics(rows) {
  const daily = rows.filter((row) => row.dailyReturn != null).map((row) => decimal(row.dailyReturn))
  const maxLoss = rows.reduce((worst, row) => decimal(row.drawdownPercent).lt(worst) ? decimal(row.drawdownPercent) : worst, decimal(0))
  const enough = daily.length >= minimum
  const average = mean(daily)
  const deviation = enough ? variance(daily, average).sqrt() : null
  const downside = enough ? sum(daily.map((value) => value.lt(0) ? value.pow(2) : 0)).div(daily.length).sqrt() : null
  const annualization = decimal(252).sqrt()
  const gains = daily.reduce((returnIndex, value) => returnIndex.mul(value.plus(1)), decimal(1)).minus(1)
  return {
    observations: daily.length, minimumObservations: minimum,
    maximumDrawdown: rows.length > 1 ? asAmount(maxLoss) : null,
    currentDrawdown: rows.length > 1 ? rows.at(-1).drawdownPercent : null,
    sharpe: asAmount(divide(average?.mul(annualization), deviation)),
    sortino: asAmount(divide(average?.mul(annualization), downside)),
    recoveryFactor: asAmount(divide(daily.length && rows.slice(1).every((row) => row.dailyReturn != null) ? gains.mul(100) : null, maxLoss.abs())),
  }
}

export function compareBenchmark(rows, prices) {
  const byDate = new Map(prices.map((row) => [+row.timestamp, row]))
  const observations = []
  for (const row of rows) {
    if (row.dailyReturn == null) continue
    const current = byDate.get(+row.market_time)
    const prior = byDate.get(+row.previousDate)
    if (!prior || !current || prior.data_source !== current.data_source || prior.price_adjustment !== current.price_adjustment) continue
    observations.push({ date: day(row.market_time), source: current.data_source,
      p: decimal(row.dailyReturn), b: decimal(current.close).div(prior.close).minus(1) })
  }
  const compound = (key) => observations.reduce((index, row) => index.mul(row[key].plus(1)), decimal(1)).minus(1).mul(100)
  const p = observations.length ? compound('p') : null
  const b = observations.length ? compound('b') : null
  let pv, bv, covariance
  if (observations.length >= minimum) {
    const ps = observations.map((row) => row.p)
    const bs = observations.map((row) => row.b)
    const pm = mean(ps)
    const bm = mean(bs)
    pv = variance(ps, pm)
    bv = variance(bs, bm)
    covariance = sum(ps.map((value, index) => value.minus(pm).mul(bs[index].minus(bm)))).div(ps.length - 1)
  }
  return {
    observations: observations.length, minimumObservations: minimum, convention: 'price_return',
    portfolioReturn: asAmount(p), benchmarkReturn: asAmount(b), relativePerformance: asAmount(p?.minus(b)),
    portfolioVolatility: asAmount(pv?.mul(252).sqrt().mul(100)), benchmarkVolatility: asAmount(bv?.mul(252).sqrt().mul(100)),
    correlation: asAmount(divide(covariance, pv?.mul(bv).sqrt())), beta: asAmount(divide(covariance, bv)),
    sources: [...new Set(observations.map((row) => row.source))],
    from: observations[0]?.date ?? null, to: observations.at(-1)?.date ?? null,
  }
}

export async function benchmark(db, account, replay, filters, symbol) {
  const rows = filterDates(await performance(db, account, replay?.stock_id), filters)
  const { rows: prices } = rows.length ? await db.query(`SELECT * FROM benchmark_prices
    WHERE symbol=$1 AND timestamp BETWEEN $2 AND $3 ORDER BY timestamp`,
  [symbol, rows[0].previousDate ?? rows[0].market_time, rows.at(-1).market_time]) : { rows: [] }
  return { symbol, ...compareBenchmark(rows, prices) }
}
