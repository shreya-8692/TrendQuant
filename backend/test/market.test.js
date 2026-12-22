import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import pg from 'pg'
import { createApp } from '../src/app.js'
import { checkDatabase } from '../src/db.js'
import { migrate } from '../src/migrate.js'
import { dataQuality, sessionStatus } from '../src/market/quality.js'
import { historyOptions, listingOptions } from '../src/market/validation.js'

test('validates list and daily history options', () => {
  assert.equal(listingOptions({ q: 'RELIANCE', limit: '12' }, true).search, 'RELIANCE')
  assert.throws(() => listingOptions({ sort: 'constructor' }), { status: 400 })
  assert.throws(() => listingOptions({ page: ['1', '2'] }), { status: 400 })
  assert.throws(() => listingOptions({}, true), { status: 400 })
  assert.throws(() => historyOptions({ interval: '15m' }), { status: 400 })
  assert.throws(() => historyOptions({ from: '2025-02-29' }), { status: 400 })
  assert.throws(() => historyOptions({ from: '2025-02-15', to: '2025-02-14' }), { status: 400 })
  assert.equal(historyOptions({ range: '1w', to: '2025-02-14' }).from, '2025-02-08T00:00:00.000Z')
})

test('labels stale data and unknown, closed, and authoritative open sessions in Kolkata', () => {
  const now = Date.parse('2025-02-17T05:00:00Z')
  assert.equal(dataQuality(null, null, now), 'unavailable')
  assert.equal(dataQuality('2025-02-14', '2025-02-17', now), 'last_available')
  assert.equal(dataQuality('2025-02-14', '2025-02-14', now), 'stale')
  assert.equal(dataQuality('2025-02-10', '2025-02-17', now), 'stale')
  assert.equal(sessionStatus(new Date(now)).state, 'unknown')
  assert.equal(sessionStatus(new Date(now), '2025-02-17').state, 'closed')
  assert.equal(sessionStatus(new Date(now), '', '2025-02-17').state, 'open')
  assert.equal(sessionStatus(new Date('2025-02-16T20:00:00+05:30')).state, 'closed')
})

async function serve(t, database, overrides = {}) {
  const app = createApp({ database, host: '127.0.0.1', origin: 'http://localhost:5173',
    mlServiceUrl: 'http://127.0.0.1:1', localWatchlists: true, ...overrides })
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener))
  })
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))
  return async (path, init) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, init)
    return [response.status, response.status === 204 ? null : await response.json()]
  }
}

test('uses safe errors and rate limits, preserving liveness without dependencies', async (t) => {
  const get = await serve(t, null, { rateMax: 6 })
  const [health, report] = await get('/health')
  assert.equal(health, 200)
  assert.equal(report.dependencies.postgresql, 'not_configured')
  assert.equal((await get('/health/dependencies'))[0], 503)
  assert.deepEqual((await get('/stocks'))[1].error, {
    code: 'database_unavailable', message: 'Market database is unavailable.',
  })
  assert.equal((await get('/stocks?sort=price;DROP'))[0], 400)
  assert.equal((await get('/stocks/%ZZ'))[0], 400)
  assert.equal((await get('/unknown'))[0], 404)
  assert.equal((await get('/market/status'))[0], 429)
})

test('reports an absent PostgreSQL Unix socket as database unavailable', { skip: process.platform === 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tq-pg-'))
  const database = new pg.Pool({ host: directory, port: 5432, connectionTimeoutMillis: 1000 })
  t.after(async () => {
    await database.end()
    await rm(directory, { recursive: true, force: true })
  })
  const get = await serve(t, database)
  assert.deepEqual(await get('/stocks'), [503, {
    error: { code: 'database_unavailable', message: 'Market database is unavailable.' },
  }])
})

function post(body) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

