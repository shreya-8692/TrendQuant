import { useCallback, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { getStock, getWatchlist, stockPath } from '../api/stockService'
import { getOrders, getPositions } from '../api/tradingService'
import { readPaper } from '../api/paperService'
import { usePaper, usePaperResource } from '../components/PaperSession'
import { getWallet } from '../api/walletService'
import { DataState, PageTitle, Panel, EmptyState, marketDate, marketFetchedAt, marketProvenance, money, movement, number, percent, useResource } from '../components/Data'
import ChartWorkspace from '../components/ChartWorkspace'
import { LiveQuote, useLiveQuotes } from '../components/LiveQuotes'
import { OrderPanel, WatchlistAction, WatchlistPanel } from '../components/Trading'
import { AccountTable, columns } from './Account'

const tradePath = (symbol) => `/trade/${encodeURIComponent(symbol)}`

function Quote({ resource }) {
  return <DataState resource={resource} label="Stock quote">{(data) => <div className="panel-body">
    {data.price == null && <EmptyState>Last available quote unavailable.</EmptyState>}
    <p><strong className="quote-price">{money(data.price, data.currency)}</strong> <span className={movement(data.changePercent)}>{percent(data.changePercent)}</span></p>
    <p className="muted">{data.exchange} · {marketProvenance(data)}</p>
    {data.fetchedAt && <p className="muted">Fetched {marketFetchedAt(data.fetchedAt)}</p>}
    <p className="muted">{data.ticker} · {data.sector} · {data.industry}</p>
    <dl className="metrics quote-metrics">
      <div><dt>Previous close</dt><dd>{money(data.previousClose, data.currency)}</dd></div>
      {['open', 'high', 'low', 'close', 'volume'].map((key) => <div key={key}><dt>{key}</dt><dd>{key === 'volume' ? number(data[key]) : money(data[key], data.currency)}</dd></div>)}
    </dl>
  </div>}</DataState>
}

function TerminalSymbol({ symbol }) {
  const [value, setValue] = useState(symbol)
  const navigate = useNavigate()
  return <form className="filters" onSubmit={(event) => { event.preventDefault(); navigate(tradePath(value.trim().toUpperCase())) }}>
    <label>Trading symbol <input required pattern={"[A-Za-z0-9^][A-Za-z0-9.^=&\\-]{0,23}"} value={value} onChange={(event) => setValue(event.target.value)} /></label>
    <button>Open symbol</button>
  </form>
}

function TerminalSide({ watchlist, quote, symbol, side, researchSignal }) {
  const { active } = usePaper()
  const wallet = usePaperResource(getWallet)
  const orders = usePaperResource(getOrders)
  const positions = usePaperResource(getPositions)
  return <>
    <div className="stack"><Panel title="Instrument"><TerminalSymbol symbol={symbol} /></Panel>
      {!active && <WatchlistPanel resource={watchlist} link={tradePath} />}
      <OrderPanel key={`${active?.sessionId ?? 'market'}:${side}:${researchSignal?.id ?? ''}`}
        researchSignal={researchSignal} initialSide={side} quote={quote.data} wallet={wallet.data} holdings={positions.data?.items} />
    </div>
    <div className="terminal-bottom">
      <AccountTable title="Open positions" resource={positions} fields={columns.positions} />
      <AccountTable title="Recent orders" resource={orders} fields={columns.orders} />
    </div>
  </>
}

function StockWorkspace({ symbol, trading }) {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { state } = useLocation()
  const loadQuote = useCallback((signal) => getStock(symbol, signal), [symbol])
  const { active, revision } = usePaper()
  const loadReplay = useCallback((signal, session) => readPaper('/replay/stocks/' + encodeURIComponent(symbol), signal, session, { limit: 1 }), [symbol])
  const replay = usePaperResource(loadReplay, Boolean(active))
  const currentQuote = useResource(loadQuote, !active, revision)
  const quote = active ? { ...replay, data: replay.data?.quote } : currentQuote
  const live = useLiveQuotes(!trading && !active && quote.data?.exchange === 'NSE')
  const watchlist = useResource(getWatchlist, !active)
  const reviewSignal = state?.researchSignal
  const researchSignal = !active && reviewSignal && reviewSignal.symbol === quote.data?.symbol ? reviewSignal : null
  const reviewPaperTrade = (signal) => {
    setTimeout(() => navigate(`${tradePath(symbol)}?side=${signal.type === 'BUY' ? 'buy' : 'sell'}`, {
      state: { researchSignal: { ...signal, symbol: quote.data?.symbol } },
    }), 0)
  }
  return <>
    <PageTitle title={trading ? 'Trading terminal' : quote.data?.name ?? symbol}
      action={<div className="actions">{!active && <WatchlistAction stock={quote.data} resource={watchlist} />}
        {trading ? <Link className="button" to={stockPath(symbol)}>Stock details</Link> : <>
          <Link className="button primary" to={`${tradePath(symbol)}?side=buy`}>Buy</Link>
          <Link className="button" to={`${tradePath(symbol)}?side=sell`}>Sell</Link>
        </>}
      </div>}>{symbol}{quote.data?.exchange && ` · ${quote.data.exchange}`}</PageTitle>
    <div className={trading ? 'terminal-layout' : 'stack'}>
      <div className="stack">
        {live.enabled && <Panel title="Live NSE quote">
          <div className="panel-body"><LiveQuote quote={live.quotes[quote.data?.symbol]} /></div>
        </Panel>}
        <Panel title={active ? 'Replay quote' : 'Daily close'}><Quote resource={quote} /></Panel>
        <ChartWorkspace key={active?.sessionId ?? 'market'} symbol={symbol} exchange={quote.data?.exchange} reviewPaperTrade={reviewPaperTrade} />
      </div>
      {trading && <TerminalSide {...{ watchlist, quote, symbol, researchSignal }} side={params.get('side') === 'sell' ? 'Sell' : 'Buy'} />}
    </div>
  </>
}

export default function Stock({ trading = false }) {
  const { symbol } = useParams()
  const normalized = symbol.toUpperCase()
  return <StockWorkspace key={`${trading}:${normalized}`} symbol={normalized} trading={trading} />
}
