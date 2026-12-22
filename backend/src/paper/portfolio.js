import { first } from './execution.js'
import { asAmount, closeTime, day, decimal, ratio, replayClock } from './policy.js'

const sum = (rows, key) => rows.reduce((total, row) => total.plus(row[key]), decimal(0))

export async function portfolio(db, wallet, replay, now) {
  const account = wallet.account_id
  const cutoff = replay?.market_time ?? now
  const clock = replay ? replayClock(replay) : now
  const { rows } = await db.query(`SELECT h.id,h.stock_id AS "stockId",s.provider_symbol AS symbol,s.currency,s.sector,s.exchange,
      h.quantity,h.reserved_quantity AS "reservedQuantity",h.quantity-h.reserved_quantity AS "availableQuantity",
      h.average_purchase_price AS "averagePrice",h.average_purchase_price AS "entryPrice",
      h.total_invested_amount AS "investedAmount",p.close AS price,p.timestamp AS "observedAt",p.data_source AS source,
      q.fetched_at AS "fetchedAt",q.quote_timestamp AS "confirmedDate",q.last_price AS "confirmedPrice",q.data_source AS "confirmedSource"
    FROM holdings h JOIN stocks s ON s.id=h.stock_id LEFT JOIN stock_quotes q ON q.stock_id=h.stock_id
    LEFT JOIN LATERAL (
      SELECT close,timestamp,data_source FROM stock_prices
      WHERE stock_id=h.stock_id AND candle_interval='1d' AND price_adjustment='provider_ohlc'
        AND volume>0 AND timestamp <= $2 AND ($3 OR timestamp + interval '11 hours 30 minutes' <= $2)
      ORDER BY timestamp DESC LIMIT 1
    ) p ON true WHERE h.account_id=$1 AND h.quantity>0 ORDER BY s.provider_symbol`, [account, cutoff, Boolean(replay)])
  const holdings = rows.map((row) => {
    const mark = row.observedAt && (replay ? +row.observedAt === +cutoff && closeTime(row.observedAt, row.exchange) <= clock :
      +cutoff - +row.observedAt <= 96 * 3_600_000 && +row.confirmedDate === +row.observedAt &&
      row.price === row.confirmedPrice && row.source === row.confirmedSource &&
      row.fetchedAt && +row.fetchedAt >= +row.observedAt + 41_400_000 && row.fetchedAt <= now && now - row.fetchedAt <= 36 * 3_600_000)
    const marketValue = mark ? decimal(row.price).mul(row.quantity) : null
    const pnl = marketValue?.minus(row.investedAmount)
    return {
      ...row, side: 'LONG', valuation: mark ? 'available' : row.observedAt ? 'stale' : 'unavailable',
      marketValue: asAmount(marketValue), profitLoss: asAmount(pnl),
      returnPercent: ratio(pnl, decimal(row.investedAmount)),
    }
  })
  const stats = await first(db, `SELECT
    coalesce(sum(amount) FILTER (WHERE transaction_type IN ('DEPOSIT','WITHDRAWAL')),0) AS contributions,
    coalesce(sum(amount) FILTER (WHERE transaction_type='DEPOSIT'),0) AS deposits
    FROM wallet_transactions WHERE wallet_id=$1`, [wallet.id])
  const realizedByStock = await db.query(`SELECT o.stock_id, s.provider_symbol AS symbol, s.sector, sum(o.realized_pnl) AS pnl
    FROM trade_outcomes o JOIN stocks s ON s.id=o.stock_id
    WHERE o.account_id=$1 GROUP BY o.stock_id,s.provider_symbol,s.sector ORDER BY s.provider_symbol`, [account])
  const realizedTotal = asAmount(sum(realizedByStock.rows, 'pnl'))
  const realized = new Map(realizedByStock.rows.map((row) => [row.stock_id, row.pnl]))
  const open = new Set(holdings.map((row) => row.stockId))
  const cash = decimal(wallet.available_balance).plus(wallet.reserved_balance)
  const invested = sum(holdings, 'investedAmount')
  const marketValue = holdings.every((row) => row.marketValue != null) ? sum(holdings, 'marketValue') : null
  const equity = marketValue?.plus(cash)
  const unrealized = marketValue?.minus(invested)
  const total = unrealized?.plus(realizedTotal)

  // Use the immediately preceding observed session even if its snapshot is missing.
  const marketTime = replay?.market_time ?? (await first(db, `SELECT max(timestamp) AS date FROM stock_prices
    WHERE candle_interval='1d' AND price_adjustment='provider_ohlc' AND volume>0
      AND timestamp + interval '11 hours 30 minutes' <= $1`, [now])).date
  const previous = marketTime && await first(db, `SELECT s.* FROM portfolio_snapshots s WHERE s.account_id=$1 AND s.event_id IS NULL AND s.market_time=(
    SELECT max(timestamp) FROM stock_prices WHERE candle_interval='1d' AND price_adjustment='provider_ohlc' AND volume>0
    AND timestamp<$2 AND ($3::bigint IS NULL OR stock_id=$3))`, [account, marketTime, replay?.stock_id ?? null])
  const daily = previous && holdings.every((holding) => +holding.observedAt === +marketTime)
    ? equity?.minus(previous.equity).minus(decimal(stats.contributions).minus(previous.net_contributions)) : null
  return {
    currency: 'INR', marketTime, valuation: marketValue != null ? 'available'
      : holdings.some((row) => row.valuation === 'unavailable') ? 'unavailable' : 'stale',
    mode: replay ? 'REPLAY' : 'MARKET_DATA',
    availableFunds: wallet.available_balance, reservedFunds: wallet.reserved_balance, cash: asAmount(cash),
    marketValue: asAmount(marketValue), investedAmount: asAmount(invested), equity: asAmount(equity),
    realizedProfitLoss: realizedTotal, unrealizedProfitLoss: asAmount(unrealized),
    totalProfitLoss: asAmount(total), dailyProfitLoss: asAmount(daily),
    returnPercent: ratio(total, decimal(stats.deposits)), exposurePercent: ratio(marketValue, equity),
    netContributions: stats.contributions,
    concentrationPercent: marketValue?.gt(0)
      ? ratio(holdings.reduce((max, row) => decimal(row.marketValue).gt(max) ? decimal(row.marketValue) : max, decimal(0)), marketValue)
      : null,
    closedPositions: realizedByStock.rows.filter((row) => !open.has(row.stock_id)).map((row) => ({
      stockId: row.stock_id, symbol: row.symbol, sector: row.sector, realizedProfitLoss: row.pnl,
    })),
    holdings: holdings.map((row) => ({
      ...row, realizedProfitLoss: realized.get(row.stockId) ?? '0', allocationPercent: ratio(row.marketValue == null ? null : decimal(row.marketValue), marketValue),
    })),
  }
}

