import { useCallback, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getModelMetrics, getModels, getSignalPerformance } from '../api/intelligenceService'
import { stockPath } from '../api/stockService'
import { DataState, EmptyState, PageTitle, Panel, PortfolioTable, marketDate, marketFetchedAt, number, useResource } from '../components/Data'
import { probability } from '../components/researchChart'

const architectures = { cnn: 'CNN', lstm: 'LSTM', 'cnn-lstm': 'CNN-LSTM', gru: 'GRU' }
const statuses = { research_only: 'Research only', evaluated: 'Evaluated', signal_eligible: 'Signal eligible' }
const baselineNames = { logistic: 'Logistic regression', randomForest: 'Random forest', coreOnlyLogistic: 'Logistic regression (core features)',
  standardLogistic: 'Logistic regression (standard features)', majority: 'Most frequent class', trendRule: 'Trend rule',
  emaCrossover: 'EMA crossover', xgboost: 'XGBoost' }
const classColumns = [
  ['id', 'Class'], ['support', 'Examples', (row) => number(row.support)],
  ['precision', 'Precision', (row) => probability(row.precision)], ['recall', 'Recall', (row) => probability(row.recall)],
  ['f1', 'F1', (row) => number(row.f1)],
]
const rowsByClass = (classes) => Object.entries(classes ?? {}).map(([id, values]) => ({ id, ...values }))
const interval95 = (range) => range ? range.map(probability).join(' – ') : '—'

function PatternResults({ test }) {
  return <>
    <PatternScores title="Agreement with rule-generated labels" results={test.weakRuleAgreement} samples={test.samples} />
    <PatternScores title="Independently reviewed labels" results={test.independentReview} samples={test.independentReviewedCount} />
    {test.unseenInstruments && <PatternScores title="Rule agreement on unseen instruments"
      results={test.unseenInstruments.weakRuleAgreement} samples={test.unseenInstruments.samples} />}
  </>
}

function PatternScores({ title, results, samples }) {
  return <Panel title={title}>{results ? <>
    <dl className="metrics panel-body">
      <div><dt>Held-out examples</dt><dd>{number(samples)}</dd></div>
      <div><dt>Exact label match</dt><dd>{probability(results.exactMatch)}</dd></div>
      {results.exactMatch95 && <div><dt>95% session-block interval</dt><dd>{interval95(results.exactMatch95)}</dd></div>}
      <div><dt>Mean class balanced accuracy</dt><dd>{probability(results.balancedAccuracy)}</dd></div>
      <div><dt>Macro F1</dt><dd>{number(results.macroF1)}</dd></div>
    </dl>
    <PortfolioTable rows={rowsByClass(results.classes)} columns={classColumns} />
  </> : <EmptyState>No held-out results for these labels.</EmptyState>}</Panel>
}

