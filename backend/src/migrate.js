import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { createDatabase } from './db.js'

const migrations = new URL('../../database/migrations/', import.meta.url)

export async function migrate(pool) {
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock(784210369)')
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    const names = (await readdir(migrations)).filter((name) => /^\d+_.*\.sql$/.test(name)).sort()
    for (const name of names) {
      const sql = await readFile(new URL(name, migrations), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex')
      const { rows } = await client.query('SELECT checksum FROM schema_migrations WHERE name = $1', [name])
      if (rows.length) {
        if (rows[0].checksum !== checksum) throw new Error(`Applied migration changed: ${name}`)
        continue
      }
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
      console.log(`Applied ${name}`)
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(784210369)')
      client.release()
    } catch {
      client.release(true)
    }
  }
}

async function run() {
  const pool = createDatabase(process.env.DATABASE_URL)
  if (!pool) throw new Error('Set DATABASE_URL before running migrations.')
  try {
    if (process.argv.includes('--seed-development')) {
      const sql = await readFile(new URL('../../database/seeds/development.sql', import.meta.url), 'utf8')
      await pool.query(sql)
      console.log('Development watchlist is ready.')
    } else {
      await migrate(pool)
    }
  } finally {
    await pool.end()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((error) => {
    console.error(error.code ? `Database command failed (${error.code}).` : 'Database command failed. Check DATABASE_URL and applied migrations.')
    process.exitCode = 1
  })
}