export async function snapshot(db, wallet, replay, now, { expectedDate, event = false, summary = null } = {}) {
  summary ??= await portfolio(db, wallet, replay, now)
  const session = expectedDate !== false && summary.marketTime && summary.equity != null &&
    (!expectedDate || day(summary.marketTime) === expectedDate) &&
    summary.holdings.every((holding) => +holding.observedAt === +summary.marketTime)
  if (!session && !event) return false
  const eventId = event ? (await first(db, `SELECT max(id) AS id FROM trading_events
    WHERE account_id=$1`, [wallet.account_id])).id : null
  const fields = [wallet.account_id, summary.marketTime ?? now, summary.equity, summary.cash, summary.marketValue,
    summary.realizedProfitLoss, summary.unrealizedProfitLoss, summary.netContributions, summary.availableFunds,
    summary.reservedFunds, summary.valuation, summary.mode, now]
  if (eventId) {
    await db.query(`INSERT INTO portfolio_snapshots(account_id,market_time,equity,cash,holdings_value,realized_pnl,
      unrealized_pnl,net_contributions,available_cash,reserved_cash,valuation_status,execution_mode,captured_at,event_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (event_id) WHERE event_id IS NOT NULL DO NOTHING`, [...fields, eventId])
  }
  if (!session) return false
  const { rowCount } = await db.query(`INSERT INTO portfolio_snapshots(account_id,market_time,equity,cash,holdings_value,
    realized_pnl,unrealized_pnl,net_contributions,available_cash,reserved_cash,valuation_status,execution_mode,captured_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    ON CONFLICT (account_id,market_time) WHERE event_id IS NULL DO UPDATE SET
      equity=excluded.equity,cash=excluded.cash,holdings_value=excluded.holdings_value,
      realized_pnl=excluded.realized_pnl,unrealized_pnl=excluded.unrealized_pnl,net_contributions=excluded.net_contributions,
      available_cash=excluded.available_cash,reserved_cash=excluded.reserved_cash,captured_at=excluded.captured_at
    WHERE (portfolio_snapshots.equity,portfolio_snapshots.holdings_value,portfolio_snapshots.realized_pnl,
      portfolio_snapshots.net_contributions,portfolio_snapshots.available_cash,portfolio_snapshots.reserved_cash)
    IS DISTINCT FROM (excluded.equity,excluded.holdings_value,excluded.realized_pnl,
      excluded.net_contributions,excluded.available_cash,excluded.reserved_cash)`, fields)
  return rowCount > 0
}

export function allocation(summary) {
  const groups = new Map()
  for (const row of summary.holdings) {
    const group = groups.get(row.sector) ?? { sector: row.sector, value: decimal(0), complete: true }
    if (row.marketValue == null) group.complete = false
    else group.value = group.value.plus(row.marketValue)
    groups.set(row.sector, group)
  }
  const total = summary.marketValue == null ? null : decimal(summary.marketValue)
  return {
    valuation: summary.valuation, exposurePercent: summary.exposurePercent, concentrationPercent: summary.concentrationPercent,
    items: summary.holdings.map(({ stockId, symbol, marketValue, allocationPercent, valuation }) =>
      ({ stockId, symbol, marketValue, allocationPercent, valuation })),
    sectors: [...groups.values()].map(({ sector, value, complete }) => ({
      sector, marketValue: complete ? asAmount(value) : null, allocationPercent: complete ? ratio(value, total) : null,
    })),
  }
}

export { performance } from './performance.js'