function DirectionResults({ model, test, validation, backtest, requestedHorizon }) {
  const horizons = Object.keys(test.direction ?? {})
  const [selected, setSelected] = useState(requestedHorizon)
  const horizon = horizons.includes(selected) ? selected : horizons[0]
  const result = test.direction?.[horizon]
  if (!result) return <Panel title="Directional forecast"><EmptyState>No held-out forecast results.</EmptyState></Panel>
  const baselines = Object.entries(test.baselines ?? {}).flatMap(([id, values]) =>
    values[horizon] ? [{ id, name: baselineNames[id] ?? id, ...values[horizon] }] : [])
  const reliability = Object.entries(result.reliability ?? {}).flatMap(([side, bins]) =>
    bins.map((bin, index) => ({ id: `${side}:${index}`, side, ...bin })))
  const thresholds = Object.entries(validation.calibration?.confidenceThresholds?.[horizon] ?? {}).flatMap(([side, check]) =>
    check.curve.map((row) => ({ id: `${side}:${row.threshold}`, side, ...row })))
  const thresholdsHeldOut = Object.entries(test.confidenceThresholds?.[horizon] ?? {}).flatMap(([side, check]) =>
    check.curve.map((row) => ({ id: `${side}:${row.threshold}`, side, ...row })))
  const unseen = test.unseenInstruments?.direction?.[horizon]
  const replay = backtest[horizon]
  const correct = result.confusion?.reduce((sum, row, index) => sum + row[index], 0)
  const outcomes = Object.entries(test.outcomes?.[horizon] ?? {}).map(([id, row]) => ({ id, ...row }))
  return <>
    <Panel title="Directional forecast" action={<label>Horizon <select value={horizon} onChange={(event) => setSelected(event.target.value)}>
      {horizons.map((value) => <option key={value} value={value}>{value} candles</option>)}
    </select></label>}>
      <dl className="metrics panel-body">
        <div><dt>Held-out examples</dt><dd>{number(test.samples)}</dd></div>
        <div><dt>Directional accuracy</dt><dd>{probability(result.accuracy)}</dd></div>
        <div><dt>Correct / incorrect</dt><dd>{number(correct)} / {number(test.samples - correct)}</dd></div>
        {result.accuracy95 && <div><dt>95% session-block interval</dt><dd>{interval95(result.accuracy95)}</dd></div>}
        <div><dt>Macro F1</dt><dd>{number(result.macroF1)}</dd></div>
        <div><dt>Balanced accuracy</dt><dd>{probability(result.balancedAccuracy)}</dd></div>
        <div><dt>Brier score</dt><dd>{number(result.brier)}</dd></div>
        <div><dt>Log loss</dt><dd>{number(result.logLoss)}</dd></div>
        <div><dt>Paper signal eligibility</dt><dd>{model.horizonValidation?.[horizon]?.signalsEligible ? 'Eligible' : 'Unavailable'}</dd></div>
        {unseen && <div><dt>Unseen-instrument macro F1 ({number(test.unseenInstruments.samples)} examples)</dt><dd>{number(unseen.macroF1)}</dd></div>}
      </dl>
      <PortfolioTable rows={rowsByClass(result.classes)} columns={classColumns} />
      {result.confusion && <details className="panel-body"><summary>Confusion matrix</summary>
        <PortfolioTable rows={result.confusion.map(([bearish, sideways, bullish], i) =>
          ({ id: ['bearish', 'sideways', 'bullish'][i], bearish, sideways, bullish }))}
          columns={[['id', 'Observed'], ['bearish', 'Predicted bearish'], ['sideways', 'Predicted sideways'], ['bullish', 'Predicted bullish']]} />
      </details>}
      {Object.entries(test.breakdown ?? {}).map(([kind, rows]) => <details key={kind} className="panel-body">
        <summary>{kind === 'bySymbol' ? 'Performance by stock' : 'Performance by market regime'}</summary>
        <PortfolioTable rows={rows} columns={[['id', 'Group'], ['samples', 'Examples'],
          ['accuracy', 'Accuracy', (row) => probability(row.accuracy[horizon])]]} />
      </details>)}
    </Panel>
    {!!outcomes.length && <Panel title="Held-out outcome models">
      <PortfolioTable rows={outcomes} columns={[['id', 'Outcome'], ['metric', 'Metric', (row) => row.metric ?? 'Log loss'],
        ['error', 'Model', (row) => number(row.error ?? row.logLoss)], ['baseline', 'Baseline', (row) => number(row.baseline)],
        ['ambiguous', 'Ambiguous or unavailable', (row) => number(row.ambiguousOrUnavailable)]]} />
    </Panel>}
    {!!baselines.length && <Panel title="Held-out baselines">
      <PortfolioTable rows={baselines} columns={[
        ['name', 'Baseline'], ['macroF1', 'Macro F1', (row) => number(row.macroF1)],
        ['balancedAccuracy', 'Balanced accuracy', (row) => probability(row.balancedAccuracy)],
        ['brier', 'Brier score', (row) => number(row.brier)], ['logLoss', 'Log loss', (row) => number(row.logLoss)],
      ]} />
    </Panel>}
    {reliability.length > 0 && <Panel title="Probability calibration">
      <details className="panel-body">
        <summary>Held-out reliability by direction</summary>
        <PortfolioTable rows={reliability} columns={[
          ['side', 'Direction'], ['count', 'Examples', (row) => number(row.count)],
          ['probability', 'Mean probability', (row) => probability(row.probability)],
          ['frequency', 'Observed frequency', (row) => probability(row.frequency)],
        ]} />
      </details>
      {thresholds.length > 0 && <ThresholdTable rows={thresholds} label="Calibration thresholds" />}
      {thresholdsHeldOut.length > 0 && <ThresholdTable rows={thresholdsHeldOut} label="Held-out threshold results" />}
    </Panel>}
    {replay && <Panel title="Forecast confidence replay">
      <p className="panel-caption">{replay.label} · Next eligible open · Simulated fees and slippage</p>
      <dl className="metrics panel-body">
        <div><dt>Qualifying held-out signals</dt><dd>{number(replay.selectedThreshold?.qualifyingSignals ?? 0)}</dd></div>
        <div><dt>Evaluated trades at the selected threshold</dt><dd>{number(replay.selectedThreshold?.executedTrades ?? 0)}</dd></div>
      </dl>
      <PortfolioTable rows={replay.confidenceScenarios.filter(Boolean).map((row) => ({ ...row, id: row.threshold }))} columns={[
        ['threshold', 'Confidence', (row) => probability(row.threshold)], ['qualifyingSignals', 'Candidates'], ['executedTrades', 'Simulated trades'],
        ['winRate', 'Win rate', (row) => probability(row.winRate)], ['netReturn', 'Net return', (row) => probability(row.netReturn)],
        ['maximumDrawdown', 'Drawdown', (row) => probability(row.maximumDrawdown)], ['profitFactor', 'Profit factor', (row) => number(row.profitFactor)],
      ]} />
    </Panel>}
  </>
}

