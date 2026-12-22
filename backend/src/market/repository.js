import { missing } from '../http.js'
import { observation } from './quality.js'
import { historyOptions } from './validation.js'
import { candleInputs, historyView } from './chartHistory.js'

export const STOCK_OBSERVATION = `s.id::text, s.provider_symbol AS symbol, s.symbol AS ticker,
  s.provider_symbol AS "providerSymbol", s.company_name AS name, s.exchange, s.sector, s.industry, s.currency,
  q.last_price::float8 AS price, q.previous_close::float8 AS "previousClose",
  q.price_change::float8 AS "priceChange", q.change_percent::float8 AS "changePercent",
  q.volume::float8 AS volume, q.quote_timestamp AS "observedAt", q.fetched_at AS "fetchedAt", q.data_source AS source`

const INDEX_OBSERVATION = `symbol, provider_symbol AS "providerSymbol", index_name AS name, exchange,
  'INR' AS currency, latest_value::float8 AS price, previous_close::float8 AS "previousClose",
  change_percent::float8 AS "changePercent", quote_timestamp AS "observedAt", fetched_at AS "fetchedAt", data_source AS source`

export async function listStocks(db, options, includeIntraday = false) {
  const pattern = options.search?.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_')
  const intraday = includeIntraday ? `LEFT JOIN LATERAL (
      SELECT json_build_object('price', c.close::float8, 'observedAt', c.end_at, 'fetchedAt', c.available_at,
        'source', c.source, 'delayMinutes', CASE WHEN p.exchange = 'BSE' THEN 15 END) AS intraday
      FROM ml_imported_candles c WHERE c.stock_id=p.id::bigint AND c.candle_interval='5m'
        AND c.source='Yahoo Finance (yfinance)' AND c.price_adjustment='provider_ohlc' AND c.available_at<=now()
      ORDER BY c.timestamp DESC LIMIT 1
    ) recent ON true` : ''
  const { rows: [row] } = await db.query(`
    WITH matches AS (
      SELECT ${STOCK_OBSERVATION} FROM stocks s LEFT JOIN stock_quotes q ON q.stock_id = s.id
      WHERE s.is_active AND ($1::text IS NULL OR s.exchange = $1) AND ($2::text IS NULL OR s.sector = $2)
        AND ($3::text IS NULL OR s.provider_symbol ILIKE $3 ESCAPE '!' OR s.company_name ILIKE $3 ESCAPE '!')
    ), paginated AS (
      SELECT * FROM matches ORDER BY ${options.sort} ${options.order} NULLS LAST, symbol, id LIMIT $4 OFFSET $5
    ), listing AS (
      SELECT p.*${includeIntraday ? ', recent.intraday' : ''} FROM paginated p ${intraday}
    )
    SELECT (SELECT count(*)::integer FROM matches) AS total,
           (SELECT json_agg(listing ORDER BY ${options.sort} ${options.order} NULLS LAST, symbol, id) FROM listing) AS items,
           (SELECT array_agg(DISTINCT sector ORDER BY sector) FROM stocks WHERE is_active) AS sectors,
           (SELECT array_agg(DISTINCT exchange ORDER BY exchange) FROM stocks WHERE is_active) AS exchanges
  `, [options.exchange, options.sector, pattern === undefined ? null : `%${pattern}%`,
    options.limit, (options.page - 1) * options.limit])
  return {
    items: (row.items ?? []).map((item) => observation({ ...item, id: String(item.id) })),
    total: row.total, limit: options.limit, page: options.page,
    filters: { sectors: row.sectors ?? [], exchanges: row.exchanges ?? [] },
  }
}

export async function findStock(db, symbol, companyOnly = false, research = false) {
  const listed = research ? `(s.is_active OR EXISTS (SELECT 1 FROM ml_imported_candles c
    WHERE c.stock_id=s.id AND c.available_at<=now() AND c.volume>0))` : 's.is_active'
  const { rows: [row] } = await db.query(`
    SELECT ${STOCK_OBSERVATION},
           p.open::float8, p.high::float8, p.low::float8, p.close::float8, p.price_adjustment AS "priceAdjustment"
    FROM stocks s LEFT JOIN stock_quotes q ON q.stock_id = s.id
    LEFT JOIN stock_prices p ON p.stock_id = s.id AND p.timestamp = q.quote_timestamp AND p.candle_interval = '1d'
    WHERE ${listed} AND (s.provider_symbol = $1 OR s.symbol = $1)
    ORDER BY (s.provider_symbol = $1) DESC, (s.exchange = 'NSE') DESC, s.exchange, s.id LIMIT 1
  `, [symbol])
  if (!row) throw missing('Stock symbol is not available in the validated catalog.')
  if (companyOnly) {
    const { id, ticker, providerSymbol, name, exchange, sector, industry, currency } = row
    return { id, symbol: row.symbol, ticker, providerSymbol, name, exchange, sector, industry, currency }
  }
  return observation(row)
}

