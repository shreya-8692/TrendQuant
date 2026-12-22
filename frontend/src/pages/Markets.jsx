import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { listStocks } from '../api/marketService'
import { getWatchlist, stockPath } from '../api/stockService'
import { DataState, PageTitle, Panel, PortfolioTable, marketFetchedAt, marketProvenance, money, movement, number, percent, useResource } from '../components/Data'
import { usePaper } from '../components/PaperSession'
import { LiveQuote, useLiveQuotes } from '../components/LiveQuotes'
import { WatchlistAction } from '../components/Trading'

const catalogColumns = [
  ['symbol', 'Symbol', (row) => <Link className="symbol" to={stockPath(row.symbol)}>{row.ticker ?? row.symbol}</Link>],
  ['name', 'Company'], ['exchange', 'Exchange'], ['sector', 'Sector'],
  ['price', 'Daily close', (row) => money(row.price, row.currency)],
  ['changePercent', 'Change', (row) => <span className={movement(row.changePercent)}>{percent(row.changePercent)}</span>],
  ['volume', 'Volume', (row) => number(row.volume)],
  ['source', 'Data', marketProvenance],
]

const intradayColumn = ['intraday', '5-minute close', ({ intraday, currency }) => intraday ? <>
  <strong>{money(intraday.price, currency)}</strong>
  <div className="muted">{marketFetchedAt(intraday.observedAt)} · {intraday.source}
    {intraday.delayMinutes && ` · ${intraday.delayMinutes}-minute provider delay`}</div>
</> : '—']

export function StockTable({ rows, watchlist, compact = false, replay = false, live }) {
  let columns = compact ? catalogColumns.filter(([key]) => ['symbol', 'price', 'changePercent', 'volume', 'source'].includes(key)) : replay ? catalogColumns.slice(0, 4) : catalogColumns
  if (!compact && !replay) {
    const latest = []
    if (live?.enabled && rows.some(({ exchange }) => exchange === 'NSE')) {
      latest.push(['live', 'Live NSE quote', (row) => <LiveQuote quote={live.quotes[row.symbol]} />])
    }
    if (rows.some(({ intraday }) => intraday)) latest.push(intradayColumn)
    columns = [...columns.slice(0, 4), ...latest, ...columns.slice(4)]
  }
  return <PortfolioTable columns={watchlist ? [...columns, ['watchlist', 'Watchlist', (row) => <WatchlistAction stock={row} resource={watchlist} />]] : columns}
    rows={rows} empty="No stocks match this view." />
}

export default function Markets() {
  const watchlist = useResource(getWatchlist)
  const { active } = usePaper()
  const live = useLiveQuotes(!active)
  const [params, setParams] = useSearchParams()
  const query = (params.get('q') ?? '').slice(0, 80)
  const [debounced, setDebounced] = useState(query)
  const [sector, setSector] = useState('')
  const [exchange, setExchange] = useState('')
  const [sort, setSort] = useState('symbol')
  const [order, setOrder] = useState('asc')
  const [paging, setPaging] = useState({ query, page: 1 })
  const page = paging.query === query ? paging.page : 1
  const pendingSearch = debounced !== query
  useEffect(() => {
    const timeout = setTimeout(() => setDebounced(query), 300)
    return () => clearTimeout(timeout)
  }, [query])
  const load = useCallback((signal) => listStocks({
    query: debounced.trim(), sector: sector || undefined, exchange: exchange || undefined, sort: active ? 'symbol' : sort, order, page, limit: 12,
  }, signal), [debounced, sector, exchange, sort, order, page, active])
  const stocks = useResource(load, !pendingSearch)
  const [lastFilters, setLastFilters] = useState(null)
  useEffect(() => {
    if (stocks.data?.filters) setLastFilters(stocks.data.filters)
  }, [stocks.data])
  const { sectors = [], exchanges = [] } = stocks.data?.filters ?? lastFilters ?? {}
  const symbol = query.trim().toUpperCase()
  const totalPages = Math.max(1, Math.ceil((stocks.data?.total ?? 0) / 12))

  function changeFilter(setter, value) {
    setter(value)
    setPaging({ query, page: 1 })
  }

  return <>
    <PageTitle title="Markets">{active ? 'Choose an instrument for replay.' : 'Search validated listings and compare stock prices.'}</PageTitle>
    <Panel title="Stock screener">
      <div className="filters">
        <label>Company or symbol <input value={query} maxLength={80} placeholder="e.g. RELIANCE.NS"
          onChange={(event) => setParams(event.target.value ? { q: event.target.value } : {}, { replace: true })} /></label>
        <label>Sector <select value={sector} onChange={(event) => changeFilter(setSector, event.target.value)}>
          <option value="">All sectors</option>{sectors.map((value) => <option key={value}>{value}</option>)}</select></label>
        <label>Exchange <select value={exchange} onChange={(event) => changeFilter(setExchange, event.target.value)}>
          <option value="">All exchanges</option>{exchanges.map((value) => <option key={value}>{value}</option>)}</select></label>
        {!active && <label>Sort by <select value={sort} onChange={(event) => {
          const value = event.target.value
          changeFilter(setSort, value)
          setOrder(value === 'symbol' ? 'asc' : 'desc')
        }}><option value="symbol">Symbol</option><option value="price">Daily close</option><option value="changePercent">Change</option><option value="volume">Volume</option></select></label>}
        <label>Direction <select value={order} onChange={(event) => changeFilter(setOrder, event.target.value)}>
          <option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
      </div>
      {/^[A-Z0-9^][A-Z0-9.^=&-]{0,23}$/.test(symbol) && <div className="panel-body"><Link className="button" to={stockPath(symbol)}>Open {symbol}</Link></div>}
      <DataState resource={pendingSearch ? { status: 'loading' } : stocks} label="Stock listings">{(data) => <>
        <StockTable rows={data.items} watchlist={watchlist} replay={Boolean(active)} live={live} />
        <div className="panel-body actions" aria-label="Stock listing pagination">
          <button disabled={page <= 1} onClick={() => setPaging({ query, page: page - 1 })}>Previous</button>
          <span>Page {page} of {totalPages} · {data.total} listings</span>
          <button disabled={page >= totalPages} onClick={() => setPaging({ query, page: page + 1 })}>Next</button>
        </div>
      </>}</DataState>
    </Panel>
  </>
}