function ThresholdTable({ rows, label }) {
  return <details className="panel-body"><summary>{label}</summary>
    <PortfolioTable rows={rows} columns={[
      ['side', 'Direction'], ['threshold', 'Confidence', (row) => probability(row.threshold)], ['count', 'Candidates'],
      ['coverage', 'Coverage', (row) => probability(row.coverage)], ['precision', 'Precision', (row) => probability(row.precision)],
      ['precisionLower95', 'Precision lower bound', (row) => probability(row.precisionLower95)],
    ]} />
  </details>
}

function Evaluation({ modelId, requestedHorizon }) {
  const load = useCallback((signal) => getModelMetrics(modelId, signal), [modelId])
  const resource = useResource(load)
  return <DataState resource={resource} label="Model evaluation">{({ model, metrics, training }) => <>
    <Panel title="Model details">
      <dl className="metrics panel-body">
        <div><dt>Evaluation status</dt><dd>{statuses[model.validationStatus]}</dd></div>
        <div><dt>Trained</dt><dd>{marketFetchedAt(model.trainedAt)}</dd></div>
        <div><dt>Training data cutoff</dt><dd>{marketFetchedAt(model.inputCutoff)}</dd></div>
        <div><dt>Dataset version</dt><dd>{model.datasetVersion}</dd></div>
        <div><dt>Feature schema</dt><dd>{model.featureVersion}</dd></div>
        <div><dt>Input sequence</dt><dd>{model.sequenceLength} candles · {model.interval}</dd></div>
        <div><dt>Training epochs</dt><dd>{number(training?.epochsUsed)}</dd></div>
        <div><dt>Walk-forward folds</dt><dd>{number(metrics.walk_forward?.folds?.length)}</dd></div>
      </dl>
      {model.retrospective && <p className="panel-caption">This retrospective evaluation used modeled historical release times.</p>}
    </Panel>
    {model.task === 'pattern' ? <PatternResults test={metrics.test ?? {}} /> :
      <DirectionResults key={`${modelId}:${requestedHorizon}`} model={model} test={metrics.test ?? {}}
        validation={metrics.validation ?? {}} backtest={metrics.backtest ?? {}} requestedHorizon={requestedHorizon} />}
  </>}</DataState>
}

export default function Intelligence() {
  const registry = useResource(getModels)
  const performance = useResource(getSignalPerformance)
  const [params, setParams] = useSearchParams()
  const requested = params.get('model')
  return <>
    <PageTitle title="TrendQuant Alpha V2" action={<Link className="button" to="/markets">Find a stock</Link>} />
    <DataState resource={registry} label="Local research service">{({ items, coverage }) => {
      const selected = items.find(({ id }) => id === requested) ?? items[0]
      return <>
        <Panel title="Model evaluation">{selected ? <div className="filters">
          <label>Registered model <select value={selected.id} onChange={(event) => setParams({ model: event.target.value })}>
            {items.map((model) => <option key={model.id} value={model.id}>
              {architectures[model.architecture]} · {model.task === 'pattern' ? 'Recognition' : 'Forecast'} · {model.interval} · {marketFetchedAt(model.trainedAt)}
            </option>)}
          </select></label>
        </div> : <EmptyState>No research models are registered.</EmptyState>}</Panel>
        {selected && <Evaluation modelId={selected.id} requestedHorizon={params.get('horizon')} />}
        <Panel title="Recorded paper signal performance">
          <DataState resource={performance} label="Paper signal evaluation">{({ items: performanceRows }) =>
            <PortfolioTable rows={performanceRows.map((row) => ({ ...row, id: [row.interval, row.symbol, row.regime].join('/') }))}
              empty="No current-market paper signal results are available." columns={[
                ['interval', 'Interval', (row) => row.interval ?? 'All'],
                ['group', 'Group', (row) => row.symbol ?? row.regime ?? 'All stocks and regimes'],
                ['generated', 'Generated'], ['evaluated', 'Evaluated'],
                ['wins', 'Win rate', (row) => probability(row.evaluated ? row.wins / row.evaluated : null)],
                ['averageNetReturn', 'Mean net return', (row) => probability(row.averageNetReturn)],
                ['profitFactor', 'Profit factor', (row) => number(row.profitFactor)],
              ]} />}</DataState>
        </Panel>
        <Panel title="Stored research observations">
          <PortfolioTable rows={coverage.map((row) => ({ ...row, id: `${row.stock_id}:${row.interval}` }))}
            empty="No eligible stored observations." columns={[
            ['symbol', 'Symbol', (row) => <Link to={stockPath(row.symbol)}>{row.symbol}</Link>], ['exchange', 'Exchange'], ['interval', 'Interval'],
            ['candles', 'Candles', (row) => number(row.candles)], ['first', 'First session', (row) => marketDate(row.first)],
            ['last', 'Latest session', (row) => marketDate(row.last)],
          ]} />
        </Panel>
      </>
    }}</DataState>
  </>
}
