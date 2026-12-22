import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import pg from 'pg'
import { Server } from 'socket.io'
import { io as connect } from 'socket.io-client'
import { createApp } from '../src/app.js'
import { migrate } from '../src/migrate.js'
import { paperAccess } from '../src/paper/access.js'
import { currentSession, evaluate, orderInput } from '../src/paper/policy.js'
import { performance, portfolio } from '../src/paper/portfolio.js'
import { createPaperService } from '../src/paper/service.js'

const origin = 'http://localhost:5173'
const host = '127.0.0.1'
const key = () => randomUUID()
const input = (side, type, quantity, prices = {}) => ({ stockId: 1, side, type, quantity, ...prices })

test('paper inputs and conservative candle execution', () => {
  assert.throws(() => orderInput(input('BUY', 'STOP_LOSS', 1, { triggerPrice: '101' })), { status: 400 })
  assert.throws(() => orderInput(input('SELL', 'STOP_LIMIT', 1, { limitPrice: '101', triggerPrice: '100' })), { status: 400 })
  assert.throws(() => orderInput(input('BUY', 'LIMIT', 1.5, { limitPrice: '100' })), { status: 400 })
  assert.throws(() => orderInput({ ...input('BUY', 'MARKET', 1), accountId: 12 }), { status: 400 })
  assert.throws(() => orderInput({ ...input('BUY', 'MARKET', 1), expiresAt: '2025-02-30T10:00:00Z' }), { status: 400 })
  assert.equal(orderInput({ ...input('SELL', 'MARKET', 1), expiresAt: '2025-02-27T10:00:00Z' }).expiresAt, '2025-02-27T10:00:00.000Z')
  const candle = { open: '100', high: '110', low: '75', close: '105' }
  const order = { side: 'SELL', status: 'PENDING', limit_price: '95', trigger_price: '98', order_type: 'STOP_LIMIT' }
  assert.deepEqual(evaluate(order, candle, true), { trigger: true })
  assert.equal(evaluate({ ...order, status: 'TRIGGERED' }, candle, true).price.toFixed(), '100')
  assert.equal(evaluate({ ...order, order_type: 'STOP_LOSS' }, candle, true).price.toFixed(), '75')
  assert.deepEqual(evaluate({ ...order, order_type: 'STOP_LOSS' }, candle, false), {})
  assert.equal(currentSession(new Date('2025-02-17T11:31:00Z'), { tradingDays: '2025-02-17' }), '2025-02-17')
  assert.equal(currentSession(new Date('2025-02-17T11:29:00Z'), { tradingDays: '2025-02-17' }), null)
  assert.equal(currentSession(new Date('2025-02-17T12:00:00Z'), {}), null)
})

test('paper access requires a loopback listener and local request', () => {
  const request = { headers: { host: 'localhost:4300', origin }, socket: { remoteAddress: host } }
  const access = paperAccess({ enabled: true, host, origin })
  assert.equal(access.permits(request), true)
  assert.equal(access.permits({ ...request, headers: { ...request.headers, 'x-forwarded-proto': 'https' } }), false)
  assert.equal(access.permits({ ...request, headers: { ...request.headers, origin: 'https://example.com' } }), false)
  assert.equal(paperAccess({ enabled: true, host: '0.0.0.0', origin }).permits(request), false)
  assert.equal(paperAccess({ enabled: false, host, origin }).permits(request), false)
})

