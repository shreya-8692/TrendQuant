import { bucket, dailyAggregation, intradayAggregation, intradayMinutes } from './timeframes.js'
import exchangeSessions from '../../../database/exchange_sessions.json' with { type: 'json' }

export const SESSION_OPEN = 13_500
export const SESSION_CLOSE = 36_000
export const sessionStart = (date) => Date.parse(`${date}T00:00:00Z`) / 1000

export function dailySessionBounds(time, exchange) {
  const date = new Date(time * 1000).toISOString().slice(0, 10)
  const config = exchangeSessions[exchange]
  const special = config?.special[date]
  const auctionClose = config && Number(date.slice(0, 4)) === config.year && date >= config.closingAuction.from
    ? config.closingAuction.closeUtcSeconds : SESSION_CLOSE
  return { openTime: time + (special?.openUtcSeconds ?? SESSION_OPEN),
    endTime: time + (special?.closeUtcSeconds ?? auctionClose) }
}

export function reviewedDailySessions(exchange, cutoff) {
  const config = exchangeSessions[exchange]
  if (!config) return []
  const holidays = new Set(config.holidays)
  const dates = []
  for (let time = sessionStart(`${config.year}-01-01`); time < sessionStart(`${config.year + 1}-01-01`); time += 86_400) {
    const day = new Date(time * 1000)
    const date = day.toISOString().slice(0, 10)
    if (dailySessionBounds(time, exchange).endTime > cutoff) break
    if (Object.hasOwn(config.special, date) || day.getUTCDay() > 0 && day.getUTCDay() < 6 && !holidays.has(date)) dates.push(time)
  }
  for (const date of Object.keys(config.special)) {
    const time = sessionStart(date)
    if (Number(date.slice(0, 4)) !== config.year && dailySessionBounds(time, exchange).endTime <= cutoff) dates.push(time)
  }
  return dates.sort((a, b) => a - b)
}

function regularHours(bars) {
  return [...new Set(bars.map(({ sessionDate }) => sessionDate))].map((date) => {
    const start = sessionStart(date)
    return { date, open: start + SESSION_OPEN, close: start + SESSION_CLOSE }
  })
}

export function candleSeries({ bars, native = {}, sessions, cutoff, replay, knownAt }, interval) {
  if (!replay && native[interval]?.length) return native[interval]
  const minutes = intradayMinutes[interval]
  if (!minutes) return dailyAggregation(bars, sessions, interval, cutoff, replay, knownAt)
  if (replay) return []
  const sources = Object.entries(intradayMinutes).filter(([id, size]) => minutes % size === 0 && native[id]?.length)
  for (const [id, size] of sources) {
    const matched = intradayAggregation(native[id], regularHours(native[id]), size, minutes, cutoff)
    if (matched.length) return matched
  }
  return []
}

export function contiguousRuns(series, inputs, interval, maxMissingDailySessions = 0) {
  const intradayDays = Object.entries(inputs.native ?? {}).flatMap(([id, rows]) => intradayMinutes[id]
    ? rows.map(({ sessionDate }) => sessionStart(sessionDate)) : [])
  const sessions = [...new Set([...inputs.sessions, ...intradayDays])].sort((a, b) => a - b)
  const sessionIndex = new Map(sessions.map((day, index) => [day, index]))
  const minutes = intradayMinutes[interval]
  const groupLength = interval === '2d' ? 2 : interval === '3d' ? 3 : 0
  const groupStarts = new Map()
  if (groupLength) {
    const weeks = Map.groupBy(sessions, (day) => bucket(day, interval)[0])
    for (const days of weeks.values()) {
      for (let index = 0; index + groupLength <= days.length; index += groupLength) {
        groupStarts.set(days[index], groupStarts.size)
      }
    }
  }
  const consecutive = (current, previous) => {
    const day = sessionStart(current.sessionDate)
    const priorDay = sessionStart(previous.sessionDate)
    if (minutes) return current.sessionDate === previous.sessionDate ? previous.endTime === current.time :
      previous.endTime === priorDay + SESSION_CLOSE && current.time === day + SESSION_OPEN &&
      sessionIndex.get(day) === sessionIndex.get(priorDay) + 1
    if (interval === '1d') {
      const elapsed = sessionIndex.get(current.time) - sessionIndex.get(priorDay)
      return elapsed >= 1 && elapsed <= maxMissingDailySessions + 1
    }
    if (groupLength) return groupStarts.get(current.time) === groupStarts.get(previous.time) + 1
    return bucket(previous.time, interval)[1] === bucket(current.time, interval)[0]
  }
  const runs = []
  for (const bar of series) {
    const run = runs.at(-1)
    const previous = run?.at(-1)
    if (previous && previous.source === bar.source && previous.priceAdjustment === bar.priceAdjustment && consecutive(bar, previous)) {
      run.push(bar)
    } else {
      runs.push([bar])
    }
  }
  return runs
}
