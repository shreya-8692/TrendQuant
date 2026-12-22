import { useState } from 'react'
import { read } from '../api/api'
import { PageTitle, Panel } from '../components/Data'

const labels = { ok: 'Connected', unavailable: 'Unavailable', not_configured: 'Not configured', unknown: 'Unknown' }

export default function Settings() {
  const [result, setResult] = useState(null)
  const [checking, setChecking] = useState(false)
  async function checkServices() {
    setChecking(true)
    const [backend, dependencies] = await Promise.allSettled([read('/health'), read('/health/status')])
    const service = backend.value
    const report = dependencies.value
    setResult({
      backend: service?.service === 'backend' && service.status === 'ok' ? 'ok' : 'unavailable',
      dependencies: report?.service === 'backend' ? report.dependencies : null,
      checkedAt: new Date(),
    })
    setChecking(false)
  }
  const services = [
    ['Express API', result?.backend], ['FastAPI ML engine', result?.dependencies?.mlEngine], ['PostgreSQL', result?.dependencies?.postgresql],
  ]
  return <>
    <PageTitle title="Settings" />
    <Panel title="Service connectivity" action={<button className="primary" onClick={checkServices} disabled={checking}>{checking ? 'Checking…' : 'Check services'}</button>}>
      <div className="panel-body" aria-live="polite" aria-busy={checking}>
        <dl className="metrics">{services.map(([label, status]) => <div key={label}><dt>{label}</dt><dd>{labels[status] ?? (result ? 'Unknown' : 'Awaiting check')}</dd></div>)}</dl>
        {result && <p className="muted">Last checked <time dateTime={result.checkedAt.toISOString()}>{result.checkedAt.toLocaleTimeString()}</time></p>}
      </div>
    </Panel>
  </>
}
