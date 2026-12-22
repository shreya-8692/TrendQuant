import { useState } from 'react'
import { Link } from 'react-router-dom'
import { read } from '../api/api'
import { marketFetchedAt, Panel } from './Data'
import { usePaper, usePaperCommand } from './PaperSession'

export function ReplayBanner() {
  const { active } = usePaper()
  if (!active) return null
  return <Panel title="Historical replay" action={<Link to="/replay">Replay controls</Link>}>
    <p className="panel-body">Simulated market clock · {marketFetchedAt(active.marketTime)}</p>
  </Panel>
}

export default function ReplayControl() {
  const { active, enabled, replay } = usePaper()
  const command = usePaperCommand()
  const [symbol, setSymbol] = useState('')
  const [date, setDate] = useState('')
  async function start(event) {
    event.preventDefault()
    try {
      const stock = await read('/stocks/' + encodeURIComponent(symbol.trim()))
      if (await command.submit('POST', '/replay/start', { stockId: stock.id, date }, { control: true, success: () => 'Replay started.' })) {
        setSymbol(stock.symbol)
      }
    } catch { command.setMessage('Choose a supported stock symbol.') }
  }
  const control = (action) => command.submit('POST', '/replay/' + action, { sessionId: active.sessionId },
    { control: true, success: () => action === 'stop' ? 'Replay stopped.' : 'Replay advanced.' })
  return <Panel title="Historical replay">
    {!enabled && <p className="panel-body" role="status">{replay.status === 'loading' ? 'Checking replay session…' : 'Local paper trading is unavailable.'}</p>}
    {replay.status === 'error' && <div className="panel-body"><button onClick={replay.retry}>Retry connection</button></div>}
    {enabled && active && <div className="panel-body stack">
      <p>Each step releases the next stored daily candle for the clock instrument.</p>
      <div className="actions">
        <button className="primary" disabled={command.busy} onClick={() => control('advance')}>Advance one session</button>
        <button disabled={command.busy} onClick={() => control('stop')}>Stop replay</button>
        <Link className="button" to={`/trade/${encodeURIComponent(active.symbol)}`}>Open trading terminal</Link>
      </div>
    </div>}
    {enabled && !active && <form className="form-stack" onSubmit={start}>
      <label>Clock instrument <input required placeholder="RELIANCE.NS" value={symbol} onChange={(event) => setSymbol(event.target.value)} /></label>
      <label>Starting session <input required type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
      <p className="muted">Choose a stored daily session. Replay opens a separate virtual account.</p>
      <button className="primary" disabled={command.busy}>Start replay</button>
    </form>}
    {command.message && <p className="panel-body" role="status">{command.message}</p>}
  </Panel>
}
