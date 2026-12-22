import { useMemo, useState } from 'react'
import { readPaper } from '../api/paperService'
import { accountDate, useAccountDates } from '../components/AccountFilters'
import { usePaper, usePaperResource } from '../components/PaperSession'
import { DataState, EmptyState, PageTitle, Panel, PortfolioTable, marketDate, money, movement, number, percent } from '../components/Data'
import MetricChart from '../components/MetricChart'
import { columns } from './Account'

const load = (path) => (signal, session, params) => readPaper('/analytics/' + path, signal, session, params)
const getSummary = load('trading-summary')
const getRisk = load('risk-metrics')
const getProfit = load('profit-loss')
const getCalendar = load('trading-calendar')
const getTrades = load('trade-performance')

const summaryMetrics = [
  ['totalExecutedTrades', 'Executed fills', 'Includes buy and sell fills.'],
  ['completedOutcomes', 'Completed outcomes', 'One outcome per sell, including partial closures of the overall position.'],
  ['winRate', 'Win rate', 'Profitable sell outcomes divided by all sell outcomes. Break-even sales remain in the denominator.', percent],
  ['lossRate', 'Loss rate', 'Losing sell outcomes divided by all sell outcomes.', percent],
  ['netProfit', 'Realized P&L', 'Net sale proceeds less the weighted-average cost removed, including simulated fees.', inr],
  ['grossProfit', 'Gross profit', 'Sum of positive realized sell outcomes after fees.', inr],
  ['grossLoss', 'Gross loss', 'Absolute sum of negative realized sell outcomes after fees.', inr],
  ['profitFactor', 'Profit factor', 'Gross profit divided by gross loss. Requires a losing outcome.'],
  ['expectancy', 'Expectancy per outcome', 'Mean realized P&L across all completed outcomes.', inr],
  ['averageWin', 'Average winning outcome', 'Mean realized P&L among profitable sales.', inr],
  ['averageLoss', 'Average losing outcome', 'Mean realized P&L among losing sales.', inr],
  ['rewardToRisk', 'Realized reward-to-risk', 'Mean win divided by the absolute value of the mean loss.'],
  ['largestProfit', 'Largest profit', 'Largest positive realized sell outcome.', inr],
  ['largestLoss', 'Largest loss', 'Most negative realized sell outcome.', inr],
  ['averageHoldingDays', 'Average holding days', 'Calendar days from the share-weighted acquisition date to exit.'],
  ['consecutiveWins', 'Current win streak', 'Winning streak as of the last completed outcome in the selected range.'],
  ['consecutiveLosses', 'Current loss streak', 'Losing streak as of the last completed outcome in the selected range.'],
  ['maximumLosingStreak', 'Maximum loss streak', 'Longest sequence of losing outcomes in the selected range.'],
  ['maximumWinningStreak', 'Maximum win streak', 'Longest sequence of profitable outcomes in the selected range.'],
]
const riskDefinitions = [
  ['maximumDrawdown', 'Maximum drawdown', 'Largest percentage decline from the running peak of the cash-flow-adjusted value.', percent],
  ['currentDrawdown', 'Current drawdown', 'Latest decline from the running peak of the cash-flow-adjusted value.', percent],
  ['sharpe', 'Sharpe ratio', 'Annualized mean daily return divided by sample standard deviation. Uses a zero risk-free rate.'],
  ['sortino', 'Sortino ratio', 'Annualized mean daily return divided by downside deviation from zero.'],
  ['recoveryFactor', 'Recovery factor', 'Compounded return divided by the magnitude of maximum drawdown. Requires continuous observed returns.'],
]
function inr(value) { return money(value, 'INR') }

function Metrics({ definitions, data }) {
  return <dl className="metrics panel-body">
    {definitions.map(([id, name, description, format = number]) =>
      <div key={id}><dt title={description} tabIndex={0}>{name}</dt><dd>{format(data[id])}</dd></div>)}
  </dl>
}

