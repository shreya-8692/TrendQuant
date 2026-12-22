import { useCallback, useEffect, useMemo, useState } from 'react'
import { getExecutedTrades } from '../api/portfolioService'
import { readPaper } from '../api/paperService'
import { getOrders, getPositions } from '../api/tradingService'
import { getWallet, getTransactions } from '../api/walletService'
import { getNotifications } from '../api/notificationService'
import { DataState, PageTitle, Panel, PortfolioTable, marketDate, money, percent, timestamp } from '../components/Data'
import { usePaper, usePaperCommand, usePaperResource } from '../components/PaperSession'
import { Modal } from '../components/Trading'

const price = (key) => (row) => money(row[key], row.currency ?? 'INR')
const date = (row) => timestamp(row.time)
const percentage = (key) => (row) => percent(row[key])
export const columns = {
  holdings: [
    ['symbol', 'Symbol'], ['quantity', 'Shares'], ['reservedQuantity', 'Reserved'],
    ['averagePrice', 'Average cost', price('averagePrice')], ['investedAmount', 'Invested', price('investedAmount')],
    ['marketValue', 'Market value', price('marketValue')], ['realizedProfitLoss', 'Realized P/L', price('realizedProfitLoss')], ['profitLoss', 'Unrealized P/L', price('profitLoss')],
    ['returnPercent', 'Return', percentage('returnPercent')], ['allocationPercent', 'Allocation', percentage('allocationPercent')],
    ['valuation', 'Valuation', (row) => [row.valuation, row.source, marketDate(row.observedAt)].filter(Boolean).join(' · ')],
  ],
  positions: [
    ['symbol', 'Symbol'], ['side', 'Side'], ['quantity', 'Shares'], ['availableQuantity', 'Available'],
    ['entryPrice', 'Entry price', price('entryPrice')], ['profitLoss', 'Unrealized P/L', price('profitLoss')],
    ['valuation', 'Valuation'],
  ],
  orders: [
    ['time', 'Placed', date], ['symbol', 'Symbol'], ['side', 'Side'], ['type', 'Type'], ['quantity', 'Shares'],
    ['limitPrice', 'Limit', price('limitPrice')], ['trigger_price', 'Trigger', price('trigger_price')],
    ['status', 'Status'], ['rejection_reason', 'Reason'],
  ],
  ledger: [
    ['time', 'Time', date], ['type', 'Type'], ['description', 'Description'], ['amount', 'Amount', price('amount')],
    ['balance', 'Available after', price('balance')], ['reservedFunds', 'Reserved after', price('reservedFunds')],
  ],
  journal: [
    ['time', 'Executed', date], ['order_id', 'Order'], ['symbol', 'Symbol'], ['side', 'Side'], ['quantity', 'Shares'],
    ['execution_price', 'Price', price('execution_price')], ['gross_value', 'Gross', price('gross_value')],
    ['fees', 'Fees', price('fees')], ['net_value', 'Net', price('net_value')],
    ['realized_pnl', 'Realized P/L', price('realized_pnl')], ['execution_mode', 'Mode'],
    ['market_data_timestamp', 'Price observation', (row) => `${row.market_source} · ${marketDate(row.market_data_timestamp)}`],
  ],
  notifications: [['time', 'Time', date], ['type', 'Type'], ['message', 'Message'], ['reference_id', 'Reference']],
  performance: [
    ['market_time', 'Session', (row) => marketDate(row.market_time)], ['equity', 'Equity', price('equity')],
    ['cash', 'Cash', price('cash')], ['holdings_value', 'Holdings', price('holdings_value')],
    ['dailyReturn', 'Daily return', (row) => percent(row.dailyReturn == null ? null : Number(row.dailyReturn) * 100)], ['performanceIndex', 'Performance index'], ['drawdownPercent', 'Drawdown', percentage('drawdownPercent')],
  ],
}

const views = {
  positions: ['Positions', 'Open positions', getPositions],
  orders: ['Orders', 'Order history', getOrders],
  trades: ['Executed trades', 'Executed paper trades', getExecutedTrades],
  notifications: ['Notifications', 'Trading activity', getNotifications],
}

