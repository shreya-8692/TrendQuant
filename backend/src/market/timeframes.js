export const DAY = 86_400
export const ranges = { '1d': 1, '5d': 5, '1w': 7, '1m': 30, '3m': 91, '6m': 183, ytd: null,
  '1y': 365, '3y': 1096, '5y': 1827, all: null }
export const intradayMinutes = { '1m': 1, '3m': 3, '5m': 5, '10m': 10, '15m': 15, '30m': 30, '45m': 45,
  '1h': 60, '2h': 120, '4h': 240 }
const aggregate = ['2d', '3d', '1w', '2w', '1mo', '3mo', '6mo', '1y']
export const providerCapabilities = Object.freeze({
  yahoo: {
    calendar: 'NSE/BSE observed sessions and reviewed dates',
    intervals: [
      ...Object.entries(intradayMinutes).map(([id, minutes]) => ({ id, label: minutes >= 60 ? minutes / 60 + 'h' : minutes + 'm',
        sourceInterval: 'provider intraday', stored: false, reason: 'No validated intraday feed is stored.' })),
      { id: '1d', label: '1 day', sourceInterval: '1d', stored: true },
      ...aggregate.map((id) => ({ id, label: ({
        '2d': '2 sessions', '3d': '3 sessions', '1w': '1 week', '2w': '2 weeks', '1mo': '1 month',
        '3mo': '3 months', '6mo': '6 months', '1y': '1 year',
      })[id], sourceInterval: '1d', stored: true })),
    ],
  },
})
export const storedIntervals = providerCapabilities.yahoo.intervals.filter((row) => row.stored).map((row) => row.id)
const dateKey = (time) => new Date(time * 1000).toISOString().slice(0, 10)
const seconds = (date) => {
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) return NaN
  const time = Date.parse(date + 'T00:00:00Z') / 1000
  return Number.isFinite(time) && dateKey(time) === date ? time : NaN
}
const mondayEpoch = seconds('1970-01-05')

export function bucket(time, interval) {
  if (['1w', '2w', '2d', '3d'].includes(interval)) {
    const step = (interval === '2w' ? 14 : 7) * DAY
    const start = mondayEpoch + Math.floor((time - mondayEpoch) / step) * step
    return [start, start + step]
  }
  const date = new Date(time * 1000)
  const width = { '1mo': 1, '3mo': 3, '6mo': 6, '1y': 12 }[interval]
  const month = Math.floor(date.getUTCMonth() / width) * width
  return [Date.UTC(date.getUTCFullYear(), month, 1) / 1000, Date.UTC(date.getUTCFullYear(), month + width, 1) / 1000]
}

function combine(bars, start, end, replay = false) {
  if (!bars.length || bars.some((bar) => bar.source !== bars[0].source || bar.priceAdjustment !== bars[0].priceAdjustment)) return null
  const first = bars[0]
  const last = bars.at(-1)
  return {
    time: start, endTime: end, sessionDate: last.sessionDate ?? dateKey(last.time), open: first.open, close: last.close,
    high: Math.max(...bars.map((bar) => bar.high)), low: Math.min(...bars.map((bar) => bar.low)),
    volume: bars.reduce((sum, bar) => sum + bar.volume, 0), source: first.source, priceAdjustment: first.priceAdjustment,
    availableAt: replay ? end : Math.max(end, ...bars.map((bar) => bar.availableAt)),
    storedAt: Math.max(end, ...bars.map((bar) => bar.storedAt ?? bar.availableAt)),
    openTime: first.openTime ?? first.time,
    completed: true, inputCount: bars.length,
  }
}

