import { Link, useOutletContext } from 'react-router-dom'
import { Activity, CalendarClock, ChartNoAxesCombined, TrendingDown, TrendingUp, Wallet } from 'lucide-react'
import { getWatchlist } from '../api/stockService'
import { usePaper, usePaperResource } from '../components/PaperSession'
import { getPortfolio } from '../api/portfolioService'
import { getTransactions, getWallet } from '../api/walletService'
import { DataState, EmptyState, PageTitle, Panel, marketDate, marketFetchedAt, marketProvenance, money, movement, percent, useResource } from '../components/Data'
import { ChartPlaceholder, StockChart } from '../components/StockChart'
import { WatchlistPanel } from '../components/Trading'
import { AccountTable, columns } from './Account'
import { GuardianStatus } from './Guardian'
import { StockTable } from './Markets'

export function MarketIndexCard({ index }) {
  return <div className="index-card">
    <div className="index-name"><Activity size={15} /> {index.name ?? index.symbol}</div>
    <strong>{money(index.price, index.currency)}</strong> <span className={movement(index.changePercent)}>{percent(index.changePercent)}</span>
    <small>{marketProvenance(index)}</small>
  </div>
}

function SummaryCard({ title, icon: Icon, resource, field, profit = false }) {
  return <section className="summary-card">
    <div><span>{title}</span><Icon size={17} /></div>
    <DataState resource={resource} label={title}>{(data) =>
      <strong className={profit ? movement(data[field]) : ''}>{money(data[field], data.currency)}</strong>
    }</DataState>
  </section>
}

export default function Dashboard() {
  const market = useOutletContext()
  const { active } = usePaper()
  const portfolio = usePaperResource(getPortfolio)
  const wallet = usePaperResource(getWallet)
  const watchlist = useResource(getWatchlist, !active)
  const transactions = usePaperResource(getTransactions)
  return <>
    <PageTitle title="Dashboard" action={<Link className="button primary" to="/markets">Explore markets <ChartNoAxesCombined size={16} /></Link>}>Market overview and paper trading workspace</PageTitle>
    {!active && <Panel title="Market indices" action={<span className="muted status-text"><CalendarClock size={15} />{market.data?.marketStatus ?? 'Status unavailable'}</span>}>
      <DataState resource={market} label="Market indices">{(data) => <>
        {data.indices?.length
          ? <div className="index-strip">{data.indices.map((index) => <MarketIndexCard index={index} key={index.symbol} />)}</div>
          : <EmptyState>No index observations.</EmptyState>}
        {data.latest && <p className="panel-body muted">Latest stored session · {marketProvenance(data.latest)} · Fetched {marketFetchedAt(data.latest.fetchedAt)}</p>}
        {data.providerStatus === 'unavailable' && <p className="panel-body muted">The last provider sync failed. Showing stored observations where available.</p>}
        {data.providerStatus === 'partial' && <p className="panel-body muted">The last provider sync completed with some instruments unavailable.</p>}
      </>}</DataState>
    </Panel>}
    <div className="summary-grid">
      <SummaryCard title="Portfolio value" icon={ChartNoAxesCombined} resource={portfolio} field="marketValue" />
      <SummaryCard title="Available virtual funds" icon={Wallet} resource={wallet} field="availableFunds" />
      <SummaryCard title="Daily P/L" icon={TrendingUp} resource={portfolio} field="dailyProfitLoss" profit />
      <SummaryCard title="Overall P/L" icon={TrendingDown} resource={portfolio} field="totalProfitLoss" profit />
    </div>
    <div className="dashboard-grid">
      <div className="stack">
        {!active && <Panel title="Market overview" action={<Link to="/markets">View markets →</Link>}>
          {market.status === 'unavailable' ? <ChartPlaceholder children="Market overview data unavailable." /> : <DataState resource={market} label="Market overview">{(data) => <>
            <StockChart bars={data.chart?.items} label={`${data.chart?.symbol ?? 'Market'} historical prices`} />
            {!!data.chart?.items?.length && <p className="panel-body muted">{data.chart.symbol} · {data.chart.classification} · {data.chart.source} · {marketDate(data.chart.observedAt)}</p>}
          </>}</DataState>}
        </Panel>}
        <AccountTable title="Recent transactions" resource={transactions} fields={columns.ledger} />
      </div>
      <div className="stack">
        {!active && <WatchlistPanel resource={watchlist} action={<Link to="/watchlist">View watchlist →</Link>} />}
        <Panel title="Financial Guardian" action={<Link to="/guardian">View Guardian →</Link>}>
          <GuardianStatus />
          <div className="panel-body guardian-alerts"><h3>Recent risk alerts</h3><p className="muted">Risk alerts unavailable while monitoring is disabled.</p></div>
        </Panel>
      </div>
    </div>
    {!active && <div className="market-grid">
      {[['gainers', 'Top gainers'], ['losers', 'Top losers'], ['active', 'Most active']].map(([key, title]) => <Panel title={title} key={key}>
        <DataState resource={market} label={title}>{(data) => <StockTable rows={data[key]} compact />}</DataState>
      </Panel>)}
    </div>}
  </>
}
