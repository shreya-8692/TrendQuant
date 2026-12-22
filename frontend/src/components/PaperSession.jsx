import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { api } from '../api/api'
import { readPaper, writePaper } from '../api/paperService'
import { useResource } from './Data'

const Context = createContext()
const loadReplay = (signal) => readPaper('/replay', signal)

export function PaperSession({ children }) {
  const replay = useResource(loadReplay)
  const retryReplay = replay.retry
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((value) => value + 1), [])
  const retryRef = useRef(retryReplay)
  const modeRef = useRef('MARKET_DATA')
  const [lastReady, setLastReady] = useState(null)
  useEffect(() => {
    if (replay.status === 'ready') setLastReady(replay.data)
    if (replay.status === 'unavailable') setLastReady(null)
  }, [replay.status, replay.data])
  const enabled = replay.status === 'ready'
  // Hold the last known scope during refreshes. Only connect after the API
  // confirms paper trading, and keep reconnecting through transient failures.
  const active = (enabled ? replay.data : lastReady)?.replay ?? null
  const canConnect = enabled || (lastReady !== null && replay.status !== 'unavailable')
  useEffect(() => {
    retryRef.current = retryReplay
    modeRef.current = active ? 'REPLAY' : 'MARKET_DATA'
  }, [retryReplay, active])
  useEffect(() => {
    if (!canConnect) return
    const socket = io(api.defaults.baseURL, { reconnectionDelayMax: 10_000 })
    let timer
    const invalidate = ({ mode } = {}) => {
      if (mode && mode !== modeRef.current) return
      clearTimeout(timer)
      timer = setTimeout(refresh, 100)
    }
    socket.on('connect', () => { retryRef.current?.(); invalidate() })
    socket.on('replay:updated', () => retryRef.current?.())
    for (const event of ['wallet:updated', 'order:created', 'order:updated', 'trade:executed', 'portfolio:updated', 'journal:updated']) {
      socket.on(event, invalidate)
    }
    return () => { clearTimeout(timer); socket.disconnect() }
  }, [canConnect, refresh])
  return <Context.Provider value={{ active, enabled, replay, refresh, revision }}>{children}</Context.Provider>
}

export const usePaper = () => useContext(Context)

export function usePaperResource(load, show = true, params) {
  const { active, enabled, revision } = usePaper()
  const sessionId = active?.sessionId
  const marketTime = active?.marketTime
  const loader = useCallback((signal) => load(signal, sessionId, params),
    [load, sessionId, marketTime, params])
  return useResource(loader, enabled && show, revision)
}

export function usePaperCommand() {
  const { active, enabled, refresh, replay } = usePaper()
  const request = useRef(null)
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function submit(method, path, body, { control = false, success = () => 'Saved.' } = {}) {
    if (locked.current || !enabled) return false
    const session = control ? undefined : active?.sessionId
    const fingerprint = JSON.stringify([method, path, body, session])
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID() }
    locked.current = true
    setBusy(true)
    setMessage('')
    try {
      const data = await writePaper(method, path, body, session, request.current.key)
      request.current = null
      setMessage(success(data))
      if (control) replay.retry()
      refresh()
      return true
    } catch (error) {
      if (error.response?.status < 500 && error.response?.status !== 429) request.current = null
      setMessage(error.response?.data?.error?.message || 'The request could not be confirmed. Retry with the same values.')
      return false
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  return { busy, message, submit, setMessage }
}
