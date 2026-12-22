import { asAmount, decimal, ratio } from './policy.js'

export function performanceSeries(rows, sessions) {
  const preceding = new Map(sessions.map((date, index) => [+date, +sessions[index - 1]]))
  let index = decimal(100)
  let peak = index
  let prior
  return rows.map((row) => {
    const flow = prior ? decimal(row.net_contributions).minus(prior.net_contributions) : null
    const pnl = prior ? decimal(row.equity).minus(prior.equity).minus(flow) : null
    const change = prior && decimal(prior.equity).gt(0) ? pnl.div(prior.equity) : null
    if ((change == null && prior) || change?.lt(-1) || (index.isZero() && decimal(row.equity).gt(0))) {
      index = decimal(100)
      peak = index
    } else if (change != null) {
      index = index.mul(change.plus(1))
    }
    if (index.gt(peak)) peak = index
    const daily = prior && preceding.get(+row.market_time) === +prior.market_time && change?.gte(-1)
    const result = { ...row, previousDate: prior?.market_time ?? null, flow: asAmount(flow), adjustedProfitLoss: asAmount(pnl),
      intervalReturn: change?.gte(-1) ? change.toFixed() : null, dailyReturn: daily ? change.toFixed() : null,
      performanceIndex: asAmount(index), drawdownPercent: ratio(index.minus(peak), peak) }
    prior = row
    return result
  })
}

export async function performance(db, account, replayStock = null) {
  const { rows } = await db.query(`SELECT * FROM portfolio_snapshots WHERE account_id=$1 AND event_id IS NULL ORDER BY market_time`, [account])
  if (rows.length < 2) return performanceSeries(rows, [])
  const { rows: sessions } = await db.query(`SELECT DISTINCT timestamp FROM (
    SELECT timestamp FROM stock_prices WHERE candle_interval='1d' AND price_adjustment='provider_ohlc' AND volume>0
      AND timestamp BETWEEN $1 AND $2 AND ($3::bigint IS NULL OR stock_id=$3)
    UNION ALL
    SELECT timestamp FROM benchmark_prices WHERE $3::bigint IS NULL AND symbol='NIFTY50' AND timestamp BETWEEN $1 AND $2
  ) dates ORDER BY timestamp`, [rows[0].market_time, rows.at(-1).market_time, replayStock])
  return performanceSeries(rows, sessions.map((row) => row.timestamp))
}

export function filterDates(rows, { from, to }) {
  return rows.filter((row) => (!from || row.market_time >= from) && (!to || row.market_time <= to))
}

export function periodReturns(rows, unit) {
  const periods = new Map()
  for (const row of rows) {
    const start = new Date(row.market_time)
    if (unit === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7)
    else start.setUTCDate(1)
    const label = start.toISOString().slice(0, 10)
    const prior = periods.get(label) ?? { value: decimal(1), complete: true, observations: 0 }
    prior.complete &&= row.dailyReturn != null
    if (row.dailyReturn != null) {
      prior.value = prior.value.mul(decimal(row.dailyReturn).plus(1))
      prior.observations++
    }
    periods.set(label, prior)
  }
  return [...periods.entries()].map(([date, { value, complete, observations }]) =>
    ({ date, returnPercent: complete ? asAmount(value.minus(1).mul(100)) : null, observations }))
}