test('PostgreSQL migrations, listings, ranking sessions, history and scoped watchlists', {
  skip: !process.env.TEST_DATABASE_URL,
}, async (t) => {
  const connectionString = process.env.TEST_DATABASE_URL
  const schema = `tq_test_${randomBytes(8).toString('hex')}`
  const admin = new pg.Pool({ connectionString })
  await admin.query(`CREATE SCHEMA ${schema}`)
  const db = new pg.Pool({ connectionString, options: `-c search_path=${schema} -c timezone=UTC` })
  t.after(async () => {
    await db.end()
    await admin.query(`DROP SCHEMA ${schema} CASCADE`)
    await admin.end()
  })

  assert.equal(await checkDatabase(db), 'ok')
  await Promise.all([migrate(db), migrate(db)])
  const migrations = await readdir(new URL('../../database/migrations/', import.meta.url))
  const expected = migrations.filter((name) => /^\d+_.*\.sql$/.test(name)).sort()
  const { rows: applied } = await db.query('SELECT name FROM schema_migrations ORDER BY name')
  assert.deepEqual(applied.map(({ name }) => name), expected)
  const seed = await readFile(new URL('../../database/seeds/development.sql', import.meta.url), 'utf8')
  await db.query(seed)
  await db.query(seed)
  await db.query(`
    INSERT INTO stocks (symbol,provider_symbol,company_name,exchange,sector,industry,currency,is_active)
    VALUES ('AAA','AAA.NS','Fixture Alpha','NSE','Energy','Fixture','INR',true),
           ('BBB','BBB.NS','Fixture Bravo','NSE','Energy','Fixture','INR',true),
           ('CCC','CCC.NS','Fixture Charlie','NSE','Technology','Fixture','INR',true),
           ('DDD','DDD.BO','Fixture Delta','BSE','Technology','Fixture','INR',true),
           ('EEE','EEE.NS','Fixture Echo','NSE','Technology','Fixture','INR',false);
    INSERT INTO stock_quotes (stock_id,last_price,previous_close,previous_timestamp,price_change,change_percent,
        volume,quote_timestamp,fetched_at,data_source)
    VALUES (1,110,100,'2025-02-13',10,10,100,'2025-02-14',now(),'TEST FIXTURE'),
           (2,90,100,'2025-02-13',-10,-10,200,'2025-02-14',now(),'TEST FIXTURE'),
           (3,300,100,'2025-02-12',200,200,999,'2025-02-13',now(),'TEST FIXTURE'),
           (4,900,100,'2025-02-13',800,800,9999,'2025-02-14',now(),'TEST FIXTURE'),
           (5,900,100,'2025-02-13',800,800,9999,'2025-02-14',now(),'TEST FIXTURE');
    INSERT INTO stock_prices (stock_id,timestamp,candle_interval,open,high,low,close,volume,price_adjustment,data_source)
    VALUES (1,'2025-02-14','1d',100,112,95,110,100,'provider_ohlc','TEST FIXTURE');
    INSERT INTO market_indices (symbol,provider_symbol,index_name,exchange) VALUES ('NIFTY50','^NSEI','Fixture Index','NSE');
    WITH a AS (INSERT INTO paper_accounts (account_key) VALUES ('fixture-other') RETURNING id)
    INSERT INTO watchlists (account_id, name) SELECT id, 'Other' FROM a;
  `)
  await assert.rejects(db.query(`
    INSERT INTO stock_prices (stock_id,timestamp,candle_interval,open,high,low,close,volume,price_adjustment,data_source)
    VALUES (1,'2025-02-15','1d',100,94,95,110,100,'provider_ohlc','TEST FIXTURE')
  `), { code: '23514' })
  const get = await serve(t, db)
  const [listStatus, listing] = await get('/stocks?exchange=NSE&sector=Energy&sort=price&limit=1&page=2')
  assert.equal(listStatus, 200)
  assert.equal(listing.total, 2)
  assert.deepEqual(listing.items.map(({ symbol }) => symbol), ['BBB.NS'])
  assert.deepEqual(listing.filters.exchanges, ['BSE', 'NSE'])
  assert.equal((await get('/stocks/search?q=Alpha'))[1].items[0].symbol, 'AAA.NS')
  assert.equal((await get('/stocks/search?q=%25'))[1].total, 0)
  assert.equal((await get('/stocks?search=%27%3B--'))[1].total, 0)
  assert.equal((await get('/stocks/EEE.NS'))[0], 404)
  assert.equal((await get('/stocks/AAA/company'))[1].ticker, 'AAA')
  assert.equal((await get('/stocks/AAA/quote'))[1].previousClose, 100)
  assert.equal((await get('/stocks/AAA/history?from=2025-02-14&to=2025-02-14'))[1].items[0].close, 110)
  assert.equal((await get('/stocks/AAA/history?to=2025-02-13'))[1].items.length, 0)
  assert.equal((await get('/market/indices/%5ENSEI/history'))[1].items.length, 0)
  assert.equal((await get('/market/indices'))[1].items[0].quality, 'unavailable')
  assert.deepEqual((await get('/market/gainers'))[1].items.map(({ symbol }) => symbol), ['AAA.NS'])
  assert.deepEqual((await get('/market/losers'))[1].items.map(({ symbol }) => symbol), ['BBB.NS'])
  assert.deepEqual((await get('/market/most-active'))[1].items.map(({ symbol }) => symbol), ['BBB.NS', 'AAA.NS'])
  assert.equal((await get('/market/overview'))[1].latest.quality, 'stale')
  const { items: [{ id }] } = (await get('/watchlists'))[1]
  const { rows: [other] } = await db.query("SELECT id FROM watchlists WHERE name = 'Other'")
  assert.equal((await get(`/watchlists/${other.id}/items`))[0], 404)
  assert.equal((await get(`/watchlists/${other.id}/items`, post({ stockId: '1' })))[0], 404)
  assert.equal((await get('/watchlists', { headers: { Origin: 'https://example.test' } }))[0], 404)
  assert.equal((await get('/watchlists', { headers: { 'X-Forwarded-For': '203.0.113.1' } }))[0], 404)
  assert.equal((await get('/watchlists', post({ name: 'Fixture watchlist' })))[0], 201)
  assert.equal((await get('/watchlists', post({ name: 'Fixture watchlist' })))[0], 409)
  const saved = `/watchlists/${id}/items`
  assert.equal((await get(saved, post({ stockId: '1' })))[0], 201)
  assert.equal((await get(saved, post({ stockId: '1' })))[0], 200)
  assert.equal((await get(saved))[1].items.length, 1)
  assert.equal((await get(`${saved}/1`, { method: 'DELETE' }))[0], 204)
  assert.equal((await get(saved))[1].items.length, 0)
})

