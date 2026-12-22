import { useState } from 'react'
import { ShieldOff } from 'lucide-react'
import { getRiskAlerts, getRiskReports } from '../api/guardianService'
import { DataState, EmptyState, PageTitle, Panel, timestamp, useResource } from '../components/Data'
import { Modal } from '../components/Trading'

const financialFields = [
  ['income', 'Monthly income'], ['expenses', 'Essential monthly expenses'],
  ['savings', 'Emergency savings'], ['liabilities', 'Outstanding liabilities'],
  ['capital', 'Allocated trading capital'], ['maxLoss', 'Maximum acceptable loss'],
]

export function GuardianStatus() {
  return <div className="guardian-status"><ShieldOff size={21} /><div><strong>Monitoring disabled</strong><p className="muted">Consent and monitoring services are unavailable.</p></div></div>
}

export function RiskAlert({ alert }) {
  return <article className="risk-alert"><strong>{alert.title}</strong><p>{alert.message}</p><small>{timestamp(alert.time)}</small></article>
}

export function RiskAlerts({ resource }) {
  return <DataState resource={resource} label="Risk alerts">{(data) => data.items?.length
    ? data.items.map((alert) => <RiskAlert key={alert.id} alert={alert} />)
    : <EmptyState>No risk alerts.</EmptyState>}</DataState>
}

export function FinancialQuestionnaire() {
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(null)
  function validate(event) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    if (!values.goals.trim()) {
      setError('Enter a financial goal.')
      return
    }
    if (Number(values.maxLoss) > Number(values.capital)) {
      setError('Maximum acceptable loss must be within allocated trading capital.')
      return
    }
    setError('')
    setPreview({ orders: values.orders === 'on', portfolio: values.portfolio === 'on',
      dailyLoss: values.dailyLoss, drawdown: values.drawdown, frequency: values.frequency, coolOff: values.coolOff })
  }
  return <Panel title="Financial onboarding">
    <form className="form-stack" onSubmit={validate} onChange={() => setError('')}>
      <p className="muted">Configuration preview only. Use fictional example amounts and goals. The preview stays in this form until you leave the page.</p>
      <div className="form-grid">
        {financialFields.map(([name, label]) => <label key={name}>{label}<input name={name} type="number" min={name === 'capital' ? '0.01' : '0'} step="0.01" required /></label>)}
        <label>Trading experience<select required name="experience" defaultValue=""><option value="">Select experience</option><option>New to trading</option><option>Under 2 years</option><option>2 years or more</option></select></label>
        <label>Is the trading capital borrowed?<select required name="borrowed" defaultValue=""><option value="">Select an answer</option><option>No</option><option>Yes</option></select></label>
      </div>
      <label>Financial goals<textarea name="goals" required maxLength={500} rows={3} /></label>
      <fieldset>
        <legend>Risk limits</legend>
        <div className="form-grid">
          <label>Daily loss limit<input type="number" name="dailyLoss" min="0.01" step="0.01" required /></label>
          <label>Maximum drawdown (%)<input type="number" name="drawdown" min="0.01" max="100" step="0.01" required /></label>
          <label>Maximum trades per day<input type="number" name="frequency" min="1" step="1" required /></label>
          <label>Cooling-off period (minutes)<input type="number" name="coolOff" min="0" step="1" required /></label>
        </div>
      </fieldset>
      <fieldset>
        <legend>Data access preview</legend>
        <label className="check"><input type="checkbox" name="orders" /> Paper orders and trade history</label>
        <label className="check"><input type="checkbox" name="portfolio" /> Virtual balances and profit/loss</label>
      </fieldset>
      {error && <p className="form-message" role="alert">{error}</p>}
      <div><button className="primary">Validate and preview configuration</button></div>
    </form>
    {preview && <Modal title="Guardian configuration preview" close={() => setPreview(null)}>
      <p>Preview only. Monitoring is disabled and no access has been granted.</p>
      <dl className="metrics">
        <div><dt>Paper order access</dt><dd>{preview.orders ? 'Selected' : 'Off'}</dd></div>
        <div><dt>Virtual account access</dt><dd>{preview.portfolio ? 'Selected' : 'Off'}</dd></div>
        <div><dt>Daily loss limit</dt><dd>{preview.dailyLoss}</dd></div>
        <div><dt>Maximum drawdown</dt><dd>{preview.drawdown}%</dd></div>
        <div><dt>Maximum trades per day</dt><dd>{preview.frequency}</dd></div>
        <div><dt>Cooling-off period</dt><dd>{preview.coolOff} minutes</dd></div>
      </dl>
    </Modal>}
  </Panel>
}

export default function Guardian() {
  const alerts = useResource(getRiskAlerts, false)
  const reports = useResource(getRiskReports, false)
  return <>
    <PageTitle title="Financial Guardian">Preview risk limits and data permissions for paper trading.</PageTitle>
    <div className="dashboard-grid">
      <div className="stack">
        <Panel title="Monitoring" action={<label className="check"><input type="checkbox" role="switch" checked={false} disabled /> Enable monitoring</label>}><GuardianStatus /></Panel>
        <FinancialQuestionnaire />
      </div>
      <div className="stack">
        <Panel title="Financial risk overview"><EmptyState>Risk assessment unavailable.</EmptyState></Panel>
        <Panel title="Trading behavior"><EmptyState>Behavior analysis and discipline score unavailable.</EmptyState></Panel>
        <Panel title="Risk alerts"><RiskAlerts resource={alerts} /></Panel>
        <Panel title="Historical risk reports"><DataState resource={reports} label="Historical risk reports">{() => <EmptyState>No reports.</EmptyState>}</DataState></Panel>
      </div>
    </div>
  </>
}
