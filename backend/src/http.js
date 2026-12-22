export class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const invalid = (message) => new HttpError(400, 'invalid_request', message)
export const missing = (message) => new HttpError(404, 'not_found', message)

export function checkQuery(query, allowed) {
  for (const [key, value] of Object.entries(query)) {
    if (!allowed.includes(key) || typeof value !== 'string') throw invalid(`Invalid query parameter: ${key.slice(0, 40)}.`)
  }
}

export function text(value, field, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw invalid(`Invalid ${field}.`)
  }
  return value.trim()
}

export function integer(value, field, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value)
  if (!['string', 'number'].includes(typeof value) || !/^[1-9]\d*$/.test(String(value)) ||
      !Number.isSafeInteger(number) || number > max) throw invalid(`Invalid ${field}.`)
  return number
}

export function symbol(value) {
  const code = text(value, 'symbol', 30).toUpperCase()
  if (!/^[A-Z0-9^][A-Z0-9.^=&-]*$/.test(code)) throw invalid('Invalid symbol.')
  return code
}

export function requireDatabase(database) {
  if (!database) throw new HttpError(503, 'database_unavailable', 'Market database is unavailable.')
  return database
}

export function handleError(error, _request, response, next) {
  if (response.headersSent) return next(error)
  if (error instanceof HttpError) return response.status(error.status).json({ error: { code: error.code, message: error.message } })
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large' || error instanceof URIError) {
    return response.status(400).json({ error: { code: 'invalid_request', message: 'Invalid request body or path.' } })
  }
  const code = String(error.code ?? '')
  const missingSocket = code === 'ENOENT' && error.syscall === 'connect'
  if (missingSocket || /^(08|42P01|57014|57P0[123]|53300|ECONN|ENET|ETIMEDOUT|ENOTFOUND)/.test(code) || /timeout/i.test(error.message)) {
    return response.status(503).json({ error: { code: 'database_unavailable', message: 'Market database is unavailable.' } })
  }
  console.error('API request failed.', /^[A-Z0-9_]{3,24}$/.test(code) ? code : error.name)
  return response.status(500).json({ error: { code: 'internal_error', message: 'The request could not be completed.' } })
}