async function fixture(t, initialBalance = '1000') {
  const connectionString = process.env.TEST_DATABASE_URL
  const name = 'tq_paper_' + key().replaceAll('-', '')
  const admin = new pg.Pool({ connectionString })
  await admin.query(`CREATE SCHEMA ${name}`)
  const db = new pg.Pool({ connectionString, options: `-c search_path=${name} -c timezone=UTC` })
  t.after(async () => {
    await db.end()
    await admin.query(`DROP SCHEMA ${name} CASCADE`)
    await admin.end()
  })
  await migrate(db)
  await db.query(`
    INSERT INTO stocks(symbol,provider_symbol,company_name,exchange,sector,industry,currency,is_active)
      VALUES('AAA','AAA.NS','Fixture Alpha','NSE','Test','Test','INR',true);
    INSERT INTO stock_prices(stock_id,timestamp,candle_interval,open,high,low,close,volume,price_adjustment,data_source) VALUES
      (1,'2025-02-17','1d',100,108,99,100,500,'provider_ohlc','TEST FIXTURE'),
      (1,'2025-02-18','1d',104,115,92,110,500,'provider_ohlc','TEST FIXTURE'),
      (1,'2025-02-19','1d',106,120,98,105,500,'provider_ohlc','TEST FIXTURE'),
      (1,'2025-02-20','1d',200,240,90,201,500,'corporate_action_adjusted','TEST FIXTURE');
    INSERT INTO stock_quotes(stock_id,last_price,volume,quote_timestamp,fetched_at,data_source)
      VALUES(1,100,500,'2025-02-17','2025-02-17T11:45:00Z','TEST FIXTURE');
  `)
  let now = new Date('2025-02-17T12:00:00Z')
  const events = []
  const service = createPaperService({
    database: db, initialBalance, clock: () => now,
    calendar: { tradingDays: '2025-02-17,2025-02-18,2025-02-19,2025-02-20' },
    notify: (mode, list) => events.push({ mode, list }),
  })
  const setTime = (time) => { now = new Date(time) }
  const mark = (date, close) => db.query('UPDATE stock_quotes SET quote_timestamp=$1,last_price=$2,fetched_at=$3',
    [date, close, date + 'T11:45:00Z'])
  return { db, service, events, setTime, mark }
}

const market = 'MARKET_DATA'
const wallet = (service, mode = market) => service.read(mode, (_db, ctx) => ctx.wallet)
const summary = (service, mode = market) => service.read(mode, (db, ctx, now) => portfolio(db, ctx.wallet, ctx.replay, now))
const place = (service, body, mode = market) => service.place(mode, key(), body)
const integration = { skip: !process.env.TEST_DATABASE_URL }

test('wallet ledger, limits, amendments, expiration and atomic rollback', integration, async (t) => {
  const { db, service, events, setTime, mark } = await fixture(t)
  const depositKey = key()
  const deposits = await Promise.all([1, 2].map(() => service.funds(market, depositKey, { amount: '100' }, false)))
  assert.equal(deposits[0].id, deposits[1].id)
  assert.equal(Number((await wallet(service)).available_balance), 1100)
  await assert.rejects(service.funds(market, depositKey, { amount: '101' }, false), { status: 409 })
  const order = await place(service, input('BUY', 'LIMIT', 8, { limitPrice: '100' }))
  assert.equal(order.status, 'PENDING')
  assert.equal(Number(order.reserved_amount), 800.8)
  await assert.rejects(service.funds(market, key(), { amount: '300' }, true), { status: 409 })
  await service.funds(market, key(), { amount: '25' }, true)
  const eventsBefore = events.length
  await assert.rejects(service.amend(market, key(), Number(order.id), { quantity: 50 }), { status: 409 })
  assert.equal(Number((await wallet(service)).reserved_balance), 800.8)
  assert.equal(events.length, eventsBefore)
  const amended = await service.amend(market, key(), Number(order.id), { quantity: 5, limitPrice: '112' })
  assert.equal(Number(amended.reserved_amount), 560.56)
  const expiring = await place(service, input('BUY', 'LIMIT', 1, { limitPrice: '90', expiresAt: '2025-02-18T10:00:00Z' }))
  await service.tick()
  assert.equal((await db.query('SELECT count(*) FROM trades')).rows[0].count, '0')
  setTime('2025-02-18T12:00:00Z')
  await mark('2025-02-18', 110)

  // Force an error after the wallet reservation has begun to be released.
  await db.query(`ALTER TABLE trades ADD CONSTRAINT fixture_rollback CHECK (execution_price < 110)`)
  await assert.rejects(service.tick(), { code: '23514' })
  assert.equal(Number((await wallet(service)).reserved_balance), 650.65)
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1', [order.id])).rows[0].status, 'PENDING')
  await db.query('ALTER TABLE trades DROP CONSTRAINT fixture_rollback')

  await Promise.all([service.tick(), service.tick()])
  const { rows } = await db.query('SELECT * FROM trades')
  assert.equal(rows.length, 1)
  assert.equal(Number(rows[0].execution_price), 110)
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1', [expiring.id])).rows[0].status, 'EXPIRED')
  assert.equal(Number((await wallet(service)).reserved_balance), 0)
  const cancelled = await place(service, input('BUY', 'LIMIT', 1, { limitPrice: '90' }))
  assert.equal((await service.cancel(market, key(), Number(cancelled.id))).status, 'CANCELLED')
  assert.equal(Number((await wallet(service)).reserved_balance), 0)
  const { rows: audit } = await db.query('SELECT event_type FROM trading_events')
  for (const type of ['VIRTUAL_FUNDS_ADDED','VIRTUAL_FUNDS_WITHDRAWN','BALANCE_UPDATED','ORDER_MODIFIED',
    'ORDER_EXPIRED','ORDER_CANCELLED','TRADE_EXECUTED','POSITION_INCREASED']) {
    assert.ok(audit.some((row) => row.event_type === type), type)
  }
})

