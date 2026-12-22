import axios from 'axios'
import { Router } from 'express'
import { checkDatabase } from './db.js'

async function checkMlService(baseUrl) {
  try {
    const { data } = await axios.get(new URL('/health', baseUrl).href, {
      timeout: 2000,
      maxRedirects: 0,
    })
    if (data?.service === 'ml-engine' && data.status === 'ok') return 'ok'
  } catch {
    return 'unavailable'
  }
  return 'unavailable'
}

export function healthRoutes({ database, mlServiceUrl }) {
  const router = Router()

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store')
    next()
  })

  async function getDependencyReport() {
    const [postgresql, mlEngine] = await Promise.all([
      checkDatabase(database),
      checkMlService(mlServiceUrl),
    ])
    const ready = postgresql === 'ok' && mlEngine === 'ok'

    return {
      service: 'backend',
      status: ready ? 'ok' : 'degraded',
      dependencies: { postgresql, mlEngine },
    }
  }

  router.get('/health', async (_request, response) => {
    const report = await getDependencyReport()
    response.json({ ...report, dependencyStatus: report.status, status: 'ok' })
  })

  router.get('/health/dependencies', async (_request, response) => {
    const report = await getDependencyReport()
    response.status(report.status === 'ok' ? 200 : 503).json(report)
  })

  router.get('/health/status', async (_request, response) => {
    response.json(await getDependencyReport())
  })

  return router
}
