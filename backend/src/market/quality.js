const ist = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function sessionStatus(at = new Date(), holidays = '', tradingDays = '') {
  const parts = Object.fromEntries(ist.formatToParts(at).map(({ type, value }) => [type, value]))
  const date = `${parts.year}-${parts.month}-${parts.day}`
  const configuredClosed = holidays.split(',').map((value) => value.trim()).includes(date)
  const configuredOpen = tradingDays.split(',').map((value) => value.trim()).includes(date)
  const clock = Number(parts.hour) * 60 + Number(parts.minute)
  let state = 'unknown'
  if (configuredClosed || (!configuredOpen && ['Sat', 'Sun'].includes(parts.weekday))) state = 'closed'
  else if (configuredOpen) state = clock >= 555 && clock < 930 ? 'open' : 'closed'
  const labels = { unknown: 'Session status unknown', closed: 'Market closed', open: 'Market open' }
  return { state, label: labels[state], timezone: 'Asia/Kolkata', date, checkedAt: at.toISOString() }
}

export function dataQuality(observedAt, fetchedAt, now = Date.now(), staleHours = 96) {
  if (!observedAt) return 'unavailable'
  if (now - new Date(observedAt).getTime() > staleHours * 3_600_000 ||
      !fetchedAt || now - new Date(fetchedAt).getTime() > 36 * 3_600_000) return 'stale'
  return 'last_available'
}

export function observation(row) {
  const { observedAt, fetchedAt } = row
  return {
    ...row,
    classification: observedAt ? 'Historical daily close' : null,
    quality: dataQuality(observedAt, fetchedAt, Date.now(), Number(process.env.MARKET_STALE_HOURS || 96)),
  }
}