test('weighted costs, P&L, concurrent buys and sells, stale and adjusted observations', integration, async (t) => {
  const { db, service, setTime, mark } = await fixture(t)
  const buys = await Promise.all([1, 2].map(() => place(service, input('BUY', 'MARKET', 6))))
  assert.deepEqual(buys.map((order) => order.status).sort(), ['EXECUTED', 'REJECTED'])
  assert.equal(Number((await wallet(service)).available_balance), 399.4)
  assert.equal(Number((await summary(service)).unrealizedProfitLoss), -0.6)
  await service.tick()
  setTime('2025-02-18T12:00:00Z')
  assert.equal((await place(service, input('BUY', 'MARKET', 1))).status, 'REJECTED')
  await mark('2025-02-18', 110)
  const duplicate = key()
  const executions = await Promise.all([1, 2].map(() => service.place(market, duplicate, input('BUY', 'MARKET', 2))))
  assert.equal(executions[0].id, executions[1].id)
  const { holdings } = await summary(service)
  assert.equal(Number(holdings[0].averagePrice), 102.6025)
  assert.equal(Number(holdings[0].investedAmount), 820.82)
  assert.equal(Number(holdings[0].profitLoss), 59.18)
  await service.funds(market, key(), { amount: '25' }, false)
  assert.equal(Number((await summary(service)).dailyProfitLoss), 59.78)

  const limit = await place(service, input('SELL', 'LIMIT', 4, { limitPrice: '999' }))
  assert.equal(Number((await summary(service)).holdings[0].reservedQuantity), 4)
  assert.equal((await place(service, input('SELL', 'MARKET', 5))).status, 'REJECTED')
  await service.cancel(market, key(), Number(limit.id))
  assert.equal(Number((await summary(service)).holdings[0].reservedQuantity), 0)

  const sells = await Promise.all([1, 2].map(() => place(service, input('SELL', 'MARKET', 5))))
  assert.deepEqual(sells.map((order) => order.status).sort(), ['EXECUTED', 'REJECTED'])
  assert.equal(Number((await summary(service)).realizedProfitLoss), 36.4375)
  assert.equal((await db.query('SELECT count(*) FROM trades')).rows[0].count, '3')
  assert.ok((await db.query("SELECT id FROM trading_events WHERE event_type='PROFIT_REALIZED'")).rowCount)

  setTime('2025-02-20T12:00:00Z')
  await mark('2025-02-20', 201)
  assert.equal((await place(service, input('BUY', 'MARKET', 1))).status, 'REJECTED')
  assert.equal((await summary(service)).holdings[0].valuation, 'stale')
})

