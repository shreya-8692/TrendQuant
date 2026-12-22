import { createHash } from 'node:crypto'
import { integer, invalid, missing, text } from '../http.js'
import { first } from './execution.js'
import { amount, object } from './policy.js'

const fields = {
  orderId: 'order_id', tradeId: 'trade_id', reason: 'reason', strategy: 'strategy', expectedEntry: 'expected_entry',
  expectedExit: 'expected_exit', stopLoss: 'stop_loss', target: 'target', actualResult: 'actual_result',
  planFollowed: 'plan_followed', emotionalState: 'emotional_state', notes: 'notes',
}
const lengths = { reason: 500, strategy: 100, actualResult: 500, emotionalState: 120, notes: 3000 }
const projection = Object.entries(fields).map(([key, field]) => `j.${field} AS "${key}"`).join(',')
const select = `SELECT j.id,${projection},j.created_at AS "createdAt",j.updated_at AS "updatedAt",
  s.provider_symbol AS symbol,o.side,o.status,t.realized_pnl AS "realizedProfitLoss"
  FROM trading_journals j JOIN orders o ON o.id=j.order_id JOIN stocks s ON s.id=o.stock_id
  LEFT JOIN trades t ON t.order_id=o.id`

function values(body, create) {
  const keys = create ? Object.keys(fields) : Object.keys(fields).filter((field) => field !== 'orderId')
  object(body, keys)
  if (!Object.keys(body).length || create && body.orderId == null) throw invalid('Select a paper order and provide entry fields.')
  return Object.fromEntries(Object.entries(body).map(([key, value]) => {
    if (key === 'orderId' || key === 'tradeId' && value != null) value = integer(value, key)
    else if (value == null || value === '') value = null
    else if (key === 'planFollowed') {
      if (typeof value !== 'boolean') throw invalid('Select whether the plan was followed.')
    } else if (lengths[key]) {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > lengths[key] ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw invalid(`Invalid ${key}.`)
      value = value.trim()
    } else value = amount(value, key)
    return [fields[key], value]
  }))
}

export async function journalEntry(db, account, id) {
  const row = await first(db, select + ' WHERE j.account_id=$1 AND j.id=$2', [account, id])
  if (!row) throw missing('Journal entry was not found.')
  return row
}

export async function journalList(db, account, query, { from, to }) {
  const limit = integer(query.limit ?? 30, 'limit', 200)
  const before = query.before == null ? null : integer(query.before, 'before')
  const q = query.q == null ? null : text(query.q, 'search', 100)
  const strategy = query.strategy == null ? null : text(query.strategy, 'strategy', 100)
  if (query.planFollowed != null && !['true', 'false'].includes(query.planFollowed)) throw invalid('Invalid plan filter.')
  const { rows } = await db.query(select + ` WHERE j.account_id=$1 AND ($2::bigint IS NULL OR j.id<$2)
    AND ($3::text IS NULL OR strpos(lower(concat_ws(' ',j.reason,j.strategy,j.actual_result,j.notes,s.provider_symbol)),lower($3))>0)
    AND ($4::text IS NULL OR lower(j.strategy)=lower($4))
    AND ($5::boolean IS NULL OR j.plan_followed=$5)
    AND ($6::date IS NULL OR (j.created_at AT TIME ZONE 'Asia/Kolkata')::date >= $6)
    AND ($7::date IS NULL OR (j.created_at AT TIME ZONE 'Asia/Kolkata')::date <= $7)
    ORDER BY j.id DESC LIMIT $8`, [account, before, q, strategy, query.planFollowed ?? null, from?.toISOString().slice(0, 10), to?.toISOString().slice(0, 10), limit + 1])
  const items = rows.slice(0, limit)
  return { items, nextBefore: rows.length > limit ? items.at(-1).id : null }
}

export function journalWrite(service, mode, key, id, body, method) {
  const changes = method === 'DELETE' ? object(body, []) : values(body, method === 'POST')
  const signature = createHash('sha256').update(JSON.stringify(['journal', method, id, Object.entries(changes).sort()])).digest('hex')
  const receipt = {
    store: (row) => row && { id: row.id },
    restore: async (db, account, result) => result &&
      (await first(db, select + ' WHERE j.account_id=$1 AND j.id=$2', [account, result.id]) ?? result),
  }
  return service.mutate(mode, key, signature, async (db, { wallet }) => {
    const account = wallet.account_id
    if (method === 'DELETE') {
      if (!(await db.query('DELETE FROM trading_journals WHERE account_id=$1 AND id=$2', [account, id])).rowCount) {
        throw missing('Journal entry was not found.')
      }
      return { data: null, events: ['journal:updated'] }
    }
    const existing = method === 'PATCH' ? await journalEntry(db, account, id) : null
    const orderId = existing?.orderId ?? changes.order_id
    const order = await first(db, 'SELECT id FROM orders WHERE account_id=$1 AND id=$2', [account, orderId])
    if (!order) throw missing('Paper order was not found.')
    if (changes.trade_id != null && !await first(db, 'SELECT id FROM trades WHERE account_id=$1 AND order_id=$2 AND id=$3',
      [account, orderId, changes.trade_id])) throw missing('Executed trade was not found for this order.')
    const entries = Object.entries(changes)
    if (method === 'POST') {
      const inserted = await first(db, `INSERT INTO trading_journals(account_id,${entries.map(([field]) => field).join(',')})
        VALUES($1,${entries.map((_, index) => '$' + (index + 2)).join(',')}) RETURNING id`, [account, ...entries.map(([, value]) => value)])
      id = inserted.id
    } else {
      await db.query(`UPDATE trading_journals SET ${entries.map(([field], index) => `${field}=$${index + 3}`).join(',')},
        updated_at=now() WHERE account_id=$1 AND id=$2`, [account, id, ...entries.map(([, value]) => value)])
    }
    return { data: await journalEntry(db, account, id), events: ['journal:updated'] }
  }, false, receipt)
}