test('Phase 6 migrates existing snapshots and marks without replacing old records', {
  skip: !process.env.TEST_DATABASE_URL,
}, async (t) => {
  const connectionString = process.env.TEST_DATABASE_URL
  const schema = `tq_upgrade_${randomBytes(8).toString('hex')}`
  const admin = new pg.Pool({ connectionString })
  await admin.query(`CREATE SCHEMA ${schema}`)
  const db = new pg.Pool({ connectionString, options: `-c search_path=${schema} -c timezone=UTC` })
  t.after(async () => {
    await db.end()
    await admin.query(`DROP SCHEMA ${schema} CASCADE`)
    await admin.end()
  })
  await db.query(`CREATE TABLE schema_migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
  )`)
  for (const file of ['001_market.sql', '002_watchlists.sql', '003_paper_brokerage.sql']) {
    const sql = await readFile(new URL('../../database/migrations/' + file, import.meta.url), 'utf8')
    await db.query(sql)
    await db.query('INSERT INTO schema_migrations(name,checksum) VALUES ($1,$2)',
      [file, createHash('sha256').update(sql).digest('hex')])
  }
  await db.query(`INSERT INTO paper_accounts(account_key) VALUES ('development'),('replay:fixture');
    INSERT INTO stocks(symbol,provider_symbol,company_name,exchange,sector,industry,currency)
      VALUES ('AAA','AAA.NS','Fixture','NSE','Fixture','Fixture','INR');
    INSERT INTO stock_prices(stock_id,timestamp,candle_interval,open,high,low,close,volume,price_adjustment,data_source)
      VALUES (1,'2025-02-17','1d',100,105,98,102,100,'provider_ohlc','FIXTURE');
    INSERT INTO replay_sessions(account_id,stock_id,market_time) VALUES(2,1,'2025-02-17');
    INSERT INTO portfolio_snapshots(account_id,market_time,equity,cash,holdings_value,realized_pnl,unrealized_pnl,net_contributions)
      VALUES (1,'2025-02-17',1000,700,300,0,20,980),(2,'2025-02-17',1500,1500,0,0,0,1500)`)
  await migrate(db)
  const { rows } = await db.query(`SELECT id,equity::text,available_cash,execution_mode,valuation_status,
    captured_at=created_at AS original_capture FROM portfolio_snapshots ORDER BY id`)
  assert.deepEqual(rows, [
    { id: '1', equity: '1000.00000000', available_cash: null, execution_mode: 'MARKET_DATA', valuation_status: 'available', original_capture: true },
    { id: '2', equity: '1500.00000000', available_cash: null, execution_mode: 'REPLAY', valuation_status: 'available', original_capture: true },
  ])
  const { rows: [before] } = await db.query('SELECT available_at::text, close::text FROM stock_prices')
  const { rows: [same] } = await db.query('UPDATE stock_prices SET close=102 RETURNING available_at::text, close::text')
  const { rows: [revision] } = await db.query('UPDATE stock_prices SET close=103 RETURNING available_at::text, close::text')
  assert.deepEqual(same, before)
  assert.equal(revision.close, '103.00000000')
  assert.ok(revision.available_at > before.available_at)
})