test('replay is clock-bounded, isolated and defers ambiguous stop-limit fills', integration, async (t) => {
  const { db, service, setTime } = await fixture(t, '10000')
  setTime('2025-02-24T12:00:00Z')
  await db.query(`INSERT INTO stock_prices(stock_id,timestamp,candle_interval,open,high,low,close,volume,price_adjustment,data_source)
    VALUES(1,'2025-02-21','1d',100,120,98,115,500,'provider_ohlc','TEST FIXTURE')`)
  const replay = await service.startReplay(key(), { stockId: 1, date: '2025-02-17' })
  const mode = replay.sessionId
  const marketBuy = await place(service, input('BUY', 'MARKET', 6), mode)
  assert.equal(marketBuy.status, 'PENDING')
  assert.equal(Number(marketBuy.reserved_amount), 660.66)
  assert.equal(await service.read(mode, async (db, { wallet }) => (await db.query('SELECT id FROM trades WHERE account_id=$1', [wallet.account_id])).rowCount), 0)
  await service.tick()
  assert.equal((await db.query('SELECT count(*) FROM trades')).rows[0].count, '0')
  const advanceKey = key()
  const steps = await Promise.all([1, 2].map(() => service.advanceReplay(advanceKey, { sessionId: mode })))
  assert.deepEqual(steps[0], steps[1])
  assert.equal(Number((await db.query('SELECT execution_price FROM trades')).rows[0].execution_price), 104)
  assert.equal(Number((await wallet(service)).available_balance), 10000)
  assert.equal((await summary(service)).holdings.length, 0)

  const stop = await place(service, input('SELL', 'STOP_LOSS', 2, { triggerPrice: '100' }), mode)
  const stopLimit = await place(service, input('SELL', 'STOP_LIMIT', 2, { triggerPrice: '100', limitPrice: '99' }), mode)
  await service.advanceReplay(key(), { sessionId: mode })
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1', [stop.id])).rows[0].status, 'EXECUTED')
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1', [stopLimit.id])).rows[0].status, 'TRIGGERED')
  assert.equal(Number((await db.query('SELECT execution_price FROM trades WHERE order_id=$1', [stop.id])).rows[0].execution_price), 98)
  assert.ok((await db.query("SELECT id FROM trading_events WHERE event_type='LOSS_REALIZED'")).rowCount)
  const cancelledOnStop = await place(service, input('SELL', 'LIMIT', 2, { limitPrice: '500' }), mode)
  const later = await service.advanceReplay(key(), { sessionId: mode })
  assert.match(later.marketTime, /^2025-02-21/)
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1', [stopLimit.id])).rows[0].status, 'EXECUTED')
  assert.equal(Number((await db.query('SELECT execution_price FROM trades WHERE order_id=$1', [stopLimit.id])).rows[0].execution_price), 100)
  await assert.rejects(service.advanceReplay(key(), { sessionId: mode }), { status: 409 })
  const stopKey = key()
  assert.equal(await service.stopReplay(stopKey, { sessionId: mode }), null)
  assert.equal(await service.stopReplay(stopKey, { sessionId: mode }), null)
  assert.equal(await service.getReplay(), null)
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1', [cancelledOnStop.id])).rows[0].status, 'CANCELLED')
  assert.equal(Number((await db.query('SELECT reserved_quantity FROM holdings')).rows[0].reserved_quantity), 0)
})

test('virtual deposits and withdrawals are neutral in replay session performance', integration, async (t) => {
  const { service, setTime } = await fixture(t)
  setTime('2025-02-21T12:00:00Z')
  const { sessionId } = await service.startReplay(key(), { stockId: 1, date: '2025-02-17' })
  await service.funds(sessionId, key(), { amount: '500' }, false)
  await service.advanceReplay(key(), { sessionId })
  assert.equal(Number((await summary(service, sessionId)).dailyProfitLoss), 0)
  await service.funds(sessionId, key(), { amount: '650' }, true)
  await service.advanceReplay(key(), { sessionId })
  const rows = await service.read(sessionId, (db, { wallet }) => performance(db, wallet.account_id))
  assert.deepEqual(rows.map((row) => Number(row.equity)), [1000, 1500, 850])
  assert.deepEqual(rows.map((row) => Number(row.performanceIndex)), [100, 100, 100])
  assert.deepEqual(rows.map((row) => Number(row.drawdownPercent)), [0, 0, 0])
})

