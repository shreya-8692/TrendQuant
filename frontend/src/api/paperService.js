import { api } from './api'

const scope = (sessionId) => sessionId ? { 'X-Replay-Session': sessionId } : {}

export async function readPaper(path, signal, sessionId, params) {
  const { data } = await api.get('/api' + path, { signal, params, headers: scope(sessionId) })
  return data
}

export async function writePaper(method, path, body, sessionId, key) {
  const { data } = await api.request({
    method, url: '/api' + path, data: body, headers: { ...scope(sessionId), 'Idempotency-Key': key },
  })
  return data
}
