import { useEffect, useState } from 'react'
import { read, unavailable } from '../api/api'
import { money } from './Data'

const empty = { enabled: false, quotes: {} }
const liveTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' })

export function useLiveQuotes(enabled) {
  const [feed, setFeed] = useState(empty)

  useEffect(() => {
    if (!enabled) {
      setFeed(empty)
      return
    }
    const controller = new AbortController()
    let timer
    async function load() {
      if (!document.hidden) {
        try {
          const result = await read('/intelligence/live-quotes', undefined, controller.signal)
          if (controller.signal.aborted) return
          setFeed(result)
          if (!result.enabled) return
        } catch (error) {
          if (controller.signal.aborted) return
          setFeed(empty)
          if (unavailable(error)) return
        }
      } else {
        setFeed(empty)
      }
      timer = setTimeout(load, 3000)
    }
    load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [enabled])

  return enabled ? feed : empty
}

export function LiveQuote({ quote }) {
  return quote ? <>
    <strong>{money(quote.price, quote.currency)}</strong>
    <div className="muted"><time dateTime={quote.observedAt}>{liveTime.format(new Date(quote.observedAt))} IST</time> · {quote.source}</div>
  </> : '—'
}
