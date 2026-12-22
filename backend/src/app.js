import cors from 'cors'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { intelligenceRoutes } from './intelligence/routes.js'
import { healthRoutes } from './health.js'
import { handleError, missing } from './http.js'
import { marketRoutes } from './market/routes.js'
import { paperRoutes } from './paper/routes.js'
import { watchlistRoutes } from './market/watchlists.js'

export function createApp({ database, mlServiceUrl, origin, host, localWatchlists, paper, access, intelligence, rateMax = 240 }) {
  const app = express()
  app.disable('x-powered-by')
  app.use(cors({ origin: [origin], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }))
  app.use('/api', rateLimit({
    windowMs: 60_000,
    limit: rateMax,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: { code: 'rate_limited', message: 'Too many requests. Try again shortly.' } },
  }))
  app.use('/api/journal', express.json({ limit: '24kb' }))
  app.use('/api', express.json({ limit: '8kb' }))
  app.use('/api', healthRoutes({ database, mlServiceUrl }))
  app.use('/api', marketRoutes(database, intelligence))
  app.use('/api', watchlistRoutes(database, { enabled: localWatchlists, host, origin }))
  app.use('/api', paperRoutes(paper, access))
  app.use('/api', intelligenceRoutes({ database, mlServiceUrl, intelligence, paper, access }))
  app.use('/api', () => { throw missing('API endpoint is unavailable.') })
  app.use(handleError)
  return app
}
