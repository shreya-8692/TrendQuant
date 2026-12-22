import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { paperAccess } from './paper/access.js'
import { createPaperService } from './paper/service.js'
import { createApp } from './app.js'
import { createDatabase } from './db.js'

const {
  HOST = '127.0.0.1',
  PORT = '4300',
  FRONTEND_ORIGIN = 'http://localhost:5173',
  ML_SERVICE_URL = 'http://127.0.0.1:8000',
  DATABASE_URL,
  DEV_WATCHLISTS = 'false',
  DEV_PAPER_TRADING = 'false',
  DEV_INTELLIGENCE = 'false',
  INTELLIGENCE_TOKEN,
  PAPER_INITIAL_BALANCE = '100000',
  MARKET_HOLIDAYS,
  MARKET_TRADING_DAYS,
  API_RATE_LIMIT = '240',
  NODE_ENV,
} = process.env

const rateMax = Number(API_RATE_LIMIT)
if (!Number.isSafeInteger(rateMax) || rateMax < 1) throw new Error('API_RATE_LIMIT must be a positive integer.')
const database = createDatabase(DATABASE_URL)
const access = paperAccess({ enabled: DEV_PAPER_TRADING === 'true' && NODE_ENV !== 'production', host: HOST, origin: FRONTEND_ORIGIN })
let io
const paper = access.active ? createPaperService({
  database, initialBalance: PAPER_INITIAL_BALANCE, calendar: { holidays: MARKET_HOLIDAYS, tradingDays: MARKET_TRADING_DAYS },
  notify: (mode, events) => events.forEach((event) => io?.emit(event, { mode })),
}) : null
const intelligence = { token: INTELLIGENCE_TOKEN,
  access: paperAccess({ enabled: DEV_INTELLIGENCE === 'true' && NODE_ENV !== 'production', host: HOST, origin: FRONTEND_ORIGIN }) }
const app = createApp({ database, mlServiceUrl: ML_SERVICE_URL, origin: FRONTEND_ORIGIN,
  paper, access, intelligence, host: HOST, localWatchlists: DEV_WATCHLISTS === 'true' && NODE_ENV !== 'production', rateMax })

const server = createServer(app)
if (access.active) {
  io = new Server(server, {
    cors: { origin: FRONTEND_ORIGIN },
    allowRequest: (request, callback) => callback(null, access.permits(request)),
  })
}
let working = false
let evaluationFailure
const timer = paper && database ? setInterval(async () => {
  if (working) return
  working = true
  try {
    await paper.tick()
    if (evaluationFailure) console.info('Paper order evaluation recovered.')
    evaluationFailure = undefined
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{4,30}$/.test(error.code) ? error.code : 'UNKNOWN'
    if (evaluationFailure !== code) {
      const hint = code === 'ENOENT' ? ' Check that PostgreSQL is running on the configured socket.'
        : code === '42P01' || code === '42703' ? ' Apply the latest PostgreSQL migrations.' : ''
      console.error(`Paper order evaluation failed (${code}).${hint}`)
    }
    evaluationFailure = code
  } finally {
    working = false
  }
}, 30_000).unref() : null
server.once('error', (error) => {
  clearInterval(timer)
  if (error.code === 'EADDRINUSE') {
    console.error(`TrendQuant API cannot start because ${HOST}:${PORT} is already in use.`)
  } else {
    console.error('TrendQuant API could not bind to the configured address.')
  }
  process.exitCode = 1
  database?.end().catch(() => console.error('PostgreSQL pool shutdown failed.'))
})
server.listen(Number(PORT), HOST, () => {
  console.log('TrendQuant API listening on', server.address())
})
server.requestTimeout = 15_000
server.headersTimeout = 10_000

function shutdown() {
  clearInterval(timer)
  const close = io ? (callback) => io.close(callback) : (callback) => server.close(callback)
  close(async () => {
    try {
      await database?.end()
    } catch {
      console.error('PostgreSQL pool shutdown failed.')
      process.exitCode = 1
    }
  })
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