test('REST scopes account data and Socket.IO invalidates only after commit', integration, async (t) => {
  const { db } = await fixture(t)
  const access = paperAccess({ enabled: true, host, origin })
  let io
  const service = createPaperService({ database: db, clock: () => new Date('2025-02-21T12:00:00Z'), notify: (mode, events) => events.forEach((event) => io.emit(event, { mode })) })
  const app = createApp({ database: db, host, origin, paper: service, access, mlServiceUrl: 'http://127.0.0.1:1' })
  const server = createServer(app)
  io = new Server(server, { allowRequest: (request, callback) => callback(null, access.permits(request)) })
  server.listen(0, host)
  await once(server, 'listening')
  const url = `http://${host}:${server.address().port}`
  const socket = connect(url, { transports: ['websocket'], extraHeaders: { origin }, reconnection: false })
  t.after(async () => { socket.disconnect(); await io.close() })
  await once(socket, 'connect')
  const update = once(socket, 'wallet:updated')
  const call = (path, options) => fetch(url + '/api' + path, options)
  assert.equal((await call('/wallet', { headers: { origin: 'http://example.test' } })).status, 404)
  assert.equal((await call('/wallet?accountId=99')).status, 400)
  assert.equal((await call('/wallet', { headers: { 'X-Replay-Session': '999' } })).status, 404)
  const funded = await call('/wallet/deposit', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key() }, body: '{"amount":"123.45"}',
  })
  assert.equal(funded.status, 200)
  assert.deepEqual(await update, [{ mode: market }])
  assert.equal(Number((await (await call('/wallet')).json()).availableFunds), 100123.45)
  for (const path of ['/wallet/transactions', '/orders', '/trades', '/portfolio/summary', '/portfolio/holdings',
    '/positions', '/portfolio/performance', '/notifications', '/replay']) assert.equal((await call(path)).status, 200, path)
  const started = await call('/replay/start', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key() }, body: '{"stockId":"1","date":"2025-02-17"}',
  })
  assert.equal(started.status, 201)
  const session = await started.json()
  const replayRead = (path) => call(path, { headers: { 'X-Replay-Session': session.sessionId } })
  const replayBars = await (await replayRead('/replay/stocks/AAA.NS')).json()
  assert.equal(replayBars.history.items.length, 1)
  assert.equal(Number(replayBars.quote.price), 100)
  const paperOrder = await service.place(session.sessionId, key(), input('BUY', 'MARKET', 1))
  assert.equal((await call('/orders/' + paperOrder.id)).status, 404)
  assert.equal((await replayRead('/orders/' + paperOrder.id)).status, 200)
  const matchingOrders = await (await replayRead('/orders?status=PENDING&q=aaa.ns')).json()
  assert.deepEqual(matchingOrders.items.map((order) => order.id), [paperOrder.id])
  assert.equal((await (await replayRead('/orders?status=EXECUTED')).json()).items.length, 0)
  assert.equal((await replayRead('/orders?status=INVALID')).status, 400)
})

