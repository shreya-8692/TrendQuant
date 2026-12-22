import pg from 'pg'

export function createDatabase(connectionString) {
  if (!connectionString) return null

  const pool = new pg.Pool({
    connectionString,
    max: Number(process.env.DB_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 2000,
    statement_timeout: 4000,
    query_timeout: 4500,
  })

  pool.on('error', () => console.error('An idle PostgreSQL connection failed.'))
  return pool
}

export async function checkDatabase(pool) {
  if (!pool) return 'not_configured'
  try {
    await pool.query('SELECT 1')
    return 'ok'
  } catch {
    return 'unavailable'
  }
}