export function dailyAggregation(bars, calendar, interval, cutoff, replay = false, knownAt = new Map()) {
  const complete = bars.filter((bar) => bar.endTime <= cutoff && bar.availableAt <= cutoff)
  if (interval === '1d') return complete
  const known = [...new Set(calendar)].sort((a, b) => a - b)
  const byDate = new Map(complete.map((bar) => [bar.time, bar]))
  const groups = new Map()
  for (const date of known) {
    const [start, end] = bucket(date, interval)
    const group = groups.get(start) ?? { start, end, dates: [] }
    group.dates.push(date)
    groups.set(start, group)
  }
  const items = []
  const sessionCount = interval === '2d' ? 2 : interval === '3d' ? 3 : null
  for (const { start, end, dates } of groups.values()) {
    // A calendar bucket needs reference coverage on both sides. Never infer
    // which sessions were missing at the beginning or end of stored history.
    if (known[0] > start || (sessionCount == null && (end > cutoff || known.at(-1) < end))) continue
    for (let offset = 0; offset < dates.length; offset += sessionCount ?? dates.length) {
      const expected = dates.slice(offset, offset + (sessionCount ?? dates.length))
      if (sessionCount && expected.length < sessionCount || expected.some((date) => !byDate.has(date))) continue
      const members = expected.map((date) => byDate.get(date))
      const closed = sessionCount ? members.at(-1).endTime : end
      const later = sessionCount ? null : known.find((date) => date >= end)
      const referenced = sessionCount ? dates.slice(0, offset + sessionCount) : [...dates, later]
      const confirmation = Math.max(closed, ...referenced.map((date) => knownAt.get(date) ?? date + 36_000))
      if (confirmation > cutoff) continue
      const bar = combine(members, sessionCount ? expected[0] : start, closed, replay)
      if (bar) items.push({ ...bar, availableAt: Math.max(bar.availableAt, confirmation) })
    }
  }
  return items
}

// Reusable for future feeds supplying genuine, explicitly completed bars and
// authoritative dated session windows in Unix seconds. A shortened closing
// bucket is valid only when every expected base observation exists.
export function intradayAggregation(bars, sessions, baseMinutes, targetMinutes, cutoff) {
  if (!Number.isInteger(baseMinutes) || baseMinutes < 1 || !Number.isInteger(targetMinutes) ||
      targetMinutes < baseMinutes || targetMinutes % baseMinutes) return []
  const base = baseMinutes * 60
  const step = targetMinutes * 60
  const byTime = new Map(bars.filter((bar) => bar.completed && Number.isFinite(bar.availableAt) &&
    bar.availableAt <= cutoff).map((bar) => [bar.time, bar]))
  const result = []
  for (const { open, close, date } of sessions) {
    for (let start = open; start < Math.min(close, cutoff); start += step) {
      const end = Math.min(start + step, close)
      if (end > cutoff) break
      const members = []
      for (let cursor = start; cursor < end; cursor += base) {
        const bar = byTime.get(cursor)
        if (bar?.endTime !== Math.min(cursor + base, close)) break
        members.push(bar)
      }
      if (members.length !== Math.ceil((end - start) / base)) continue
      const aggregated = combine(members, start, end)
      if (aggregated) result.push({ ...aggregated, sessionDate: date })
    }
  }
  return result.sort((a, b) => a.time - b.time)
}

// Backward as-of join. The expected time can advance independently of the
// data, causing a missing higher-timeframe interval to return null.
export function alignTimeframes(base, higher, minimumEnd = () => -Infinity) {
  const eligible = higher.filter((bar) => bar.completed === true && Number.isFinite(bar.availableAt) &&
    Number.isFinite(bar.endTime) && bar.availableAt >= bar.endTime)
    .sort((a, b) => a.availableAt - b.availableAt)
  let cursor = 0
  let latest = null
  return [...base].sort((a, b) => a.availableAt - b.availableAt).map((row) => {
    const cutoff = row.availableAt
    const valid = row.completed === true && Number.isFinite(cutoff) && Number.isFinite(row.endTime) && cutoff >= row.endTime
    while (valid && cursor < eligible.length && eligible[cursor].availableAt <= cutoff) {
      const candidate = eligible[cursor++]
      if (!latest || candidate.endTime >= latest.endTime) latest = candidate
    }
    return { base: row, higher: valid && latest && latest.endTime >= minimumEnd(row) ? latest : null }
  })
}

export function calendarDates(rows, { tradingDays = '', holidays = '' } = {}, cutoff = Infinity) {
  const closed = new Set(holidays.split(',').map((value) => value.trim()))
  return [...new Set([...rows, ...tradingDays.split(',').map((value) => seconds(value.trim()))])]
    .filter((date) => Number.isFinite(date) && date + 36_000 <= cutoff && !closed.has(dateKey(date)))
}
