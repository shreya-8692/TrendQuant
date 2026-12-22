import { Router } from 'express'
import { checkQuery, HttpError, integer, invalid, missing, requireDatabase, text } from '../http.js'
import { observation } from './quality.js'
import { STOCK_OBSERVATION } from './repository.js'

const accountKey = 'development'
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function localOrigin(origin) {
  try {
    const url = new URL(origin)
    return ['http:', 'https:'].includes(url.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.origin === origin
  } catch {
    return false
  }
}

function bodyField(request, name) {
  if (!request.is('application/json') || !request.body || Object.keys(request.body).length !== 1) {
    throw invalid(`Provide a JSON body with ${name}.`)
  }
  return request.body[name]
}

export function watchlistRoutes(database, { enabled, host, origin }) {
  const router = Router()
  const db = () => requireDatabase(database)
  const local = enabled && (LOOPBACK.has(host) || host === 'localhost') && localOrigin(origin)

  router.use('/watchlists', (request, _response, next) => {
    const requestOrigin = request.get('origin')
    const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(request.get('host') ?? '')
    if (!local || !localHost || !LOOPBACK.has(request.socket.remoteAddress) ||
      (requestOrigin && requestOrigin !== origin) || request.get('forwarded') ||
      request.get('x-forwarded-for') || request.get('x-forwarded-host')) {
      throw missing('Development watchlists are unavailable.')
    }
    checkQuery(request.query, [])
    next()
  })

  router.get('/watchlists', async (_request, response) => {
    const { rows } = await db().query(`
      SELECT w.id, w.name, w.created_at AS "createdAt" FROM watchlists w
      JOIN paper_accounts a ON a.id = w.account_id WHERE a.account_key = $1 ORDER BY w.id
    `, [accountKey])
    response.json({ items: rows })
  })
  router.post('/watchlists', async (request, response) => {
    const name = text(bodyField(request, 'name'), 'watchlist name', 60)
    const { rows: [account] } = await db().query('SELECT id FROM paper_accounts WHERE account_key = $1', [accountKey])
    if (!account) throw missing('Development account is not seeded.')
    const { rows: [watchlist] } = await db().query(`
      INSERT INTO watchlists (account_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING
      RETURNING id, name, created_at AS "createdAt"
    `, [account.id, name])
    if (!watchlist) throw new HttpError(409, 'watchlist_exists', 'A watchlist with this name already exists.')
    response.status(201).json(watchlist)
  })
  router.get('/watchlists/:id/items', async (request, response) => {
    const id = integer(request.params.id, 'watchlist ID')
    const { rows: [result] } = await db().query(`
      SELECT w.id, (
        SELECT json_agg(items ORDER BY "savedAt", id) FROM (
          SELECT ${STOCK_OBSERVATION}, wi.created_at AS "savedAt"
          FROM watchlist_items wi JOIN stocks s ON s.id = wi.stock_id
          LEFT JOIN stock_quotes q ON q.stock_id = s.id WHERE wi.watchlist_id = w.id
        ) items
      ) items
      FROM watchlists w JOIN paper_accounts a ON a.id = w.account_id WHERE w.id = $1 AND a.account_key = $2
    `, [id, accountKey])
    if (!result) throw missing('Watchlist was not found.')
    response.json({ items: (result.items ?? []).map(observation) })
  })
  router.post('/watchlists/:id/items', async (request, response) => {
    const id = integer(request.params.id, 'watchlist ID')
    const stockId = integer(bodyField(request, 'stockId'), 'stock ID')
    const { rows: [result] } = await db().query(`
      WITH owned AS (
        SELECT w.id FROM watchlists w JOIN paper_accounts a ON a.id = w.account_id
        WHERE w.id = $1 AND a.account_key = $2
      ), stock AS (SELECT id FROM stocks WHERE id = $3 AND is_active),
      added AS (
        INSERT INTO watchlist_items (watchlist_id, stock_id) SELECT owned.id, stock.id FROM owned CROSS JOIN stock
        ON CONFLICT DO NOTHING RETURNING id
      )
      SELECT EXISTS (SELECT FROM owned) AS owned, EXISTS (SELECT FROM stock) AS stock,
             EXISTS (SELECT FROM added) AS added
    `, [id, accountKey, stockId])
    if (!result.owned || !result.stock) throw missing('Watchlist or stock was not found.')
    response.status(result.added ? 201 : 200).json({ saved: true })
  })
  router.delete('/watchlists/:id/items/:stockId', async (request, response) => {
    const id = integer(request.params.id, 'watchlist ID')
    const stockId = integer(request.params.stockId, 'stock ID')
    const { rows: [result] } = await db().query(`
      WITH owned AS (
        SELECT w.id FROM watchlists w JOIN paper_accounts a ON a.id = w.account_id
        WHERE w.id = $1 AND a.account_key = $2
      ), removed AS (
        DELETE FROM watchlist_items wi USING owned WHERE wi.watchlist_id = owned.id AND wi.stock_id = $3
      )
      SELECT EXISTS (SELECT FROM owned) AS owned
    `, [id, accountKey, stockId])
    if (!result.owned) throw missing('Watchlist was not found.')
    response.sendStatus(204)
  })
  return router
}