function TradingCalendar() {
  const { active } = usePaper()
  const [month, setMonth] = useState(accountDate(active?.marketTime).slice(0, 7))
  const [selected, setSelected] = useState(null)
  const [page, setPage] = useState(1)
  const params = useMemo(() => ({ month }), [month])
  const detail = useMemo(() => ({ month, date: selected, page, limit: 30 }), [month, selected, page])
  const calendar = usePaperResource(getCalendar, Boolean(month), params)
  const fills = usePaperResource(getCalendar, Boolean(selected), detail)
  const offset = (new Date(month + '-01T00:00:00Z').getUTCDay() + 6) % 7
  return <Panel title="Trading calendar" action={<label>Month <input type="month" value={month}
    onChange={(event) => { setSelected(null); setPage(1); setMonth(event.target.value) }} /></label>}>
    <DataState resource={calendar} label="Trading calendar">{({ items }) => <div className="calendar-scroll">
      <div className="trading-calendar">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((name) => <strong key={name}>{name}</strong>)}
        {Array.from({ length: offset }, (_, index) => <span key={index} />)}
        {items.map((row) => <button type="button" key={row.date} aria-pressed={selected === row.date}
          className={'calendar-day ' + row.activity} onClick={() => { setPage(1); setSelected(row.date) }}>
          <strong>{Number(row.date.slice(-2))}</strong>
          {row.trades ? <><span>{inr(row.realizedProfitLoss)}</span>
            <small>{row.trades} fills · {row.wins}W / {row.losses}L</small></> : <small>No trades</small>}
          {row.valuation === 'missing' && <small className="muted">Valuation missing</small>}
          {row.activity === 'break_even' && <small>Break-even P&L</small>}
        </button>)}
      </div>
    </div>}</DataState>
    {selected && <div className="panel-body">
      <h3>Executed trades · {marketDate(selected)}</h3>
      <DataState resource={fills} label="Executed trades">{({ items, total, limit }) => <>
        <PortfolioTable rows={items} columns={columns.journal} empty="No executions on this date." />
        <Pager {...{ page, setPage, total, limit }} />
      </>}</DataState>
    </div>}
  </Panel>
}

function Pager({ page, setPage, total, limit }) {
  if (total <= limit) return null
  return <div className="actions panel-body">
    <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
    <span>Page {page} of {Math.ceil(total / limit)}</span>
    <button disabled={page * limit >= total} onClick={() => setPage(page + 1)}>Next</button>
  </div>
}

export default function Analytics() {
  const dates = useAccountDates()
  const { active } = usePaper()
  const [pageKey, setPage] = useState({})
  const filterKey = JSON.stringify([active?.sessionId, dates.params])
  const page = pageKey.key === filterKey ? pageKey.page : 1
  const setCurrentPage = (value) => setPage({ key: filterKey, page: value })
  const summary = usePaperResource(getSummary, dates.valid, dates.params)
  const risk = usePaperResource(getRisk, dates.valid, dates.params)
  const profit = usePaperResource(getProfit, dates.valid, dates.params)
  const options = useMemo(() => ({ ...dates.params, page, limit: 30 }), [dates.params, page])
  const outcomes = usePaperResource(getTrades, dates.valid, options)
  return <>
    <PageTitle title="Trading analytics" />
    <Panel title="Performance dates">{dates.control}</Panel>
    {dates.valid && <>
      <Panel title="Trading performance">
        <DataState resource={summary} label="Trading summary">{(data) => data.totalExecutedTrades ? <>
          <Metrics definitions={summaryMetrics} data={data} />
          {data.completedOutcomes > 0 && <div className="panel-body">
            <div className="outcome-bar" aria-label="Win, loss and break-even distribution">
              {[['win', data.profitableTrades], ['loss', data.losingTrades], ['even', data.breakEvenTrades]].map(([id, count]) =>
                <div key={id} className={id} style={{ flexGrow: count }} />)}
            </div>
            <p className="muted">{data.profitableTrades} wins · {data.losingTrades} losses · {data.breakEvenTrades} break-even</p>
          </div>}
        </> : <EmptyState>No executed paper trades in this range.</EmptyState>}</DataState>
      </Panel>
      <div className="research-grid">
        <Panel title="Daily realized P&L">
          <DataState resource={profit} label="Realized profit and loss">{({ items }) => <MetricChart rows={items}
            field="realizedProfitLoss" label="Daily realized profit and loss in INR" dateField="date" histogram />}</DataState>
        </Panel>
        <Panel title="Risk-adjusted performance">
          <DataState resource={risk} label="Risk metrics">{(data) => <>
            <Metrics definitions={riskDefinitions} data={data} />
            <p className="panel-caption">{data.observations} adjacent-session returns · Sharpe and Sortino require at least {data.minimumObservations} observations and a nonzero denominator.</p>
          </>}</DataState>
        </Panel>
      </div>
      <Panel title="Completed outcomes">
        <DataState resource={outcomes} label="Completed trades">{({ items, limit, total }) => <>
          <PortfolioTable rows={items} empty="No completed sell outcomes in this range." columns={ [
            ['market_data_timestamp', 'Session', (row) => marketDate(row.market_data_timestamp)], ['symbol', 'Symbol'],
            ['quantity', 'Shares closed'], ['removedCost', 'Cost removed', (row) => inr(row.removedCost)],
            ['realized_pnl', 'Realized P&L', (row) => <span className={movement(row.realized_pnl)}>{inr(row.realized_pnl)}</span>],
            ['holdingDays', 'Holding days', (row) => number(row.holdingDays)], ['outcome', 'Outcome'],
          ] } />
          <Pager {...{ page, total, limit }} setPage={setCurrentPage} />
        </>}</DataState>
      </Panel>
    </>}
    <TradingCalendar key={active?.sessionId ?? 'market'} />
  </>
}