export function AccountTable({ title, resource, fields, itemKey = 'items', filter = false, pager }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const rows = resource.data?.[itemKey] ?? []
  const hasStatus = fields.some(([key]) => key === 'status')
  const categoryField = hasStatus ? 'status' : 'type'
  const categories = [...new Set(rows.map((row) => row[categoryField]).filter(Boolean))].sort()
  const filtered = rows.filter((row) => (!category || row[categoryField] === category) &&
    fields.some(([key]) => String(row[key] ?? '').toLowerCase().includes(query.trim().toLowerCase())))
  return <Panel title={title}>
    {filter && <div className="filters">
      <label>Filter entries <input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {(hasStatus || fields.some(([key]) => key === 'type')) && <label>{hasStatus ? 'Status' : 'Type'} <select value={category} onChange={(event) => setCategory(event.target.value)}>
        <option value="">All</option>{categories.map((value) => <option key={value}>{value}</option>)}
      </select></label>}
    </div>}
    <DataState resource={resource} label={title}>{() => <>
      <PortfolioTable columns={fields} rows={filtered} empty={rows.length ? 'No matching entries on this page.' : 'No entries yet.'} />
      {pager}
    </>}</DataState>
  </Panel>
}

function PagedTable({ load, filterOrders = false, ...props }) {
  const [cursors, setCursors] = useState([undefined])
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 250)
    return () => clearTimeout(timer)
  }, [query])
  const before = cursors.at(-1)
  const params = useMemo(() => ({ before, q: search || undefined, status: status || undefined }), [before, search, status])
  const resource = usePaperResource(load, true, params)
  const next = resource.data?.nextBefore
  const pager = (before || next) && <div className="panel-body actions">
    <button disabled={!before} onClick={() => setCursors(cursors.slice(0, -1))}>Newer</button>
    <button disabled={!next} onClick={() => setCursors([...cursors, next])}>Older</button>
  </div>
  return <>
    {filterOrders && <div className="filters">
      <label>Search orders <input maxLength={100} value={query} onChange={(event) => {
        setQuery(event.target.value)
        setCursors([undefined])
      }} /></label>
      <label>Status <select value={status} onChange={(event) => {
        setStatus(event.target.value)
        setCursors([undefined])
      }}>
        <option value="">All orders</option>
        {['PENDING', 'TRIGGERED', 'EXECUTED', 'CANCELLED', 'REJECTED', 'EXPIRED'].map((state) => <option key={state}>{state}</option>)}
      </select></label>
    </div>}
    <AccountTable {...props} resource={resource} pager={pager} filter={!filterOrders} />
  </>
}

