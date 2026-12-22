import Decimal from 'decimal.js'
import { HttpError, integer, invalid, text } from '../http.js'
import { sessionStatus } from '../market/quality.js'
import { dailySessionBounds } from '../market/candleSeries.js'

export const D = Decimal.clone({ precision: 50 })
export const decimal = (value) => new D(value)
export const rounded = (value) => value.toDecimalPlaces(8)
export const fee = (gross) => rounded(gross.mul('0.001'))
export const conflict = (message) => new HttpError(409, 'paper_conflict', message)
export const active = (order) => ['PENDING', 'TRIGGERED'].includes(order.status)
export const day = (date) => date.toISOString().slice(0, 10)
export const closeTime = (date, exchange) => new Date(dailySessionBounds(Date.parse(day(date)) / 1000, exchange).endTime * 1000)
export const replayClock = ({ market_time, exchange }) => closeTime(market_time, exchange)

export function amount(value, name, allowZero = false) {
  if (!['string', 'number'].includes(typeof value) || !/^\d{1,12}(?:\.\d{1,8})?$/.test(String(value))) {
    throw invalid(`Invalid ${name}. Provide a decimal with up to eight fractional digits.`)
  }
  const result = decimal(value)
  if (!allowZero && result.isZero()) throw invalid(`${name} must be positive.`)
  return result.toFixed()
}

export function object(body, fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !fields.includes(key))) {
    throw invalid('Invalid request fields.')
  }
  return body
}

export function orderInput(body) {
  const { stockId, side, type, quantity, limitPrice, triggerPrice, expiresAt } = object(body,
    ['stockId', 'side', 'type', 'quantity', 'limitPrice', 'triggerPrice', 'expiresAt'])
  if (!['BUY', 'SELL'].includes(side) || !['MARKET', 'LIMIT', 'STOP_LOSS', 'STOP_LIMIT'].includes(type) ||
      (type.startsWith('STOP') && side !== 'SELL')) throw invalid('Unsupported side or order type.')
  const hasLimit = ['LIMIT', 'STOP_LIMIT'].includes(type)
  const hasTrigger = type.startsWith('STOP')
  if ((!hasLimit && limitPrice != null) || (!hasTrigger && triggerPrice != null)) throw invalid('Unexpected order price.')
  const limit = hasLimit ? amount(limitPrice, 'limit price') : null
  const trigger = hasTrigger ? amount(triggerPrice, 'trigger price') : null
  if (hasTrigger && hasLimit && decimal(limit).gt(trigger)) throw invalid('Sell stop-limit price must be at or below the trigger.')
  return {
    stockId: integer(stockId, 'stock ID'), side, type, quantity: integer(quantity, 'quantity', 1_000_000),
    limit, trigger, expiresAt: expiresAt == null ? null : instant(expiresAt),
  }
}

export function instant(value) {
  const input = text(value, 'expiration', 30)
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(input) ||
      !Number.isFinite(Date.parse(input)) ||
      new Date(input).toISOString() !== (input.includes('.') ? input : input.slice(0, -1) + '.000Z')) {
    throw invalid('Provide a valid UTC expiration timestamp.')
  }
  return new Date(input).toISOString()
}

export function currentSession(now, { holidays = '', tradingDays = '' }) {
  const session = sessionStatus(now, holidays, tradingDays)
  if (session.state !== 'closed' || !tradingDays.split(',').map((date) => date.trim()).includes(session.date) ||
      holidays.split(',').map((date) => date.trim()).includes(session.date) ||
      now < new Date(session.date + 'T11:30:00Z')) return null
  return session.date
}

export function evaluate(order, candle, replay) {
  const open = decimal(replay ? candle.open : candle.close)
  const low = decimal(replay ? candle.low : candle.close)
  const high = decimal(replay ? candle.high : candle.close)
  if (order.order_type === 'MARKET') return { price: open }
  if (order.status === 'PENDING' && order.trigger_price != null) {
    const trigger = decimal(order.trigger_price)
    if (low.gt(trigger)) return {}
    if (order.order_type === 'STOP_LIMIT') return { trigger: true }
    // An intraday crossing can gap between observations. Use the session low
    // when the candle cannot establish an executable price at the trigger.
    return { price: open.lte(trigger) ? open : low }
  }
  const limit = decimal(order.limit_price)
  if (order.side === 'BUY' && low.lte(limit)) return { price: D.min(open, limit) }
  if (order.side === 'SELL' && high.gte(limit)) return { price: D.max(open, limit) }
  return {}
}

export const asAmount = (value) => value == null ? null : rounded(value).toFixed()
export const ratio = (numerator, denominator) => denominator?.gt(0) && numerator != null
  ? asAmount(numerator.div(denominator).mul(100)) : null
