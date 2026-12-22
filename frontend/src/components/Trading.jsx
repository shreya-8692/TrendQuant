import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Star } from 'lucide-react'
import { stockPath, updateWatchlist } from '../api/stockService'
import { usePaper, usePaperCommand } from './PaperSession'
import { unavailable } from '../api/api'
import { DataState, EmptyState, Panel, PortfolioTable, marketProvenance, money, percent } from './Data'

export function Modal({ title, children, close }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={dialog} aria-labelledby="modal-title" onCancel={(event) => { event.preventDefault(); close() }}>
    <h2 id="modal-title">{title}</h2>{children}<div className="actions"><button onClick={close}>Close</button></div>
  </dialog>
}

export function WatchlistAction({ stock, resource }) {
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const saved = resource.data?.items?.some((item) => item.id === stock?.id)
  const enabled = resource.status === 'ready' && resource.data.id && stock?.id
  const symbol = stock?.symbol ?? 'stock'
  async function toggle() {
    setPending(true)
    setFailure('')
    try {
      await updateWatchlist(resource.data.id, stock.id, !saved)
      resource.retry()
    } catch (error) {
      setFailure(unavailable(error) ? 'Watchlist updates unavailable.' : 'Couldn’t update watchlist.')
    } finally {
      setPending(false)
    }
  }
  return <span className="watch-action"><button className="icon-button" disabled={pending || !enabled} onClick={toggle}
    aria-label={`${saved ? 'Remove' : 'Save'} ${symbol} ${saved ? 'from' : 'to'} watchlist`}
    aria-pressed={Boolean(saved)} title={enabled ? 'Update watchlist' : 'Watchlist unavailable'}><Star size={17} fill={saved ? 'currentColor' : 'none'} /></button>
    {failure && <span role="alert">{failure}</span>}</span>
}

export function WatchlistPanel({ resource, link = stockPath, action, title = 'Watchlist', editable = false, showPrices = true }) {
  return <Panel title={title} action={action}>
    <DataState resource={resource} label="Saved watchlist">{(data) => data.id ? <PortfolioTable columns={[
      ['symbol', 'Symbol', (row) => <Link to={link(row.symbol)}>{row.ticker ?? row.symbol}</Link>],
      ...(showPrices ? [['price', 'Price', (row) => money(row.price, row.currency)],
      ['changePercent', 'Change', (row) => percent(row.changePercent)],
      ['source', 'Data', marketProvenance]] : []),
      ...(editable ? [['manage', 'Manage', (row) => <WatchlistAction stock={row} resource={resource} />]] : []),
    ]} rows={data.items} empty="Your watchlist is empty." /> : <EmptyState>Seed the development account to enable a watchlist.</EmptyState>}</DataState>
  </Panel>
}