test('Phase 6 scopes journal, preferences, snapshots and analytics in PostgreSQL', integration, async (t) => {
  const { db, service, events, mark, setTime } = await fixture(t)
  const access = paperAccess({ enabled: true, host, origin })
  const server = createServer(createApp({ database: db, host, origin, paper: service, access, rateMax: 200,
    mlServiceUrl: 'http://127.0.0.1:1' }))
  server.listen(0, host)
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = `http://${host}:${server.address().port}/api`
  const call = (path, { session, method = 'GET', body, requestKey = key(), foreign = false } = {}) => fetch(base + path, {
    method, headers: { ...(session ? { 'X-Replay-Session': session } : {}), ...(body ? {
      'Content-Type': 'application/json', 'Idempotency-Key': requestKey,
    } : {}), ...(foreign ? { origin: 'https://example.test' } : {}) }, body: body && JSON.stringify(body),
  })
  const json = async (path, opts) => {
    const response = await call(path, opts)
    assert.ok(response.ok, `${path} (${response.status}): ${response.ok ? '' : await response.text()}`)
    return response.json()
  }

  await db.query(`INSERT INTO market_indices(symbol,provider_symbol,index_name,exchange) VALUES ('NIFTY50','^NSEI','NIFTY 50','NSE')`)
  await db.query(`INSERT INTO market_index_prices(index_id,timestamp,candle_interval,open,high,low,close,volume,price_adjustment,data_source)
    VALUES (1,'2025-02-17','1d',100,102,99,100,0,'provider_ohlc','TEST FIXTURE'),
      (1,'2025-02-18','1d',100,107,97,105,0,'provider_ohlc','TEST FIXTURE')`)
  const buy = await place(service, input('BUY', 'MARKET', 2))
  const initial = await json('/portfolio/performance')
  assert.equal(Number(initial.items[0].equity), 999.8)
  assert.equal(Number(initial.items[0].available_cash), 799.8)
  assert.equal(initial.items[0].execution_mode, 'MARKET_DATA')
  await service.tick()
  const stable = events.length
  await service.tick()
  assert.equal(events.length, stable)
  const snapshotCounts = await db.query(`SELECT count(*) FILTER (WHERE event_id IS NOT NULL)::int AS events,
    count(*) FILTER (WHERE event_id IS NULL)::int AS sessions FROM portfolio_snapshots`)
  assert.deepEqual(snapshotCounts.rows[0], { events: 1, sessions: 1 })

  setTime('2025-02-18T12:00:00Z')
  await mark('2025-02-18', 110)
  await service.funds(market, key(), { amount: '150' }, false)
  const sell = await place(service, input('SELL', 'MARKET', 1))
  const sellTrade = await db.query('SELECT id FROM trades WHERE order_id=$1', [sell.id])
  const summary = await json('/portfolio/summary')
  assert.equal(Number(summary.equity), 1169.69)
  assert.equal(Number(summary.realizedProfitLoss), 9.79)
  assert.equal(Number(summary.unrealizedProfitLoss), 9.9)
  assert.equal(Number(summary.dailyProfitLoss), 19.89)
  const benchmark = await json('/portfolio/benchmark')
  assert.equal(benchmark.observations, 1)
  assert.equal(benchmark.benchmarkReturn, '5')
  assert.equal(benchmark.convention, 'price_return')
  const allocation = await json('/portfolio/allocation')
  assert.equal(allocation.sectors[0].sector, 'Test')
  assert.equal(allocation.sectors[0].allocationPercent, '100')
  const day = (await json('/analytics/trading-calendar?month=2025-02')).items[17]
  assert.deepEqual(day, { date: '2025-02-18', trades: 1, wins: 1, losses: 0, realizedProfitLoss: '9.79',
    activity: 'profitable', valuation: 'available' })
  assert.equal((await json('/analytics/trading-calendar?month=2025-02&date=2025-02-18')).items[0].order_id, sell.id)
  const trades = await json('/analytics/trade-performance')
  assert.equal(trades.items[0].holdingDays, '1')
  assert.equal((await json('/analytics/trading-summary')).winRate, '100')
  assert.equal((await json('/analytics/risk-metrics')).sharpe, null)
  assert.equal((await json('/portfolio/drawdown')).items.length, 2)
  assert.equal((await json('/analytics/profit-loss?limit=1')).total, 2)

  const requestKey = key()
  const entry = { orderId: sell.id, tradeId: sellTrade.rows[0].id, strategy: 'Breakout', notes: 'Line one\nLine two',
    emotionalState: 'Private observation', planFollowed: false, stopLoss: '97' }
  const created = await json('/journal', { method: 'POST', body: entry, requestKey })
  const retry = await json('/journal', { method: 'POST', body: entry, requestKey })
  assert.deepEqual(retry, created)
  assert.equal((await json('/journal?planFollowed=false&q=line')).items.length, 1)
  assert.equal((await json('/journal?strategy=Swing')).items.length, 0)
  assert.equal((await call('/journal', { method: 'POST', body: { ...entry, orderId: buy.id } })).status, 404)
  assert.equal((await call('/journal', { foreign: true })).status, 404)
  assert.equal((await call('/journal?accountId=2')).status, 400)
  const journalPath = '/journal/' + created.id
  const edited = await json(journalPath, { method: 'PATCH', body: { notes: null, actualResult: 'Partial profit' } })
  assert.equal(edited.notes, null)
  assert.equal((await json(journalPath)).actualResult, 'Partial profit')
  assert.equal((await db.query('SELECT response FROM paper_requests WHERE idempotency_key=$1', [requestKey])).rows[0].response.id, created.id)

  const preferencesPath = '/chart-preferences/AAA.NS'
  const overlays = { patterns: true, structure: false, hiddenFamilies: ['Wedges'] }
  await json(preferencesPath, { method: 'POST', body: { type: 'line', interval: '1d', range: 'all',
    indicators: [{ id: 'ema', parameters: { period: 5 } }], drawings: ['99.9'], horizon: 4, overlays } })
  assert.equal((await json(preferencesPath)).settings.drawings[0], '99.9')
  assert.deepEqual((await json(preferencesPath)).settings.overlays, overlays)
  const replay = await service.startReplay(key(), { stockId: 1, date: '2025-02-17' })
  const session = replay.sessionId
  assert.equal((await call(journalPath, { session })).status, 404)
  assert.equal((await json('/journal', { session })).items.length, 0)
  assert.equal((await json('/analytics/trading-summary', { session })).totalExecutedTrades, 0)
  assert.equal((await json('/portfolio/performance', { session })).items[0].execution_mode, 'REPLAY')
  assert.equal((await json(preferencesPath, { session })).settings, null)
  const replayCaps = await json('/replay/stocks/AAA.NS/timeframe-capabilities', { session })
  assert.equal(replayCaps.asOfDate, '2025-02-17')
  const deleted = await call(journalPath, { method: 'DELETE', body: {} })
  assert.equal(deleted.status, 204)
  assert.equal((await call(journalPath)).status, 404)
  assert.equal((await db.query('SELECT count(*)::int AS count FROM behavioral_features')).rows[0].count, 0)
})
