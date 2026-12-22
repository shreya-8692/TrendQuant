import { randomUUID } from 'node:crypto'
import { integer, invalid, missing, requireDatabase } from '../http.js'
import { first, marketCandle, postLedger, processOrder, record, release, reserve, terminate } from './execution.js'
import { active, amount, closeTime, conflict, currentSession, decimal, object, orderInput, replayClock } from './policy.js'
import { portfolio, snapshot } from './portfolio.js'

const defaultKey = 'development'
const candleFilter = "candle_interval='1d' AND price_adjustment='provider_ohlc' AND volume>0"

async function withTransaction(database, work, readOnly) {
  const db = await requireDatabase(database).connect()
  try {
    await db.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN')
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    db.release()
  }
}

const baseAccount = (db) => first(db, 'SELECT id FROM paper_accounts WHERE account_key=$1', [defaultKey])
const replaySession = (db) => first(db, `SELECT r.*,s.provider_symbol AS symbol,s.exchange FROM replay_sessions r
  JOIN stocks s ON s.id=r.stock_id WHERE r.stopped_at IS NULL`, [])
const replayCandle = (db, stockId, date) => first(db,
  `SELECT p.*,s.exchange FROM stock_prices p JOIN stocks s ON s.id=p.stock_id
   WHERE stock_id=$1 AND timestamp=$2 AND ${candleFilter}`, [stockId, date])
const pending = async (db, account) => (await db.query(`SELECT * FROM orders
  WHERE account_id=$1 AND status IN ('PENDING','TRIGGERED') ORDER BY id FOR UPDATE`, [account])).rows