export function OrderPanel({ initialSide = 'Buy', quote, wallet, holdings, researchSignal }) {
  const { active, enabled } = usePaper()
  const command = usePaperCommand()
  const [side, setSide] = useState(initialSide.toUpperCase())
  const proposedLimit = researchSignal?.type === 'BUY' && Number(researchSignal.levels?.entryHigh) >= .01
    ? Number(researchSignal.levels.entryHigh).toFixed(2) : ''
  const [type, setType] = useState(proposedLimit ? 'LIMIT' : 'MARKET')
  const [reviewSignal, setReviewSignal] = useState(Boolean(researchSignal))
  const [quantity, setQuantity] = useState('')
  const [limit, setLimit] = useState(proposedLimit)
  const [trigger, setTrigger] = useState('')
  const [expiration, setExpiration] = useState('')
  const [confirmation, setConfirmation] = useState(null)
  const hasLimit = ['LIMIT', 'STOP_LIMIT'].includes(type)
  const hasTrigger = type.startsWith('STOP')
  const price = hasLimit ? Number(limit) : hasTrigger ? Number(trigger) : quote?.price
  const units = Number(quantity)
  const estimate = Number(price) > 0 && units > 0 ? units * Number(price) : null
  const availableShares = holdings?.find((item) => item.stockId === quote?.id)?.availableQuantity ?? (holdings ? 0 : null)
  const currency = quote?.currency ?? wallet?.currency
  function review(event) {
    event.preventDefault()
    if (!quote?.id || !enabled) return
    if (type === 'STOP_LIMIT' && Number(limit) > Number(trigger)) {
      command.setMessage('The sell limit must be at or below the trigger.')
      return
    }
    setReviewSignal(false)
    setConfirmation({
      stockId: quote.id, side, type, quantity: units,
      ...(hasLimit && { limitPrice: limit }),
      ...(hasTrigger && { triggerPrice: trigger }),
      ...(expiration && { expiresAt: new Date(expiration).toISOString() }),
    })
  }
  async function submit() {
    if (await command.submit('POST', '/orders', confirmation, {
      success: (order) => `Order #${order.id} · ${order.status}${order.rejection_reason ? ' · ' + order.rejection_reason : ''}`,
    })) {
      setConfirmation(null)
      setQuantity('')
    }
  }
  const ticket = <form className="form-stack" onSubmit={review}>
      <div className="segmented" role="group" aria-label="Order side">
        {['BUY', 'SELL'].map((value) => <button key={value} type="button" aria-pressed={side === value} onClick={() => {
          setSide(value)
          if (value === 'BUY' && hasTrigger) setType('MARKET')
        }}>{value === 'BUY' ? 'Buy' : 'Sell'}</button>)}
      </div>
      <label>Order type <select value={type} onChange={(event) => setType(event.target.value)}>
        <option value="MARKET">Market</option><option value="LIMIT">Limit</option>
        {side === 'SELL' && <><option value="STOP_LOSS">Stop-loss</option><option value="STOP_LIMIT">Stop-limit</option></>}
      </select></label>
      <label>Quantity <input type="number" min="1" max="1000000" step="1" required value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>
      {hasLimit && <label>Limit price <input required inputMode="decimal" pattern="[0-9]{1,12}([.][0-9]{1,8})?" value={limit} onChange={(event) => setLimit(event.target.value)} /></label>}
      {hasTrigger && <label>Trigger price <input required inputMode="decimal" pattern="[0-9]{1,12}([.][0-9]{1,8})?" value={trigger} onChange={(event) => setTrigger(event.target.value)} /></label>}
      <label>Expires at (optional, local time) <input type="datetime-local" value={expiration} onChange={(event) => setExpiration(event.target.value)} /></label>
      <dl className="metrics">
        <div><dt>Estimated order value</dt><dd>{money(estimate, currency)}</dd></div>
        <div><dt>Estimated fee (0.10%)</dt><dd>{money(estimate == null ? null : estimate * 0.001, currency)}</dd></div>
        <div><dt>Available virtual funds</dt><dd>{money(wallet?.availableFunds, currency)}</dd></div>
        <div><dt>Available shares</dt><dd>{availableShares ?? '—'}</dd></div>
      </dl>
      <p className="muted">{active ? 'Historical replay · fills evaluated when the clock advances.' :
        'Market orders require an eligible confirmed daily close.'}</p>
      {active && type === 'MARKET' && side === 'BUY' && <p className="muted">Replay market buys reserve the observed close plus a 10% price buffer and the fee.</p>}
      {!enabled && <p className="muted">Local paper trading is unavailable.</p>}
      <button className="primary" disabled={!enabled || !quote?.id || !wallet || command.busy}>Review paper order</button>
      {command.message && !confirmation && <p className="form-message" role="status">{command.message}</p>}
    </form>
  return <Panel title="Paper order ticket">
    {reviewSignal ? <Modal title="Review paper trade" close={() => setReviewSignal(false)}>
      <p>{researchSignal.type} · {quote?.ticker} · Experimental market signal</p>
      {researchSignal.levels?.stop && <p className="muted">Hypothetical stop {money(researchSignal.levels.stop, currency)} · Target {money(researchSignal.levels.target, currency)}</p>}
      {ticket}
    </Modal> : ticket}
    {confirmation && <Modal title="Confirm paper order" close={() => !command.busy && setConfirmation(null)}>
      <p>{side} {units} {quote?.ticker} · {type.replaceAll('_', ' ')} · {active ? 'Historical replay' : 'Market-data simulation'}</p>
      {hasLimit && <p>Limit {money(limit, currency)}</p>}{hasTrigger && <p>Trigger {money(trigger, currency)}</p>}
      <button className="primary" disabled={command.busy || !enabled} onClick={submit}>Place simulated order</button>
      {command.message && <p role="status">{command.message}</p>}
    </Modal>}
  </Panel>
}
