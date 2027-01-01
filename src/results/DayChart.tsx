import { useEffect, useRef, useState } from 'react'
import type { DayRow } from './day-view'
import { formatCount } from './results-view'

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

/**
 * Open work at the end of each day: the median as a line, P10–P90 as a band, days off in grey.
 * `before` is another run of the same days, drawn as a dashed line to compare with.
 */
export default function DayChart({ rows, before }: { rows: DayRow[]; before?: DayRow[] }) {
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

  const ticks = ticksTo(Math.max(...rows.map((r) => r.openRange.p90), ...(before ?? []).map((r) => r.openRange.p50)))
  const top = ticks[ticks.length - 1]
  const slot = Math.max(0, width - LEFT - RIGHT) / rows.length
  const x = (i: number): number => LEFT + (i + 0.5) * slot
  const y = (v: number): number => TOP + (HEIGHT - TOP - BOTTOM) * (1 - v / top)
  const line = (value: (r: DayRow) => number, of = rows): string[] => of.map((r, i) => `${x(i)},${y(value(r))}`)
  const labelEvery = Math.max(1, Math.ceil(LABEL_WIDTH / Math.max(slot, 1)))
  const last = rows.length - 1
  const at = hover === null ? null : rows[hover]

  return (
    <div ref={box} className="relative" style={{ height: HEIGHT }}>
      {width > 0 && (
        <svg
          width={width} height={HEIGHT} role="img" aria-label="Open work at the end of each day. The table below has the same numbers."
          onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => {
            if (slot === 0) return
            const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - LEFT) / slot)
            setHover(Math.min(last, Math.max(0, i)))
          }}
        >
          {rows.map((r, i) => r.dayOff && (
            <rect key={r.day} x={LEFT + i * slot} y={TOP} width={slot} height={HEIGHT - TOP - BOTTOM} className="fill-gray-700" opacity={0.6} />
          ))}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={LEFT} x2={width - RIGHT} y1={y(t)} y2={y(t)} className="stroke-gray-700" />
              <text x={LEFT - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-gray-400 text-[11px]">{formatCount(t)}</text>
            </g>
          ))}
          {rows.map((r, i) => i % labelEvery === 0 && (
            <text key={r.day} x={x(i)} y={HEIGHT - 6} textAnchor="middle" className="fill-gray-400 text-[11px]">{r.date || `Day ${r.day}`}</text>
          ))}
          <polygon points={[...line((r) => r.openRange.p90), ...line((r) => r.openRange.p10).reverse()].join(' ')} fill="rgb(var(--series-1))" opacity={0.18} />
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={TOP} y2={HEIGHT - BOTTOM} className="stroke-gray-500" />}
          {before && <polyline points={line((r) => r.openRange.p50, before).join(' ')} fill="none" stroke="rgb(var(--series-2))" strokeWidth={2} strokeDasharray="6 4" strokeLinejoin="round" />}
          <polyline points={line((r) => r.openRange.p50).join(' ')} fill="none" stroke="rgb(var(--series-1))" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(hover ?? last)} cy={y(rows[hover ?? last].openRange.p50)} r={4} fill="rgb(var(--series-1))" strokeWidth={2} className="stroke-gray-800" />
          <text x={x(last) + 10} y={y(rows[last].openRange.p50)} dy="0.32em" className="fill-ink text-xs font-semibold">{rows[last].open.mid}</text>
        </svg>
      )}
      {at && hover !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 w-52 rounded border border-gray-600 bg-gray-800 px-3 py-2 text-xs text-ink shadow-lg"
          style={{ left: x(hover) + 12 + TOOLTIP_WIDTH > width ? x(hover) - 12 - TOOLTIP_WIDTH : x(hover) + 12 }}
        >
          <div className="font-semibold">Day {at.day}{at.date && `, ${at.date}`}</div>
          {at.dayOff && <div className="text-gray-400">Nobody at work</div>}
          <div>Open at end: {at.open.mid}{at.open.spread && ` (${at.open.spread})`}</div>
          {before && <div>As it was: {before[hover].open.mid}</div>}
          <div>Arrived: {at.arrived.mid}</div>
          <div>Finished: {at.finished.mid}</div>
        </div>
      )}
    </div>
  )
}
