import { decimal, asAmount } from './policy.js'

const HOUR = 3_600_000
const dayKey = (value) => new Date(+value + 5.5 * HOUR).toISOString().slice(0, 10)
const mean = (values) => values.length ? values.reduce((sum, v) => sum.plus(v), decimal(0)).div(values.length) : null

// Pure extraction of caller-supplied, point-in-time facts. This function has
// no Phase 6 caller in the app and carries no risk score or emotional inputs.
export function behavioralFeatures({ trades, events = [], deposits = [], journals = [], asOf,
  windowStart, hasIntradayExecution = false, exposure = null, drawdown = null }) {
  const start = +windowStart
  const end = +asOf
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) throw new TypeError('Invalid feature window.')
  const window = (rows) => rows.filter((row) => +row.at >= start && +row.at <= end).sort((a, b) => +a.at - +b.at)
  const observed = window(trades)
  const outcomes = observed.filter((row) => row.realizedPnl != null)
  const days = new Set(observed.map((row) => dayKey(row.at)))
  const dates = observed.map((row) => Date.parse(dayKey(row.at)) / (24 * HOUR))
  const elapsedDays = dates.slice(1).map((day, index) => day - dates[index])
  const elapsed = observed.slice(1).map((row, i) => (+row.at - +observed[i].at) / HOUR)
  const buys = observed.filter((row) => row.side === 'BUY')
  const first = buys.slice(0, -3)
  const recent = buys.slice(-3)
  const olderSize = mean(first.map((row) => row.gross))
  const recentSize = mean(recent.map((row) => row.gross))
  const changesAfterLosses = []
  let lastSize
  let lastLoss
  let pendingLoss = false
  let wins = 0
  let losses = 0
  for (const row of observed) {
    if (row.realizedPnl != null) {
      const pnl = decimal(row.realizedPnl)
      wins = pnl.gt(0) ? wins + 1 : 0
      losses = pnl.lt(0) ? losses + 1 : 0
      if (pnl.lt(0)) {
        lastLoss = +row.at
        pendingLoss = true
      }
    }
    if (row.side === 'BUY') {
      const size = decimal(row.gross)
      if (pendingLoss && lastSize?.gt(0)) changesAfterLosses.push(size.div(lastSize).minus(1))
      pendingLoss = false
      lastSize = size
    }
  }
  const audit = window(events)
  const placed = new Set(audit.filter((event) => event.type === 'ORDER_PLACED').map((event) => event.orderId))
  const cancellations = audit.filter((event) => event.type === 'ORDER_CANCELLED')
  const edits = new Map()
  for (const event of audit.filter((entry) => entry.type === 'ORDER_MODIFIED')) {
    edits.set(event.orderId, (edits.get(event.orderId) ?? 0) + 1)
  }
  const written = window(journals).filter((row) => typeof row.planFollowed === 'boolean')
  const lossTimes = outcomes.filter((row) => decimal(row.realizedPnl).lt(0)).map((row) => +row.at)
  const afterLoss = window(deposits).filter((row) => lossTimes.some((time) => +row.at > time && +row.at - time <= 24 * HOUR))
  const counts = new Map()
  for (const row of observed) {
    const key = dayKey(row.at)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return {
    tradesPerDay: [...counts].map(([date, count]) => ({ date, count })),
    tradesPerActiveHour: hasIntradayExecution && observed.length >= 10 && days.size >= 3
      ? asAmount(decimal(observed.length).div(new Set(observed.map((row) => Math.floor(+row.at / HOUR))).size)) : null,
    averageDaysBetweenTrades: asAmount(mean(elapsedDays)),
    averageHoursBetweenTrades: hasIntradayExecution ? asAmount(mean(elapsed)) : null,
    hoursSinceLastRealizedLoss: lastLoss == null || !hasIntradayExecution ? null : asAmount(decimal(end - lastLoss).div(HOUR)),
    daysSinceLastRealizedLoss: lastLoss == null ? null : asAmount(decimal(end - lastLoss).div(24 * HOUR)),
    consecutiveLosses: losses, consecutiveProfitableOutcomes: wins,
    averagePositionSize: asAmount(mean(buys.map((row) => row.gross))),
    recentPositionSizeChangePercent: olderSize?.gt(0) ? asAmount(recentSize.div(olderSize).minus(1).mul(100)) : null,
    positionSizeChangeAfterLossPercent: asAmount(mean(changesAfterLosses)?.mul(100)),
    capitalExposure: exposure, cashFlowAdjustedDrawdown: drawdown,
    cancellationCount: cancellations.length,
    cancellationFrequency: placed.size ? asAmount(decimal(new Set(cancellations.filter((row) => placed.has(row.orderId))
      .map((row) => row.orderId)).size).div(placed.size)) : null,
    repeatedModifications: [...edits.values()].filter((count) => count > 1).length,
    depositsFollowingLosses: afterLoss.length,
    planDeviations: written.length ? written.filter((row) => !row.planFollowed).length : null,
    recordedPlans: written.length,
  }
}
