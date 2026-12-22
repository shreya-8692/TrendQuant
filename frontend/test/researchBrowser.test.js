import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'

const browser = process.env.TEST_TRENDQUANT_CHROME_URL
const frontend = process.env.TEST_TRENDQUANT_UI_URL

test('stock workspace renders genuine full-range model output and chart overlays', {
  skip: !(browser && frontend), timeout: 90_000,
}, async (t) => {
  const tabResponse = await fetch(new URL('/json/new?about:blank', browser), { method: 'PUT' })
  assert.ok(tabResponse.ok)
  const tab = await tabResponse.json()
  const socket = new WebSocket(tab.webSocketDebuggerUrl)
  const commands = new Map()
  const exceptions = []
  let requestId = 0
  let analysisResponse

  t.after(async () => {
    socket.close()
    await fetch(new URL('/json/close/' + tab.id, browser))
  })

  socket.addEventListener('message', ({ data }) => {
    const packet = JSON.parse(data)
    if (packet.method === 'Runtime.exceptionThrown') exceptions.push(packet.params.exceptionDetails)
    if (packet.method === 'Network.responseReceived' && packet.params.response.url.endsWith('/api/intelligence/analyze')) {
      analysisResponse = packet.params
    }
    const command = commands.get(packet.id)
    if (!command) return
    commands.delete(packet.id)
    if (packet.error) command.reject(new Error(packet.error.message))
    else command.resolve(packet.result)
  })
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++requestId
    commands.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true })
    assert.equal(result.exceptionDetails, undefined)
    return result.result.value
  }
  async function waitFor(expression, label) {
    for (let attempt = 0; attempt < 250; attempt++) {
      const value = await evaluate(expression)
      if (value) return value
      await sleep(250)
    }
    assert.fail('Timed out waiting for ' + label)
  }
  const button = (name) => `[...document.querySelectorAll("button")].find(button => button.textContent.trim() === ${JSON.stringify(name)})`
  const click = (name) => evaluate(`${button(name)}.click(); true`)
  const chart = `[...document.querySelectorAll('[aria-label="RELIANCE.NS 1d historical chart"] canvas')].map(canvas => canvas.toDataURL())`

  await Promise.all([send('Runtime.enable'), send('Network.enable'), send('Page.enable')])
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: new URL('/stocks/RELIANCE.NS', frontend).href })
  await waitFor(`${button('Analyze Pattern with AI')}?.disabled === false`, 'enabled analysis button')
  if (process.env.TEST_TRENDQUANT_LIVE === 'true') {
    await waitFor(`[...document.querySelectorAll("section.panel")].some(panel => panel.querySelector("h2")?.textContent ===
      "Live NSE quote" && panel.querySelector("time[datetime]"))`, 'fresh NSE tick')
  }
  if (process.env.TEST_TRENDQUANT_REFRESH === 'true') {
    await waitFor(`!!${button('Refresh Market Data')}`, 'market refresh button')
    await click('Refresh Market Data')
    await waitFor(`/Checked [1-9][0-9]* daily candles/.test(document.body.textContent) &&
      document.body.textContent.includes("Completed 5-minute close")`, 'genuine market data refresh')
  }
  const before = await waitFor(`(${chart}).length && (${chart})`, 'historical chart canvas')
  await click('Analyze Pattern with AI')
  await waitFor(`!!${button('AI Forecast')}`, 'analysis tabs')
  assert.equal(analysisResponse?.response.status, 200)
  const { body } = await send('Network.getResponseBody', { requestId: analysisResponse.requestId })
  const result = JSON.parse(body)
  assert.equal(result.symbol, 'RELIANCE.NS')
  assert.equal(result.interval, '1d')
  assert.ok(result.scan.candles > 32 && result.scan.cnnWindows > 0)
  assert.ok(result.scan.patterns.some((row) => row.paths?.length > 0))
  assert.ok(result.technical.some((row) => row.id === 'rsi' && row.status === 'observed'))
  for (const row of result.forecasts.filter((row) => row.status === 'available')) {
    assert.ok(Math.abs(1 - Object.values(row.probabilities).reduce((sum, value) => sum + value, 0)) < 1e-6)
  }
  assert.deepEqual(result.forecasts.map((row) => row.horizon), [1, 3, 5, 10, 20])
  assert.ok(result.forecasts.every((row) => row.status === 'available' && row.calibrated && row.dataCutoff))
  assert.equal(result.modelInput.status, 'ready')
  assert.equal(result.modelInput.validCandles, result.modelInput.requiredCandles)
  assert.ok(result.diagnostics.some((row) => row.key === 'freshness'))
  await waitFor(`document.querySelectorAll('[aria-label="Upcoming directional forecast"] progress').length === 3`, 'forecast bars')
  const rendered = await waitFor(`JSON.stringify(${chart}) !== ${JSON.stringify(JSON.stringify(before))} && (${chart})`, 'forecast layout redraw')
  await evaluate(`[...document.querySelectorAll("summary")].find(element => element.textContent === "Chart visibility").click(); true`)
  await evaluate(`[...document.querySelectorAll("label")].find(element => element.textContent.trim() === "Historical formation drawings").querySelector("input").click(); true`)
  await waitFor(`JSON.stringify(${chart}) !== ${JSON.stringify(JSON.stringify(rendered))}`, 'chart visibility redraw')
  await click('Technical Analysis')
  await waitFor(`document.querySelector('[aria-label="Technical Analysis"]').textContent.includes("Relative Volume")`, 'indicator values')
  await click('Chart Patterns')
  await waitFor(`document.querySelector('[aria-label="Chart Patterns"] tbody button') != null`, 'pattern table')
  await evaluate(`document.querySelector('[aria-label="Chart Patterns"] tbody button').click(); true`)
  await waitFor(`document.body.textContent.includes("Formation start")`, 'annotation details dialog')
  assert.deepEqual(exceptions, [])
})
