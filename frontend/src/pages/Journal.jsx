import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { readPaper } from '../api/paperService'
import { getOrders } from '../api/tradingService'
import { DataState, PageTitle, Panel, PortfolioTable, money, timestamp } from '../components/Data'
import { usePaper, usePaperCommand, usePaperResource } from '../components/PaperSession'
import { Modal } from '../components/Trading'

const getJournal = (signal, session, params) => readPaper('/journal', signal, session, params)
const fields = [
  ['reason', 'Trade reason', 500], ['strategy', 'Strategy', 100], ['expectedEntry', 'Expected entry'],
  ['expectedExit', 'Expected exit'], ['stopLoss', 'Planned stop-loss'], ['target', 'Planned target'],
  ['actualResult', 'Actual result', 500], ['emotionalState', 'Self-reported emotional state (optional)', 120],
  ['notes', 'Notes and lessons learned', 3000],
]
const decimalPattern = '[0-9]{1,12}([.][0-9]{1,8})?'
const initial = (entry) => ({ orderId: entry?.orderId ?? '', tradeId: entry?.tradeId ?? '',
  planFollowed: entry?.planFollowed == null ? '' : String(entry.planFollowed),
  ...Object.fromEntries(fields.map(([id, , length]) =>
    [id, length || entry?.[id] == null ? entry?.[id] ?? '' : String(entry[id]).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')])) })

function Entry({ entry, close }) {
  const [form, setForm] = useState(() => initial(entry))
  const [deleting, setDeleting] = useState(false)
  const orders = usePaperResource(getOrders, !entry)
  const { submit, busy, message } = usePaperCommand()
  const change = (key) => (event) => setForm({ ...form, [key]: event.target.value })
  const path = entry ? '/journal/' + entry.id : '/journal'
  async function save(event) {
    event.preventDefault()
    const body = Object.fromEntries(Object.entries(form).map(([key, value]) => [key,
      key === 'planFollowed' ? value === '' ? null : value === 'true' : value.trim() || null]))
    if (entry) delete body.orderId
    if (await submit(entry ? 'PATCH' : 'POST', path, body)) close()
  }
  return <Modal title={entry ? `Journal entry · ${entry.symbol}` : 'New journal entry'} close={close}>
    <form className="form-stack" onSubmit={save}>
      <label>Paper order ID <input required inputMode="numeric" pattern="[1-9][0-9]*" list="journal-orders"
        value={form.orderId} disabled={Boolean(entry)} onChange={change('orderId')} /></label>
      <datalist id="journal-orders">{orders.data?.items.map((row) => <option key={row.id} value={row.id}>
        {row.symbol} · {row.side} · {row.status}
      </option>)}</datalist>
      <label>Linked fill ID (optional) <input inputMode="numeric" pattern="[1-9][0-9]*" value={form.tradeId} onChange={change('tradeId')} /></label>
      {fields.map(([id, label, length]) => <label key={id}>{label}
        {id === 'notes' || id === 'actualResult' || id === 'reason' ?
          <textarea rows={id === 'notes' ? 4 : 2} maxLength={length} value={form[id]} onChange={change(id)} /> :
          <input maxLength={length} inputMode={length ? undefined : 'decimal'} pattern={length ? undefined : decimalPattern}
            value={form[id]} onChange={change(id)} />}
      </label>)}
      <label>Followed the plan <select value={form.planFollowed} onChange={change('planFollowed')}>
        <option value="">Unrecorded</option><option value="true">Yes</option><option value="false">No</option>
      </select></label>
      <div className="actions">
        <button className="primary" disabled={busy}>Save entry</button>
        {entry && !deleting && <button type="button" onClick={() => setDeleting(true)}>Delete entry</button>}
        {deleting && <button disabled={busy} type="button" onClick={async () => { if (await submit('DELETE', path, {})) close() }}>Confirm deletion</button>}
      </div>
      {message && <p role="status">{message}</p>}
    </form>
  </Modal>
}

function JournalWorkspace() {
  const { enabled } = usePaper()
  const [editing, setEditing] = useState(undefined)
  const [q, setQ] = useState('')
  const [strategy, setStrategy] = useState('')
  const [planFollowed, setPlanFollowed] = useState('')
  const [filters, setFilters] = useState({})
  const [cursors, setCursors] = useState([])
  const params = useMemo(() => ({ ...filters, before: cursors.at(-1) }), [filters, cursors])
  const resource = usePaperResource(getJournal, true, params)
  return <>
    <PageTitle title="Trading journal" action={<div className="actions"><Link className="button" to="/trades">Executed trades</Link>
      <button className="primary" disabled={!enabled} onClick={() => setEditing(null)}>New entry</button></div>} />
    <Panel title="Entries">
      <form className="filters" onSubmit={(event) => {
        event.preventDefault()
        setFilters({ q: q.trim() || undefined, strategy: strategy.trim() || undefined, planFollowed: planFollowed || undefined })
        setCursors([])
      }}>
        <label>Search <input type="search" maxLength={100} value={q} onChange={(event) => setQ(event.target.value)} /></label>
        <label>Strategy <input maxLength={100} value={strategy} onChange={(event) => setStrategy(event.target.value)} /></label>
        <label>Followed plan <select value={planFollowed} onChange={(event) => setPlanFollowed(event.target.value)}>
          <option value="">Any</option><option value="true">Yes</option><option value="false">No</option>
        </select></label>
        <button>Apply</button>
      </form>
      <DataState resource={resource} label="Trading journal">{({ items, nextBefore }) => <>
        <PortfolioTable rows={items} empty="No journal entries match these filters." columns={ [
          ['symbol', 'Symbol'], ['orderId', 'Order'], ['strategy', 'Strategy'], ['reason', 'Reason'],
          ['realizedProfitLoss', 'Order realized P&L', (row) => money(row.realizedProfitLoss, 'INR')],
          ['planFollowed', 'Plan followed', (row) => row.planFollowed == null ? '—' : row.planFollowed ? 'Yes' : 'No'],
          ['updatedAt', 'Updated', (row) => timestamp(row.updatedAt)],
          ['details', 'Entry', (row) => <button onClick={() => setEditing(row)}>View or edit</button>],
        ] } />
        {(cursors.length > 0 || nextBefore) && <div className="actions panel-body">
          <button disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>Previous</button>
          <button disabled={!nextBefore} onClick={() => setCursors([...cursors, nextBefore])}>Next</button>
        </div>}
      </>}</DataState>
    </Panel>
    {editing !== undefined && <Entry entry={editing} close={() => setEditing(undefined)} />}
  </>
}

export default function Journal() {
  const { active } = usePaper()
  return <JournalWorkspace key={active?.sessionId ?? 'market'} />
}