export function createPaperService({ database, initialBalance = '100000', calendar = {}, clock = () => new Date(), notify = () => {} }) {
  let previousMarks
  const initial = amount(initialBalance, 'initial balance', true)

  async function createWallet(db, account) {
    const wallet = await first(db, 'INSERT INTO wallets(account_id) VALUES($1) RETURNING *', [account])
    if (decimal(initial).gt(0)) {
      const ledger = await postLedger(db, wallet, 'DEPOSIT', initial, 0, null, 'Initial simulated funds')
      await record(db, account, 'VIRTUAL_FUNDS_ADDED', ledger.id, { amount: initial, initial: true })
    }
    return wallet
  }

  async function initialize(db) {
    let account = await baseAccount(db)
    if (!account) {
      await db.query('INSERT INTO paper_accounts(account_key) VALUES($1) ON CONFLICT DO NOTHING', [defaultKey])
      account = await baseAccount(db)
    }
    // The fixed development account coordinates replay switches and all writers.
    await first(db, 'SELECT id FROM paper_accounts WHERE id=$1 FOR UPDATE', [account.id])
    const wallet = await first(db, 'SELECT * FROM wallets WHERE account_id=$1 FOR UPDATE', [account.id])
    return wallet ?? createWallet(db, account.id)
  }

  async function context(db, mode, current, lock = false) {
    const replay = mode !== 'MARKET_DATA' ? await replaySession(db) : null
    if (mode !== 'MARKET_DATA' && (!replay || replay.id !== mode)) throw missing('No historical replay is active.')
    if (!replay && current && 'available_balance' in current) return { wallet: current, replay }
    const account = replay?.account_id ?? current?.id
    if (!account) return { wallet: null, replay }
    const wallet = await first(db, 'SELECT * FROM wallets WHERE account_id=$1' + (lock ? ' FOR UPDATE' : ''), [account])
    return { wallet: wallet ?? null, replay }
  }

  const dispatch = (mode, events) => {
    if (!events.length) return
    try { notify(mode, [...new Set(events)]) } catch { console.error('Paper notification dispatch failed.') }
  }

  async function mutate(mode, key, signature, work, replayControl = false, receipt) {
    const result = await withTransaction(database, async (db) => {
      const base = await initialize(db)
      // Replay control retries are scoped to the stable development account.
      // Account mutations stay bound to their specific wallet.
      const ctx = replayControl ? { wallet: base, replay: await replaySession(db) } : await context(db, mode, base, true)
      const scope = ctx.wallet.account_id
      if (key) {
        const existing = await first(db, 'SELECT * FROM paper_requests WHERE account_id=$1 AND idempotency_key=$2', [scope, key])
        if (existing) {
          if (existing.fingerprint !== signature) throw conflict('Idempotency key has already been used for a different request.')
          return { data: receipt ? await receipt.restore(db, scope, existing.response) : existing.response, events: [] }
        }
      }
      const now = clock()
      const { data, events } = await work(db, ctx, now)
      if (!replayControl && events.includes('portfolio:updated')) {
        const expectedDate = ctx.replay ? false : currentSession(now, calendar) ?? false
        await snapshot(db, ctx.wallet, ctx.replay, now, { expectedDate, event: true })
      }
      const response = JSON.stringify(data)
      if (key) await db.query('INSERT INTO paper_requests VALUES($1,$2,$3,$4)', [scope, key, signature, receipt ? JSON.stringify(receipt.store(data)) : response])
      return { data: JSON.parse(response), events }
    })
    dispatch(replayControl || mode !== 'MARKET_DATA' ? 'REPLAY' : mode, result.events)
    return result.data
  }

  async function read(mode, work) {
    const action = async (db) => {
      const ctx = await context(db, mode, await baseAccount(db))
      return ctx.wallet ? { found: true, data: await work(db, ctx, clock()) } : { found: false }
    }
    const result = await withTransaction(database, action, true)
    if (result.found) return result.data
    await withTransaction(database, initialize)
    return (await withTransaction(database, action, true)).data
  }

  function funds(mode, key, body, withdrawal) {
    const value = amount(object(body, ['amount']).amount, 'amount')
    return mutate(mode, key, JSON.stringify(['funds', withdrawal, value]), async (db, { wallet }) => {
      if (withdrawal && decimal(wallet.available_balance).lt(value)) throw conflict('Insufficient available virtual funds.')
      const entry = await postLedger(db, wallet, withdrawal ? 'WITHDRAWAL' : 'DEPOSIT',
        withdrawal ? decimal(value).neg() : value, 0, null, withdrawal ? 'Simulated withdrawal' : 'Simulated deposit')
      await record(db, wallet.account_id, withdrawal ? 'VIRTUAL_FUNDS_WITHDRAWN' : 'VIRTUAL_FUNDS_ADDED', entry.id, {
        amount: value, availableFunds: wallet.available_balance, reservedFunds: wallet.reserved_balance,
      })
      return { data: entry, events: ['wallet:updated', 'portfolio:updated'] }
    })
  }

  const getOrder = async (db, account, id) => {
    const order = await first(db, 'SELECT * FROM orders WHERE account_id=$1 AND id=$2 FOR UPDATE', [account, id])
    if (!order) throw missing('Paper order was not found.')
    return order
  }

  function place(mode, key, body) {
    const input = orderInput(body)
    return mutate(mode, key, JSON.stringify(['place', input]), async (db, { wallet, replay }, now) => {
      const { stockId, side, type, quantity, limit, trigger, expiresAt } = input
      const stock = await first(db, `SELECT id FROM stocks WHERE id=$1 AND is_active AND currency='INR'
        AND exchange IN ('NSE','BSE')`, [stockId])
      if (!stock) throw missing('Active INR equity was not found.')
      const marketClock = replay ? replayClock(replay) : now
      if (expiresAt && new Date(expiresAt) <= marketClock) throw invalid('Expiration must be later than the active clock.')
      const order = await first(db, `INSERT INTO orders(account_id,stock_id,side,order_type,quantity,limit_price,
        trigger_price,idempotency_key,eligible_after,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [wallet.account_id, stockId, side, type, quantity, limit, trigger, key, marketClock, expiresAt])
      await record(db, wallet.account_id, 'ORDER_PLACED', order.id, {
        ...input, availableFunds: wallet.available_balance, reservedFunds: wallet.reserved_balance, eligibleAfter: marketClock,
      })

      let quote
      if (type === 'MARKET') {
        quote = replay ? await replayCandle(db, stockId, replay.market_time)
          : await marketCandle(db, stockId, currentSession(now, calendar), now)
        if (replay && quote && closeTime(quote.timestamp, quote.exchange) > marketClock) quote = null
      }
      const reject = type === 'MARKET' && !quote ? 'No eligible market observation is available.' :
        await reserve(db, wallet, order, replay && type === 'MARKET' ? quote.close : null)
      let updated
      if (reject) updated = await terminate(db, wallet, order, 'REJECTED', reject, false)
      else {
        updated = await getOrder(db, wallet.account_id, order.id)
        if (!replay && type === 'MARKET') updated = await processOrder(db, wallet, updated, quote, null, now)
      }
      const events = ['order:created', 'wallet:updated', 'portfolio:updated']
      if (updated.status === 'EXECUTED') events.push('trade:executed')
      return { data: updated, events }
    })
  }

  function amend(mode, key, id, body) {
    object(body, ['quantity', 'limitPrice', 'triggerPrice', 'expiresAt'])
    if (!Object.keys(body).length) throw invalid('Provide at least one order field to modify.')
    const signature = JSON.stringify(['amend', id, Object.entries(body).sort(([a], [b]) => a.localeCompare(b))])
    return mutate(mode, key, signature, async (db, { wallet, replay }, now) => {
      const order = await getOrder(db, wallet.account_id, id)
      const marketClock = replay ? replayClock(replay) : now
      if (order.status !== 'PENDING' || order.order_type === 'MARKET' || order.expires_at && order.expires_at <= marketClock) {
        throw conflict('Only pending, unexpired non-market orders can be modified.')
      }
      const input = orderInput({
        stockId: order.stock_id, side: order.side, type: order.order_type, quantity: order.quantity,
        limitPrice: order.limit_price == null ? null : decimal(order.limit_price).toFixed(),
        triggerPrice: order.trigger_price == null ? null : decimal(order.trigger_price).toFixed(),
        expiresAt: order.expires_at?.toISOString(), ...body,
      })
      if (input.expiresAt && new Date(input.expiresAt) <= marketClock) throw invalid('Expiration must be later than the active clock.')
      await release(db, wallet, order)
      const amended = await first(db, `UPDATE orders SET quantity=$2,limit_price=$3,trigger_price=$4,expires_at=$5,
        eligible_after=$6,updated_at=now() WHERE id=$1 RETURNING *`,
      [id, input.quantity, input.limit, input.trigger, input.expiresAt, marketClock])
      const reject = await reserve(db, wallet, amended)
      if (reject) throw conflict(reject)
      await record(db, wallet.account_id, 'ORDER_MODIFIED', id, input)
      return { data: await getOrder(db, wallet.account_id, id), events: ['order:updated', 'wallet:updated', 'portfolio:updated'] }
    })
  }

  function cancel(mode, key, id) {
    return mutate(mode, key, JSON.stringify(['cancel', id]), async (db, { wallet, replay }, now) => {
      const order = await getOrder(db, wallet.account_id, id)
      if (!active(order)) throw conflict('Only pending or triggered orders can be cancelled.')
      const expired = order.expires_at && order.expires_at <= (replay ? replayClock(replay) : now)
      const data = await terminate(db, wallet, order, expired ? 'EXPIRED' : 'CANCELLED')
      return { data, events: ['order:updated', 'wallet:updated', 'portfolio:updated'] }
    })
  }

  async function scan(db, wallet, replay, now) {
    const date = replay ? null : currentSession(now, calendar)
    const events = []
    for (const order of await pending(db, wallet.account_id)) {
      const candle = replay ? await replayCandle(db, order.stock_id, replay.market_time) : await marketCandle(db, order.stock_id, date, now)
      const updated = await processOrder(db, wallet, order, candle, replay, replay ? replayClock(replay) : now)
      if (updated.status === order.status) continue
      events.push('order:updated', 'wallet:updated', 'portfolio:updated')
      if (updated.status === 'EXECUTED') events.push('trade:executed')
    }
    return events
  }

  function startReplay(key, body) {
    const { stockId: id, date } = object(body, ['stockId', 'date'])
    const stockId = integer(id, 'stock ID')
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw invalid('Invalid replay date.')
    return mutate('REPLAY', key, JSON.stringify(['start', stockId, date]), async (db, { replay }, now) => {
      if (replay) throw conflict('Stop the existing replay before starting another.')
      const stock = await first(db, `SELECT id FROM stocks WHERE id=$1 AND is_active AND currency='INR'
        AND exchange IN ('NSE','BSE')`, [stockId])
      if (!stock) throw missing('Active INR equity was not found.')
      const candle = await replayCandle(db, stockId, date + 'T00:00:00Z')
      if (!candle || +candle.timestamp + 41_400_000 > +now) throw missing('No eligible historical candle exists on that date.')
      const account = await first(db, 'INSERT INTO paper_accounts(account_key) VALUES($1) RETURNING id', ['replay:' + randomUUID()])
      const wallet = await createWallet(db, account.id)
      const session = await first(db, 'INSERT INTO replay_sessions(account_id,stock_id,market_time) VALUES($1,$2,$3) RETURNING *',
        [account.id, stockId, candle.timestamp])
      await snapshot(db, wallet, { ...session, exchange: candle.exchange }, now)
      return { data: replayDetails(await replaySession(db)), events: ['replay:updated', 'portfolio:updated'] }
    }, true)
  }

  function advanceReplay(key, body) {
    const sessionId = integer(object(body, ['sessionId']).sessionId, 'replay session ID')
    return mutate('REPLAY', key, JSON.stringify(['advanceReplay', sessionId]), async (db, { replay }, now) => {
      if (replay?.id !== String(sessionId)) throw missing('Replay session is no longer active.')
      const next = await first(db, `SELECT timestamp FROM stock_prices WHERE stock_id=$1 AND ${candleFilter}
        AND timestamp>$2 AND timestamp + interval '11 hours 30 minutes'<=$3 ORDER BY timestamp LIMIT 1`, [replay.stock_id, replay.market_time, now])
      if (!next) throw conflict('No later replay candle is available.')
      const { wallet } = await context(db, replay.id, null, true)
      await db.query('UPDATE replay_sessions SET market_time=$2 WHERE id=$1', [replay.id, next.timestamp])
      const session = { ...replay, market_time: next.timestamp }
      const events = await scan(db, wallet, session, now)
      await snapshot(db, wallet, session, now)
      return { data: replayDetails(await replaySession(db)), events: [...events, 'replay:updated', 'portfolio:updated'] }
    }, true)
  }

  function stopReplay(key, body) {
    const sessionId = integer(object(body, ['sessionId']).sessionId, 'replay session ID')
    return mutate('REPLAY', key, JSON.stringify(['stopReplay', sessionId]), async (db, { replay }) => {
      if (replay?.id !== String(sessionId)) throw missing('Replay session is no longer active.')
      const { wallet } = await context(db, replay.id, null, true)
      for (const order of await pending(db, wallet.account_id)) await terminate(db, wallet, order, 'CANCELLED', 'Replay ended.')
      await snapshot(db, wallet, replay, clock(), { event: true, expectedDate: false })
      await db.query('UPDATE replay_sessions SET stopped_at=now() WHERE id=$1', [replay.id])
      return { data: null, events: ['replay:updated', 'order:updated', 'wallet:updated'] }
    }, true)
  }

  async function tick() {
    const { events, marks } = await withTransaction(database, async (db) => {
      if (!await baseAccount(db)) return { events: [], marks: null }
      const wallet = await initialize(db)
      const now = clock()
      const updates = await scan(db, wallet, null, now)
      const session = currentSession(now, calendar)
      const summary = await portfolio(db, wallet, null, now)
      const marks = JSON.stringify([summary.marketTime, summary.valuation, summary.holdings.map((holding) =>
        [holding.stockId, holding.observedAt, holding.valuation, holding.marketValue, holding.source])])
      const changed = session || updates.length ? await snapshot(db, wallet, null, now, {
        expectedDate: session ?? false, event: updates.length > 0, summary,
      }) : false
      if (changed || marks !== previousMarks) updates.push('portfolio:updated')
      return { events: updates, marks }
    })
    previousMarks = marks
    dispatch('MARKET_DATA', events)
  }

  const getReplay = () => withTransaction(database, async (db) => replayDetails(await replaySession(db)), true)
  async function marketObservation(stockId) {
    const now = clock()
    const candle = await marketCandle(requireDatabase(database), stockId, currentSession(now, calendar), now)
    return candle?.timestamp
  }

  return { read, mutate, funds, place, amend, cancel, startReplay, advanceReplay, stopReplay, getReplay, marketObservation, tick }
}

function replayDetails(session) {
  return session ? { stockId: session.stock_id, sessionId: session.id, symbol: session.symbol, marketTime: replayClock(session).toISOString() } : null
}
