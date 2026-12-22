const probabilityFormat = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 })
export const probability = (value) => value == null || !Number.isFinite(Number(value)) ? '—' : probabilityFormat.format(value)
export const actionable = new Set(['BUY', 'SELL', 'EXIT'])

export function visibleBars(bars, viewport) {
  return viewport ? bars.filter(({ time }) => viewport.from <= time && time <= viewport.to) : bars
}

export function visibleSignals(items, bars, filters) {
  const times = new Set(bars.map(({ time }) => time))
  const comparable = items.filter((signal) => times.has(signal.chartTime) && signal.forecast?.calibrated &&
    signal.forecast.horizon === filters.horizon && signal.forecast.probability >= filters.minimum &&
    (filters.kind === 'any' || filters.kind === signal.type) &&
    (filters.category === 'any' || signal.patterns?.some((item) => item.category === filters.category)))
  const groups = new Map()
  for (const item of comparable) {
    const key = `${item.type}:${item.forecast.modelId}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return [...groups.values()].flatMap((group) => group.sort((a, b) => b.forecast.probability - a.forecast.probability))
}

export function overlays(result, history, signals, bars, filters) {
  const times = new Set(bars.map(({ time }) => time))
  const markers = []
  const entries = new Map()
  const colors = { BUY: '#13a880', SELL: '#e85462', EXIT: '#e85462' }
  const matches = (row) => row.category !== 'none' && (filters.category === 'any' || filters.category === row.category)
  const signalTimes = new Set(signals.map((row) => row.chartTime))
  const used = new Map()

  function add(id, time, style, entry) {
    if (!times.has(time)) return
    markers.push({ id, time, ...style })
    entries.set(id, entry)
  }

  for (const row of signals) {
    if (!actionable.has(row.type) || used.has(row.chartTime)) continue
    add('signal-' + row.id, row.chartTime, {
      position: row.type === 'BUY' ? 'belowBar' : 'aboveBar', shape: row.type === 'BUY' ? 'arrowUp' : 'arrowDown',
      color: colors[row.type], text: row.type + ' ' + probability(row.forecast.probability),
    }, { signal: row })
    used.set(row.chartTime, 'signal-' + row.id)
  }
  if (result?.scan) {
    const visibility = filters.visibility
    const historyRows = visibleSignals(result.historicalSignals.markers, bars, filters)
    for (const row of historyRows) {
      if (!visibility.signals || visibility.historical === false || !actionable.has(row.type) || used.has(row.chartTime)) continue
      add('historical-' + row.chartTime, row.chartTime, {
        position: row.type === 'BUY' ? 'belowBar' : 'aboveBar', shape: row.type === 'BUY' ? 'arrowUp' : 'arrowDown',
        color: colors[row.type], text: row.type,
      }, { historicalSignal: row })
      used.set(row.chartTime, 'historical-' + row.chartTime)
    }
    const groups = new Map()
    const patterns = result.scan.patterns.filter((row) => matches(row) && !visibility.hiddenFamilies.includes(row.family))
    const annotations = [
      ...(visibility.patternMarkers ? patterns : []),
      ...result.structure.filter((row) => row.category === 'zones' ? visibility.zones : visibility.structure),
    ]
    for (const row of annotations) {
      if (row.chartTime < bars[0]?.time || row.chartTime > bars.at(-1)?.time) continue
      if (!groups.has(row.chartTime)) groups.set(row.chartTime, [])
      groups.get(row.chartTime).push(row)
    }
    for (const [time, rows] of groups) {
      const key = used.get(time)
      if (key) {
        entries.get(key).annotations = rows
        continue
      }
      const structure = rows.find(({ name }) => /Breakout|Breakdown|Break of structure|Change of character/.test(name))
      if (!visibility.patternMarkers && !structure) continue
      add('annotations-' + time, time, { position: 'aboveBar', shape: 'square', color: structure ? '#31a9c4' : '#8d9aba',
        text: structure?.name, size: 0.65 }, { annotations: rows })
      used.set(time, 'annotations-' + time)
    }
    const signal = [...used.values()].map((id) => entries.get(id))
      .map((entry) => entry?.signal ?? entry?.historicalSignal)
      .reduce((latest, row) => row?.levels && (!latest || row.chartTime > latest.chartTime) ? row : latest, null)
    const levels = signalLevels(signal, visibility)
    const geometry = [...new Set([...annotations, ...(visibility.patterns ? patterns.filter(({ category }) => category === 'formation') : [])])]
      .filter((row) => row.paths?.length || row.zone)
    if (signal?.levels?.entryHigh) {
      const { entryHigh, entryLow, stop, target } = signal.levels
      const end = bars.at(-1)?.time
      if (signal.chartTime < end && visibility.entry && visibility.target && visibility.stop &&
        [entryHigh, entryLow, stop, target].every(Number.isFinite)) {
        geometry.push({ zone: { from: signal.chartTime, to: end, low: entryHigh, high: target }, category: 'reward' },
          { zone: { from: signal.chartTime, to: end, low: stop, high: entryLow }, category: 'risk' })
      }
    }
    return {
      markers, entries,
      geometry,
      levels: [...levels, ...(visibility.levels ? [['Support', result.features?.support], ['Resistance', result.features?.resistance]]
        .filter(([, price]) => Number.isFinite(price) && price > 0) : [])],
    }
  }
  if (filters.visibility && !filters.visibility.patternMarkers) {
    const signal = signals.findLast((row) => row.levels && used.has(row.chartTime))
    return { markers, entries, geometry: [], levels: signalLevels(signal, filters.visibility) }
  }
  if (filters.kind === 'any') {
    const archiveTimes = new Set(result?.chartTime == null ? [] : [result.chartTime])
    for (const row of history?.predictions ?? []) {
      if (archiveTimes.has(row.chartTime) || signalTimes.has(row.chartTime)) continue
      if (row.forecast?.calibrated && row.forecast.probability >= filters.minimum &&
          (filters.category === 'any' || row.patterns?.some(matches))) {
        add('prediction-' + row.id, row.chartTime, { position: 'aboveBar', shape: 'circle', color: '#578ff4',
          text: row.forecast.direction + ' ' + probability(row.forecast.probability) }, { archive: row })
        archiveTimes.add(row.chartTime)
      }
    }
    for (const row of history?.patterns ?? []) {
      if (archiveTimes.has(row.chartTime) || signalTimes.has(row.chartTime)) continue
      const top = row.patterns?.find(matches)
      if (!top) continue
      add('pattern-' + row.id, row.chartTime, { position: 'aboveBar', shape: 'circle', color: '#9b79df', text: top.name }, { archive: row })
      archiveTimes.add(row.chartTime)
    }
  }
  const top = result?.patterns?.find(matches)
  if (top && filters.kind === 'any') {
    add('latest-analysis', result.chartTime, { position: 'aboveBar', shape: 'circle', color: '#9b79df',
      text: (result.historic ? 'Retrospective · ' : '') + top.name }, {})
    const start = Date.parse(top.startTime) / 1000
    if (start < result.chartTime) add('pattern-start', start, { position: 'aboveBar', shape: 'square',
      color: '#9b79df', text: 'Pattern start' }, {})
  }
  if (filters.kind === 'any' && !top && result?.forecast?.calibrated && result.forecast.probability >= filters.minimum) {
    add('latest-analysis', result.chartTime, { position: 'aboveBar', shape: 'circle', color: '#578ff4',
      text: result.forecast.direction + ' ' + probability(result.forecast.probability) }, {})
  }
  const signal = signals.find((row) => row.id === result?.signal?.id)
  const levels = signal?.levels
  const context = filters.kind === 'any' ? result?.features : signal?.features
  return { markers, entries, levels: [
    ['Pattern level', filters.kind === 'any' ? top?.level : null],
    ['Support', context?.support], ['Resistance', context?.resistance],
    ['Entry low', levels?.entryLow], ['Entry high', levels?.entryHigh],
    ['Research stop', levels?.stop], ['Research target', levels?.target],
  ].filter(([, price]) => Number.isFinite(price) && price > 0) }
}

function signalLevels(signal, visibility) {
  const levels = signal?.levels
  return [
    ['Entry low', visibility.entry && levels?.entryLow], ['Entry high', visibility.entry && levels?.entryHigh],
    ['Exit reference', visibility.entry && levels?.reference], ['Stop-loss', visibility.stop && levels?.stop, '#e85462'],
    ['Take-profit', visibility.target && levels?.target, '#13a880'],
  ].filter(([, price]) => Number.isFinite(price) && price > 0)
}
