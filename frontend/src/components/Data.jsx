import { useEffect, useState } from 'react'
import { CircleAlert, Inbox } from 'lucide-react'
import { unavailable } from '../api/api'

export function useResource(load, enabled = true, refreshKey = 0) {
  const [result, setResult] = useState(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ load, attempt, status: 'ready', data })
      },
      (error) => {
        if (!controller.signal.aborted) {
          setResult({ load, attempt, status: unavailable(error) ? 'unavailable' : 'error' })
        }
      },
    )
    return () => controller.abort()
  }, [load, enabled, attempt, refreshKey])
  if (!enabled) return { status: 'unavailable' }
  return {
    ...(result?.load === load && result.attempt === attempt ? result : { status: 'loading' }),
    retry: () => setAttempt((value) => value + 1),
  }
}

export function LoadingSkeleton() {
  return <div className="state" role="status"><span className="spinner" /> Loading…</div>
}

export function EmptyState({ children }) {
  return <div className="state"><Inbox size={19} /> <span>{children}</span></div>
}

export function ErrorState({ retry }) {
  return <div className="state" role="alert"><CircleAlert size={19} /> Couldn’t reach the service.
    {retry && <button onClick={retry}>Retry</button>}
  </div>
}

export function DataState({ resource, label, children }) {
  if (resource.status === 'loading') return <LoadingSkeleton />
  if (resource.status === 'error') return <ErrorState retry={resource.retry} />
  if (resource.status === 'unavailable') return <EmptyState>{label} unavailable.</EmptyState>
  return children(resource.data)
}

export function Panel({ title, action, children, className = '' }) {
  return <section className={`panel ${className}`}>
    <header className="panel-header"><h2>{title}</h2>{action}</header>
    {children}
  </section>
}

export function PageTitle({ title, children, action }) {
  return <header className="page-title">
    <div><h1>{title}</h1>{children && <p>{children}</p>}</div>{action}
  </header>
}

export function PortfolioTable({ columns, rows = [], empty = 'No entries to display.' }) {
  if (!rows.length) return <EmptyState>{empty}</EmptyState>
  return <div className="table-scroll" tabIndex={0} role="region" aria-label="Data table"><table>
    <thead><tr>{columns.map(([key, title]) => <th scope="col" key={key}>{title}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={row.id ?? row.symbol ?? index}>
      {columns.map(([key, , render]) => <td key={key}>{render ? render(row) : row[key] ?? '—'}</td>)}
    </tr>)}</tbody>
  </table></div>
}

const validNumber = (value) => value != null && value !== '' && Number.isFinite(Number(value))
export const number = (value) => validNumber(value) ? new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(value) : '—'
export const percent = (value) => validNumber(value) ? `${value > 0 ? '+' : ''}${number(value)}%` : '—'
export const money = (value, currency) => validNumber(value) && /^[A-Z]{3}$/.test(currency)
  ? new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(value)
  : number(value)
export const timestamp = (value) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '—'
export const movement = (value) => value > 0 ? 'positive' : value < 0 ? 'negative' : ''

const sessionFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
})
const fetchFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
})

export const marketDate = (value) => value && Number.isFinite(Date.parse(value)) ? sessionFormatter.format(new Date(value)) : '—'
export const marketFetchedAt = (value) => value && Number.isFinite(Date.parse(value)) ? `${fetchFormatter.format(new Date(value))} IST` : '—'
export function marketProvenance(row) {
  if (!row?.observedAt) return 'Provider data unavailable'
  return [row.classification, row.quality === 'stale' ? 'Stale' : 'Last available', row.source, marketDate(row.observedAt)]
    .filter(Boolean).join(' · ')
}
