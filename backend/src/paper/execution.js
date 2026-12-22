import { HttpError } from '../http.js'
import { active, closeTime, decimal, evaluate, fee, rounded } from './policy.js'

export const first = async (db, sql, values) => (await db.query(sql, values)).rows[0]

export async function record(db, account, type, ref, payload) {
  await db.query('INSERT INTO trading_events(account_id,event_type,reference_id,payload) VALUES($1,$2,$3,$4)',
    [account, type, ref, payload])
}

export async function postLedger(db, wallet, type, availableDelta, reservedDelta, reference, description) {
  const before = wallet.available_balance
  const reservedBefore = wallet.reserved_balance
  const after = decimal(before).plus(availableDelta)
  const reserved = decimal(reservedBefore).plus(reservedDelta)
  if (after.isNegative() || reserved.isNegative()) throw new Error('Wallet invariant violated')
  await db.query('UPDATE wallets SET available_balance=$2,reserved_balance=$3,updated_at=now() WHERE id=$1',
    [wallet.id, after.toFixed(), reserved.toFixed()])
  const entry = await first(db, `INSERT INTO wallet_transactions
    (wallet_id,transaction_type,amount,balance_before,balance_after,reserved_before,reserved_after,reference_id,description)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
  [wallet.id, type, decimal(availableDelta).toFixed(), before, after.toFixed(), reservedBefore, reserved.toFixed(), reference, description])
  wallet.available_balance = after.toFixed()
  wallet.reserved_balance = reserved.toFixed()
  await record(db, wallet.account_id, 'BALANCE_UPDATED', entry.id, {
    availableBefore: before, reservedBefore, availableAfter: wallet.available_balance, reservedAfter: wallet.reserved_balance,
  })
  return entry
}

async function lockHolding(db, order) {
  await db.query('INSERT INTO holdings(account_id,stock_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
    [order.account_id, order.stock_id])
  return first(db, 'SELECT * FROM holdings WHERE account_id=$1 AND stock_id=$2 FOR UPDATE', [order.account_id, order.stock_id])
}

export async function reserve(db, wallet, order, marketReference = null) {
  if (order.side === 'BUY') {
    if (!order.limit_price && marketReference == null) return null
    const price = order.limit_price ?? rounded(decimal(marketReference).mul('1.10'))
    const gross = decimal(price).mul(order.quantity)
    const reserve = gross.plus(fee(gross))
    if (decimal(wallet.available_balance).lt(reserve)) return 'Insufficient available virtual funds.'
    await postLedger(db, wallet, 'RESERVE', reserve.neg(), reserve, order.id, 'Simulated buy reservation')
    await db.query('UPDATE orders SET reserved_amount=$2 WHERE id=$1', [order.id, reserve.toFixed()])
    return null
  }
  const holding = await lockHolding(db, order)
  if (BigInt(holding.quantity) - BigInt(holding.reserved_quantity) < BigInt(order.quantity)) return 'Insufficient available shares.'
  await db.query('UPDATE holdings SET reserved_quantity=reserved_quantity+$2,updated_at=now() WHERE id=$1',
    [holding.id, order.quantity])
  return null
}

export async function release(db, wallet, order) {
  if (order.side === 'SELL') {
    const holding = await lockHolding(db, order)
    await db.query('UPDATE holdings SET reserved_quantity=reserved_quantity-$2,updated_at=now() WHERE id=$1',
      [holding.id, order.quantity])
  } else if (decimal(order.reserved_amount).gt(0)) {
    const reserve = decimal(order.reserved_amount)
    await postLedger(db, wallet, 'RELEASE', reserve, reserve.neg(), order.id, 'Simulated buy reservation released')
    await db.query('UPDATE orders SET reserved_amount=0 WHERE id=$1', [order.id])
  }
}

export async function terminate(db, wallet, order, status, reason = null, releaseReservation = true) {
  if (!active(order)) throw new Error('Invalid terminal transition')
  if (releaseReservation) await release(db, wallet, order)
  const updated = await first(db, `UPDATE orders SET status=$2, rejection_reason=$3, updated_at=now()
    WHERE id=$1 RETURNING *`, [order.id, status, reason])
  await record(db, order.account_id, 'ORDER_' + status, order.id, {
    reason, stockId: order.stock_id, side: order.side, quantity: order.quantity,
  })
  return updated
}

export async function marketCandle(db, stock, date, now) {
  if (!date) return null
  return first(db, `SELECT p.*,s.exchange FROM stock_prices p JOIN stock_quotes q USING(stock_id) JOIN stocks s ON s.id=p.stock_id
    WHERE p.stock_id=$1 AND p.timestamp=$2 AND p.candle_interval='1d' AND p.price_adjustment='provider_ohlc'
      AND p.volume>0 AND q.quote_timestamp=p.timestamp AND q.last_price=p.close AND q.data_source=p.data_source
      AND q.fetched_at BETWEEN $3::timestamptz - interval '8 hours' AND $3
      AND q.fetched_at >= p.timestamp + interval '11 hours 30 minutes'`, [stock, date + 'T00:00:00Z', now])
}

export async function processOrder(db, wallet, order, candle, replay, clock) {
  if (!active(order)) return order
  const completedAt = candle && closeTime(candle.timestamp, candle.exchange)
  const evaluatedAt = replay && completedAt && completedAt <= clock ? completedAt : clock
  if (order.expires_at && order.expires_at <= evaluatedAt) return terminate(db, wallet, order, 'EXPIRED')
  if (!candle || completedAt > clock || (order.last_observation && candle.timestamp <= order.last_observation) ||
      ((replay || order.order_type !== 'MARKET') && completedAt <= order.eligible_after)) return order

  const { price, trigger } = evaluate(order, candle, replay)
  if (trigger) {
    const updated = await first(db, `UPDATE orders SET status='TRIGGERED',last_observation=$2,updated_at=now()
      WHERE id=$1 RETURNING *`, [order.id, candle.timestamp])
    await record(db, order.account_id, 'ORDER_TRIGGERED', order.id, { marketTime: candle.timestamp })
    return updated
  }
  if (!price) {
    return first(db, 'UPDATE orders SET last_observation=$2 WHERE id=$1 RETURNING *', [order.id, candle.timestamp])
  }

  const gross = price.mul(order.quantity)
  const charges = fee(gross)
  const buy = order.side === 'BUY'
  const net = buy ? gross.plus(charges) : gross.minus(charges)
  const buyingPower = decimal(order.reserved_amount).gt(0) ? decimal(order.reserved_amount) : decimal(wallet.available_balance)
  if (buy && buyingPower.lt(net)) {
    return terminate(db, wallet, order, 'REJECTED', 'Insufficient available virtual funds at execution.')
  }

  const holding = await lockHolding(db, order)
  if (!buy && BigInt(holding.reserved_quantity) < BigInt(order.quantity)) {
    throw new HttpError(409, 'reservation_conflict', 'Share reservation could not be verified.')
  }
  const priorCost = decimal(holding.total_invested_amount)
  const quantity = BigInt(holding.quantity) + BigInt(buy ? order.quantity : -order.quantity)
  const soldCost = buy ? decimal(0) : rounded(priorCost.mul(order.quantity).div(holding.quantity))
  const cost = buy ? priorCost.plus(net) : priorCost.minus(soldCost)
  const realized = buy ? null : net.minus(soldCost)
  await release(db, wallet, order)
  const trade = await first(db, `INSERT INTO trades(order_id,account_id,stock_id,side,quantity,execution_price,
    gross_value,fees,net_value,realized_pnl,market_data_timestamp,market_source,execution_mode)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
  [order.id, order.account_id, order.stock_id, order.side, order.quantity, price.toFixed(), gross.toFixed(),
    charges.toFixed(), net.toFixed(), realized?.toFixed() ?? null, candle.timestamp, candle.data_source, replay ? 'REPLAY' : 'MARKET_DATA'])
  await postLedger(db, wallet, buy ? 'PURCHASE' : 'SALE', buy ? gross.neg() : gross, 0, trade.id, 'Simulated trade principal')
  if (!charges.isZero()) await postLedger(db, wallet, 'FEE', charges.neg(), 0, trade.id, 'Simulated execution fee')
  await db.query(`UPDATE holdings SET quantity=$2,average_purchase_price=$3,total_invested_amount=$4,updated_at=now()
    WHERE id=$1`, [holding.id, quantity.toString(), quantity ? rounded(cost.div(quantity.toString())).toFixed() : '0', cost.toFixed()])
  const updated = await first(db, `UPDATE orders SET status='EXECUTED',filled_quantity=quantity,average_execution_price=$2,
    executed_at=now(),updated_at=now(),last_observation=$3 WHERE id=$1 RETURNING *`,
  [order.id, price.toFixed(), candle.timestamp])
  await record(db, order.account_id, 'TRADE_EXECUTED', trade.id, trade)
  await record(db, order.account_id, buy ? 'POSITION_INCREASED' : quantity ? 'POSITION_REDUCED' : 'POSITION_CLOSED',
    trade.id, { stockId: order.stock_id, previousQuantity: holding.quantity, quantity: quantity.toString(), cost: cost.toFixed() })
  if (realized && !realized.isZero()) {
    await record(db, order.account_id, realized.isNegative() ? 'LOSS_REALIZED' : 'PROFIT_REALIZED',
      trade.id, { realizedPnl: realized.toFixed() })
  }
  return updated
}