function OrderDetails({ order: selected, close }) {
  const load = useCallback((signal, session) => readPaper('/orders/' + selected.id, signal, session), [selected.id])
  const current = usePaperResource(load)
  const order = current.data ?? selected
  const command = usePaperCommand()
  const [quantity, setQuantity] = useState(order.quantity)
  const [limitPrice, setLimit] = useState(order.limit_price ?? '')
  const [triggerPrice, setTrigger] = useState(order.trigger_price ?? '')
  const [expiration, setExpiration] = useState(null)
  const amendable = order.status === 'PENDING' && order.type !== 'MARKET'
  const cancellable = ['PENDING', 'TRIGGERED'].includes(order.status)
  async function amend(event) {
    event.preventDefault()
    const changes = {
      quantity, ...(order.limit_price && { limitPrice }), ...(order.trigger_price && { triggerPrice }),
      ...(expiration !== null && { expiresAt: expiration ? new Date(expiration).toISOString() : null }),
    }
    if (await command.submit('PATCH', '/orders/' + order.id, changes)) close()
  }
  async function cancel() {
    if (await command.submit('POST', `/orders/${order.id}/cancel`, {})) close()
  }
  return <Modal title={`Paper order #${order.id}`} close={() => !command.busy && close()}>
    <p>{order.symbol} · {order.side} · {order.type} · {order.status}</p>
    <dl className="metrics">
      <div><dt>Ordered / filled</dt><dd>{order.quantity} / {order.filled_quantity}</dd></div>
      <div><dt>Execution price</dt><dd>{money(order.average_execution_price, order.currency)}</dd></div>
      <div><dt>Reserved funds</dt><dd>{money(order.reserved_amount, order.currency)}</dd></div>
      <div><dt>Expires</dt><dd>{timestamp(order.expires_at)}</dd></div>
    </dl>
    {order.rejection_reason && <p>{order.rejection_reason}</p>}
    {amendable && <form className="form-stack" onSubmit={amend}>
      <label>Quantity <input required type="number" min="1" max="1000000" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>
      {order.limit_price && <label>Limit price <input required inputMode="decimal" value={limitPrice} onChange={(event) => setLimit(event.target.value)} /></label>}
      {order.trigger_price && <label>Trigger price <input required inputMode="decimal" value={triggerPrice} onChange={(event) => setTrigger(event.target.value)} /></label>}
      <label>New expiration (optional, local time) <input type="datetime-local" value={expiration ?? ''}
        onChange={(event) => setExpiration(event.target.value)} /></label>
      {order.expires_at && <button type="button" onClick={() => setExpiration('')}>Clear expiration</button>}
      <button className="primary" disabled={command.busy}>Save changes</button>
    </form>}
    {cancellable && <button disabled={command.busy} onClick={cancel}>Cancel paper order</button>}
    {command.message && <p role="status">{command.message}</p>}
  </Modal>
}

export function AccountPage({ view }) {
  const { active } = usePaper()
  return <AccountHistory key={active?.sessionId ?? 'market'} view={view} />
}

function AccountHistory({ view }) {
  const [title, section, load] = views[view]
  const [order, setOrder] = useState(null)
  const fields = view === 'trades' ? columns.journal : view === 'orders' ? [...columns.orders, ['details', 'Details', (row) =>
    <button onClick={() => setOrder(row)}>View #{row.id}</button>]] : columns[view]
  return <><PageTitle title={title} /><PagedTable title={section} load={load} fields={fields} filterOrders={view === 'orders'} />
    {order && <OrderDetails order={order} close={() => setOrder(null)} />}
  </>
}

export function Funds() {
  const { enabled, active } = usePaper()
  const wallet = usePaperResource(getWallet)
  const command = usePaperCommand()
  const [amount, setAmount] = useState('')
  const [operation, setOperation] = useState('deposit')
  async function move(event) {
    event.preventDefault()
    if (await command.submit('POST', `/wallet/${operation}`, { amount },
      { success: () => operation === 'deposit' ? 'Simulated deposit recorded.' : 'Simulated withdrawal recorded.' })) setAmount('')
  }
  return <><PageTitle title="Funds">Virtual wallet and transaction history.</PageTitle>
    <Panel title="Virtual wallet"><DataState resource={wallet} label="Virtual wallet">{(data) => <dl className="metrics panel-body">
      <div><dt>Available virtual funds</dt><dd>{money(data.availableFunds, data.currency)}</dd></div>
      <div><dt>Reserved funds</dt><dd>{money(data.reservedFunds, data.currency)}</dd></div>
    </dl>}</DataState>
      <form className="form-stack" onSubmit={move}>
        <label>Simulated transfer <select value={operation} onChange={(event) => setOperation(event.target.value)}>
          <option value="deposit">Add virtual funds</option><option value="withdraw">Withdraw virtual funds</option>
        </select></label>
        <label>Amount (INR) <input inputMode="decimal" required value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <button className="primary" disabled={command.busy || !enabled}>Record simulated {operation === 'deposit' ? 'deposit' : 'withdrawal'}</button>
        {command.message && <p role="status">{command.message}</p>}
      </form>
    </Panel>
    <PagedTable key={active?.sessionId ?? 'market'} title="Transaction ledger" load={getTransactions} fields={columns.ledger} />
  </>
}
