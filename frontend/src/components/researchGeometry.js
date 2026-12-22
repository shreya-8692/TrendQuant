const styles = {
  candlestick: ['#a4a5db', 'rgba(164, 165, 219, 0.08)'],
  formation: ['#a686ee', 'rgba(166, 134, 238, 0.10)'],
  structure: ['#31a9c4', 'rgba(49, 169, 196, 0.10)'],
  zones: ['#ce9c48', 'rgba(206, 156, 72, 0.13)'],
  reward: ['#13a880', 'rgba(19, 168, 128, 0.12)'],
  risk: ['#e85462', 'rgba(232, 84, 98, 0.12)'],
}

export function drawResearchGeometry(context, rows, xFor, yFor, width) {
  for (const row of rows) {
    const [stroke, fill] = styles[row.category] ?? styles.structure
    context.strokeStyle = stroke
    context.fillStyle = fill
    const zone = row.zone
    if (zone) {
      const left = xFor(zone.from)
      const right = xFor(zone.to)
      const top = yFor(zone.high)
      const bottom = yFor(zone.low)
      if ([left, right, top, bottom].every(Number.isFinite) && right >= 0 && left <= width) {
        const zoneWidth = Math.max(2, right - left)
        const height = Math.max(1, bottom - top)
        context.fillRect(left, top, zoneWidth, height)
        if (row.category !== 'candlestick') context.strokeRect(left, top, zoneWidth, height)
      }
    }
    for (const path of row.paths ?? []) {
      const points = path.map(({ time, price }) => [xFor(time), yFor(price)])
      if (points.length < 2 || points.some((point) => !point.every(Number.isFinite)) ||
          points.every(([x]) => x < 0) || points.every(([x]) => x > width)) continue
      context.beginPath()
      points.forEach(([x, y], index) => index ? context.lineTo(x, y) : context.moveTo(x, y))
      context.stroke()
    }
  }
}

export function researchGeometry() {
  let attachment
  let rows = []
  const renderer = {
    draw(target) {
      if (!attachment || !rows.length) return
      const { chart, series } = attachment
      const scale = chart.timeScale()
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.lineWidth = 1
        drawResearchGeometry(context, rows, (time) => scale.timeToCoordinate(time),
          (price) => series.priceToCoordinate(price), mediaSize.width)
      })
    },
  }
  const views = [{ zOrder: () => 'bottom', renderer: () => renderer }]
  return {
    attached(parameters) { attachment = parameters },
    detached() { attachment = undefined },
    paneViews() { return views },
    setRows(value) {
      rows = value
      attachment?.requestUpdate()
    },
  }
}
