import { useEffect, useRef, useState } from 'react'
import { segments, seriesOf, type ChartRange, type DayRow, type DaySeries } from './day-view'

const HEIGHT = 170
const TOP = 12
const BOTTOM = 22
const LEFT = 48
const RIGHT = 48
const LABEL_WIDTH = 74
/** Matches w-52 on the tooltip. */
const TOOLTIP_WIDTH = 208

/** Round gridline values from 0 up to at least `max`, about four of them. */
function ticksTo(max: number): number[] {
  const rough = Math.max(max, 4) / 4
  const size = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map((m) => m * size).find((s) => s >= rough)!
  return Array.from({ length: Math.ceil(Math.max(max, 4) / step) + 1 }, (_, i) => i * step)
}

/** One series by day: the median as a line, P10–P90 as a band, days off in grey. */
export default function DayChart({ rows, series = { kind: 'open' } }: { rows: DayRow[]; series?: DaySeries }) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [hover, setHover] = useState<number | null>(null)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const { range, cell, format, percent } = seriesOf(series)
  const ranges = rows.map(range)
  // % busy is always shown from 0% to 100%, so two steps can be compared by eye.
  const ticks = percent ? [0, 0.25, 0.5, 0.75, 1] : ticksTo(Math.max(0, ...ranges.map((r) => r.p90).filter(Number.isFinite)))
  const top = ticks[ticks.length - 1]
  const slot = Math.max(0, width - LEFT - RIGHT) / rows.length
  const x = (i: number): number => LEFT + (i + 0.5) * slot
  const y = (v: number): number => TOP + (HEIGHT - TOP - BOTTOM) * (1 - v / top)
  const parts = segments(ranges.map((r) => r.p50))
  const line = (days: number[], value: (r: ChartRange) => number): string[] => days.map((i) => `${x(i)},${y(value(ranges[i]))}`)
  const labelEvery = Math.max(1, Math.ceil(LABEL_WIDTH / Math.max(slot, 1)))
  const shown = parts.flat()
  // The dot and label sit on the last day with a figure.
  const last = shown.length > 0 ? shown[shown.length - 1] : null
  const dot = hover !== null && Number.isFinite(ranges[hover].p50) ? hover : last
  const at = hover === null ? null : rows[hover]
  const name = series.kind === 'open' ? 'Open work at the end of each day' : `% busy at ${series.label} each day`

  return (
    <div ref={box} className="relative" style={{ height: HEIGHT }}>
      {width > 0 && (
        <svg
          width={width} height={HEIGHT} role="img" aria-label={`${name}. The table below has the same numbers.`}
          onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => {
            if (slot === 0) return
            const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - LEFT) / slot)
            setHover(Math.min(rows.length - 1, Math.max(0, i)))
          }}
        >
          {rows.map((r, i) => r.dayOff && (
            <rect key={r.day} x={LEFT + i * slot} y={TOP} width={slot} height={HEIGHT - TOP - BOTTOM} className="fill-gray-700" opacity={0.6} />
          ))}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={LEFT} x2={width - RIGHT} y1={y(t)} y2={y(t)} className="stroke-gray-700" />
              <text x={LEFT - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-gray-400 text-[11px]">{format(t)}</text>
            </g>
          ))}
          {rows.map((r, i) => i % labelEvery === 0 && (
            <text key={r.day} x={x(i)} y={HEIGHT - 6} textAnchor="middle" className="fill-gray-400 text-[11px]">{r.date || `Day ${r.day}`}</text>
          ))}
          {parts.map((days) => (
            <polygon key={`band ${days[0]}`} points={[...line(days, (r) => r.p90), ...line(days, (r) => r.p10).reverse()].join(' ')} fill="rgb(var(--series-1))" opacity={0.18} />
          ))}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={TOP} y2={HEIGHT - BOTTOM} className="stroke-gray-500" />}
          {parts.filter((days) => days.length === 1).map(([i]) => (
            <g key={`alone ${i}`}>
              <line x1={x(i)} x2={x(i)} y1={y(ranges[i].p10)} y2={y(ranges[i].p90)} stroke="rgb(var(--series-1))" strokeWidth={6} opacity={0.18} />
              <circle cx={x(i)} cy={y(ranges[i].p50)} r={2.5} fill="rgb(var(--series-1))" />
            </g>
          ))}
          {parts.map((days) => (
            <polyline key={`line ${days[0]}`} points={line(days, (r) => r.p50).join(' ')} fill="none" stroke="rgb(var(--series-1))" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {dot !== null && <circle cx={x(dot)} cy={y(ranges[dot].p50)} r={4} fill="rgb(var(--series-1))" strokeWidth={2} className="stroke-gray-800" />}
          {last !== null && <text x={x(last) + 10} y={y(ranges[last].p50)} dy="0.32em" className="fill-ink text-xs font-semibold">{cell(rows[last]).mid}</text>}
        </svg>
      )}
      {at && hover !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 w-52 rounded border border-gray-600 bg-gray-800 px-3 py-2 text-xs text-ink shadow-lg"
          style={{ left: x(hover) + 12 + TOOLTIP_WIDTH > width ? x(hover) - 12 - TOOLTIP_WIDTH : x(hover) + 12 }}
        >
          <div className="font-semibold">Day {at.day}{at.date && `, ${at.date}`}</div>
          {at.dayOff && <div className="text-gray-400">Nobody at work</div>}
          {series.kind === 'busy' && (
            <div>Busy at {series.label}: {cell(at).mid}{cell(at).spread && ` (${cell(at).spread})`}</div>
          )}
          <div>Open at end: {at.open.mid}{at.open.spread && ` (${at.open.spread})`}</div>
          <div>Arrived: {at.arrived.mid}</div>
          <div>Finished: {at.finished.mid}</div>
        </div>
      )}
    </div>
  )
}
