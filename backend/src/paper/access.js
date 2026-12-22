const loopbacks = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i

export function paperAccess({ enabled, host, origin }) {
  let frontend
  try { frontend = new URL(origin) } catch { /* Invalid configuration disables trading. */ }
  const active = Boolean(enabled && (loopbacks.has(host) || host === 'localhost') &&
    frontend?.origin === origin && localHost.test(frontend.host) && ['http:', 'https:'].includes(frontend.protocol))
  return {
    active,
    permits(request) {
      const headers = request.headers
      return active && localHost.test(headers.host ?? '') && loopbacks.has(request.socket.remoteAddress) &&
        (headers.origin == null || headers.origin === origin) &&
        !headers.forwarded && !Object.keys(headers).some((key) => key.startsWith('x-forwarded-'))
    },
  }
}
