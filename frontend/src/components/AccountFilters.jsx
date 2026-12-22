import { useMemo, useState } from 'react'
import { usePaper } from './PaperSession'

const istDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
export const accountDate = (value) => istDate.format(value ? new Date(value) : new Date())
const dateString = (value) => value.toISOString().slice(0, 10)
const presets = { today: 'Today', week: 'This week', month: 'This month', quarter: 'Last three months',
  year: 'This year', all: 'All time', custom: 'Custom date range' }

export function useAccountDates() {
  const { active } = usePaper()
  const current = accountDate(active?.marketTime)
  const [range, setRange] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const invalid = range === 'custom' && (!from || !to || from > to)
  const params = useMemo(() => {
    if (range === 'all') return {}
    if (range === 'custom') return invalid ? {} : { from, to }
    const start = new Date(current + 'T00:00:00Z')
    if (range === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7)
    if (range === 'month') start.setUTCDate(1)
    if (range === 'quarter') {
      const date = start.getUTCDate()
      start.setUTCDate(1)
      start.setUTCMonth(start.getUTCMonth() - 3)
      const last = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate()
      start.setUTCDate(Math.min(last, date))
    }
    if (range === 'year') start.setUTCMonth(0, 1)
    return { from: dateString(start), to: current }
  }, [range, current, from, to, invalid])
  const control = <div className="filters" aria-label="Account history dates">
    <label>Date range <select value={range} onChange={(event) => setRange(event.target.value)}>
      {Object.entries(presets).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
    </select></label>
    {range === 'custom' && <>
      <label>From <input type="date" value={from} max={to || current} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>Through <input type="date" value={to} min={from || undefined} max={current} onChange={(event) => setTo(event.target.value)} /></label>
      {invalid && <span className="muted" role="status">Enter both dates in chronological order.</span>}
    </>}
  </div>
  return { control, params, valid: !invalid }
}
