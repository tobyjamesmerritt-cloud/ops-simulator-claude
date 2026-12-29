import { lognormalFromTypicalSlow, type TypicalSlow } from '../simulation/des/curves'
import { unitName } from './curve-edit'

const WIDTH = 224
const HEIGHT = 92
/** Two rows of labels above the plot, so the labels never meet however close the points are. */
const TOP = 32
const BASE = HEIGHT - 2
const POINTS = 120
/** How far past the slow time the picture runs. */
const TAIL = 1.3

/** Where the curve and its two points are drawn. Heights are relative: the tallest point is 1. */
export function previewShape({ typical, slow }: TypicalSlow): { end: number; heights: { at: number; height: number }[] } {
  const { cv } = lognormalFromTypicalSlow({ typical, slow, unitMinutes: 1 })
  const sigma2 = Math.log1p(cv * cv)
  const sigma = Math.sqrt(sigma2)
  const end = slow * TAIL
  const peak = typical * Math.exp(-sigma2)
  const height = (x: number): number => Math.exp(-(Math.log(x / peak) ** 2) / (2 * sigma2))
  const even = Array.from({ length: POINTS }, (_, i) => (end * (i + 1)) / POINTS)
  // Extra points around the peak, so that a very narrow curve still shows its shape.
  const nearPeak = Array.from({ length: 33 }, (_, i) => peak * Math.exp(((i - 16) / 4) * sigma))
  const xs = [...even, ...nearPeak].filter((x) => x <= end).sort((a, b) => a - b)
  return { end, heights: [{ at: 0, height: 0 }, ...xs.map((at) => ({ at, height: height(at) }))] }
}

/** The shape of a typical-and-slow curve, with both times marked. */
export default function CurvePreview({ entry }: { entry: TypicalSlow }) {
  const { end, heights } = previewShape(entry)
  const x = (v: number): number => (v / end) * WIDTH
  const y = (h: number): number => BASE - h * (BASE - TOP)
  const line = heights.map((p) => `${x(p.at)},${y(p.height)}`)
  const marker = (at: number, label: string, row: number) => {
    const rightHalf = x(at) > WIDTH / 2
    return (
      <g>
        <line x1={x(at)} x2={x(at)} y1={row * 14 + 2} y2={BASE} className="stroke-gray-500" strokeDasharray="3 2" />
        <text x={x(at) + (rightHalf ? -4 : 4)} y={row * 14 + 11} textAnchor={rightHalf ? 'end' : 'start'} className="fill-gray-400 text-[11px]">{label}</text>
      </g>
    )
  }
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="w-full" role="img"
      aria-label={`Half take ${entry.typical} ${unitName(entry.unitMinutes)} or less. 1 in 10 take ${entry.slow} or longer.`}
    >
      <polygon points={[...line, `${WIDTH},${BASE}`].join(' ')} fill="rgb(var(--series-1))" opacity={0.18} />
      <polyline points={line.join(' ')} fill="none" stroke="rgb(var(--series-1))" strokeWidth={2} strokeLinejoin="round" />
      <line x1={0} x2={WIDTH} y1={BASE} y2={BASE} className="stroke-gray-600" />
      {marker(entry.slow, `Slow ${entry.slow}`, 0)}
      {marker(entry.typical, `Typical ${entry.typical}`, 1)}
    </svg>
  )
}