export async function listIndices(db) {
  const result = await db.query(`SELECT ${INDEX_OBSERVATION} FROM market_indices
    ORDER BY (symbol = 'NIFTY50') DESC, symbol`)
  return result.rows.map(observation)
}

export async function findIndex(db, symbol) {
  const { rows: [row] } = await db.query(`SELECT id, ${INDEX_OBSERVATION} FROM market_indices
    WHERE symbol = $1 OR provider_symbol = $1 ORDER BY (symbol = $1) DESC LIMIT 1`, [symbol])
  if (!row) throw missing('Unknown market index.')
  return observation(row)
}

export async function history(db, entity, options, kind, research = false) {
  const inputs = await candleInputs(db, entity, kind, { needCalendar: options.interval !== '1d' || research, research })
  return historyView(inputs, entity, options)
}

export async function rankings(db, kind, limit) {
  const sorts = { gainers: 'q.change_percent DESC', losers: 'q.change_percent ASC', active: 'q.volume DESC' }
  const conditions = {
    gainers: 'q.change_percent > 0 AND q.previous_timestamp = snapshot.previous_session',
    losers: 'q.change_percent < 0 AND q.previous_timestamp = snapshot.previous_session',
    active: 'q.volume > 0',
  }
  const { rows } = await db.query(`
    WITH snapshot AS (
      SELECT q.quote_timestamp AS session, q.data_source AS source, max(q.previous_timestamp) AS previous_session
      FROM stock_quotes q JOIN stocks s ON s.id = q.stock_id AND s.is_active AND s.exchange = 'NSE'
      GROUP BY q.quote_timestamp, q.data_source ORDER BY q.quote_timestamp DESC, count(*) DESC, q.data_source LIMIT 1
    )
    SELECT ${STOCK_OBSERVATION} FROM snapshot JOIN stock_quotes q
      ON q.quote_timestamp = snapshot.session AND q.data_source = snapshot.source
    JOIN stocks s ON s.id = q.stock_id AND s.is_active AND s.exchange = 'NSE'
    WHERE ${conditions[kind]} ORDER BY ${sorts[kind]}, s.symbol LIMIT $1
  `, [limit])
  return rows.map(observation)
}

export async function marketDataStatus(db) {
  const { rows: [row] } = await db.query(`
    SELECT (
      SELECT row_to_json(latest) FROM (
        SELECT observed AS "observedAt", fetched AS "fetchedAt", "dataSource" AS source FROM (
          SELECT quote_timestamp AS observed, fetched_at AS fetched, data_source AS "dataSource" FROM stock_quotes
          UNION ALL SELECT quote_timestamp, fetched_at, data_source FROM market_indices
        ) observations WHERE observed IS NOT NULL ORDER BY observed DESC, fetched DESC LIMIT 1
      ) latest
    ) AS latest, (
      SELECT status FROM market_sync_logs WHERE completed_at IS NOT NULL ORDER BY id DESC LIMIT 1
    ) AS "syncStatus"
  `)
  const latest = row.latest ? observation(row.latest) : null
  const providerStatus = row.syncStatus === 'failed' ? 'unavailable'
    : row.syncStatus === 'partial' ? 'partial' : latest ? 'available' : 'not_synced'
  return { latest, providerStatus }
}

export async function overview(db, status) {
  const [indices, gainers, losers, active, dataStatus] = await Promise.all([
    listIndices(db), rankings(db, 'gainers', 5), rankings(db, 'losers', 5),
    rankings(db, 'active', 5), marketDataStatus(db),
  ])
  const primary = indices.find((item) => item.symbol === 'NIFTY50' && item.observedAt)
    ?? indices.find((item) => item.observedAt)
  const chart = primary ? await history(db, await findIndex(db, primary.symbol), historyOptions({ limit: '90' }), 'index') : null
  return { marketStatus: status.label, session: status, indices, gainers, losers, active, chart, ...dataStatus }
}
