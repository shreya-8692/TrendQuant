import { useMemo, useState } from 'react'
import { getIndices } from '../api/marketService'
import { getAllocation, getBenchmark, getDrawdown, getPerformance, getPortfolio } from '../api/portfolioService'
import { usePaperResource } from '../components/PaperSession'
import { useAccountDates } from '../components/AccountFilters'
import { DataState, EmptyState, PageTitle, Panel, PortfolioTable, marketDate, money, movement, number, percent, useResource } from '../components/Data'
import MetricChart from '../components/MetricChart'
import { AccountTable, columns } from './Account'

const metrics = {
  equity: 'Account equity', availableFunds: 'Available cash', reservedFunds: 'Reserved cash',
  investedAmount: 'Invested capital', marketValue: 'Holdings market value', dailyProfitLoss: 'Daily P&L',
  realizedProfitLoss: 'Realized P&L', unrealizedProfitLoss: 'Unrealized P&L', totalProfitLoss: 'Total P&L',
}
const pnl = (key) => key.endsWith('ProfitLoss')

function Allocation({ rows, label, valuation }) {
  const values = rows.filter((row) => row.allocationPercent != null)
  if (!values.length) return <EmptyState>{valuation === 'available' ? 'No valued holdings.' : 'Complete holdings valuations are required.'}</EmptyState>
  return <div className="panel-body allocation-bars" aria-label={label}>
    {values.map((row) => <div key={row.symbol ?? row.sector}>
      <div><span>{row.symbol ?? row.sector}</span><strong>{number(row.allocationPercent)}%</strong></div>
      <progress max="100" value={Number(row.allocationPercent)} aria-label={row.symbol ?? row.sector} />
    </div>)}
  </div>
}

export default function Portfolio() {
  const dates = useAccountDates()
  const summary = usePaperResource(getPortfolio)
  const history = usePaperResource(getPerformance, dates.valid, dates.params)
  const drawdown = usePaperResource(getDrawdown, dates.valid, dates.params)
  const allocation = usePaperResource(getAllocation)
  const [symbol, setSymbol] = useState('NIFTY50')
  const indices = useResource(getIndices)
  const benchmarkParams = useMemo(() => ({ ...dates.params, symbol }), [dates.params, symbol])
  const benchmark = usePaperResource(getBenchmark, dates.valid, benchmarkParams)
  return <>
    <PageTitle title="Portfolio" />
    <Panel title="Paper account summary">
      <DataState resource={summary} label="Portfolio">{(data) => <>
        <dl className="metrics panel-body">
          {Object.entries(metrics).map(([key, title]) => <div key={key}><dt>{title}</dt>
            <dd className={pnl(key) ? movement(data[key]) : undefined}>{money(data[key], data.currency)}</dd></div>)}
          <div><dt title="Overall profit or loss divided by gross deposits">Return on deposits</dt><dd>{percent(data.returnPercent)}</dd></div>
          <div><dt>Equity exposed</dt><dd>{percent(data.exposurePercent)}</dd></div>
          <div><dt>Largest position share</dt><dd>{percent(data.concentrationPercent)}</dd></div>
        </dl>
        <p className="panel-caption">Valuation {data.valuation} · {marketDate(data.marketTime)}</p>
      </>}</DataState>
    </Panel>
    <div className="research-grid">
      {['Asset allocation', 'Sector allocation'].map((label, i) => <Panel title={label} key={label}>
        <DataState resource={allocation} label={label}>{(data) =>
          <Allocation label={label} rows={i ? data.sectors : data.items} valuation={data.valuation} />}</DataState>
      </Panel>)}
    </div>
    <AccountTable title="Holdings" resource={summary} itemKey="holdings" fields={columns.holdings} />
    <Panel title="Performance period">{dates.control}</Panel>
    {dates.valid && <>
      <div className="research-grid">
        <Panel title="Account equity">
          <DataState resource={history} label="Equity history">{({ items }) => <MetricChart rows={items} field="equity" label="Account equity in INR" />}</DataState>
        </Panel>
        <Panel title="Flow-adjusted returns">
          <DataState resource={history} label="Portfolio returns">{({ items }) => <MetricChart rows={items.map((row) => ({
            ...row, totalReturn: row.performanceIndex == null ? null : Number(row.performanceIndex) - 100,
          }))} field="totalReturn" label="Cash-flow-adjusted portfolio return" suffix="%" />}</DataState>
        </Panel>
        <Panel title="Drawdown">
          <DataState resource={drawdown} label="Drawdown">{({ items, maximumDrawdown }) => <>
            <p className="panel-caption">Maximum drawdown {percent(maximumDrawdown)}</p>
            <MetricChart rows={items} field="drawdownPercent" label="Portfolio drawdown" suffix="%" />
          </>}</DataState>
        </Panel>
        <Panel title="Benchmark comparison" action={<label>Index <select value={symbol}
          onChange={(event) => setSymbol(event.target.value)}>
          <option value="NIFTY50">NIFTY 50</option>
          {indices.data?.items.filter((index) => index.symbol !== 'NIFTY50' && index.observedAt)
            .map((index) => <option key={index.symbol} value={index.symbol}>{index.name}</option>)}
        </select></label>}>
          <DataState resource={benchmark} label="Benchmark comparison">{(data) => data.observations ? <>
            <dl className="metrics panel-body">
              {Object.entries({ portfolioReturn: 'Portfolio return', benchmarkReturn: 'Index return', relativePerformance: 'Relative performance',
                portfolioVolatility: 'Portfolio volatility', benchmarkVolatility: 'Index volatility', correlation: 'Correlation', beta: 'Beta' })
                .map(([id, label]) => <div key={id}><dt>{label}</dt><dd>{['correlation', 'beta'].includes(id) ? number(data[id])
                  : id === 'relativePerformance' && data[id] != null ? number(data[id]) + ' pp' : percent(data[id])}</dd></div>)}
            </dl>
            <p className="panel-caption">{data.observations} matched returns · Price index · {data.sources.join(', ')}.
              {data.observations < data.minimumObservations && ` Risk estimates require ${data.minimumObservations} matched sessions.`}</p>
          </> : <EmptyState>No comparable daily portfolio and benchmark observations.</EmptyState>}</DataState>
        </Panel>
      </div>
      <AccountTable title="Session performance" resource={history} fields={columns.performance} />
      <div className="research-grid">
        {['weekly', 'monthly'].map((period) => <Panel key={period} title={period === 'weekly' ? 'Weekly returns' : 'Monthly returns'}>
          <DataState resource={history} label={period}>{(data) => <PortfolioTable rows={data[period]}
            columns={ [['date', 'Period starting'], ['observations', 'Daily observations'],
              ['returnPercent', 'Adjusted return', (row) => percent(row.returnPercent)]] } />}</DataState>
        </Panel>)}
      </div>
    </>}
  </>
}
