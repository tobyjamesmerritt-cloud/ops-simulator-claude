/** The outline behind the boxes of one role: a soft pad round each box, and necks that join them into one shape. */
export interface Box { x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })

/** Joins each box to the nearest one that is already part of the shape. One pair fewer than there are boxes. */
export function joinNearest(boxes: readonly Box[]): [Box, Box][] {
  const [start, ...left] = boxes
  if (!start) return []
  const joined = [start]
  const pairs: [Box, Box][] = []
  while (left.length > 0) {
    let best: { from: Box; at: number; distance: number } | undefined
    left.forEach((box, at) => joined.forEach((from) => {
      const [p, q] = [centre(box), centre(from)]
      const distance = Math.hypot(p.x - q.x, p.y - q.y)
      if (!best || distance < best.distance) best = { from, at, distance }
    }))
    const [next] = left.splice(best!.at, 1)
    pairs.push([best!.from, next])
    joined.push(next)
  }
  return pairs
}

/** How far the shape reaches past a box, in map units. */
const MARGIN = 34
/** Between a rectangle (high) and an ellipse (2). It has to clear the corners of the box. */
const ROUNDNESS = 2.7
/** How uneven the edge of a pad is, as part of its size. */
const WAVE = 0.045
/** Half the width of a neck at its thinnest. */
const THINNEST = 30
/** How far a neck bends off the straight line, as part of its length, and at most in map units. */
const BEND = 0.14
const MOST_BEND = 60
const STEPS = 24

const steps = (n: number): number[] => Array.from({ length: n }, (_, i) => i)
const outline = (points: Point[]): string => `M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}Z`

/** A rounded, slightly uneven pad round a box. `index` varies the pads, and stays the same during a drag. */
export function pad(box: Box, index: number): string {
  const c = centre(box)
  const round = (v: number): number => Math.sign(v) * Math.abs(v) ** (2 / ROUNDNESS)
  return outline(steps(STEPS * 3).map((i) => {
    const angle = (i / (STEPS * 3)) * 2 * Math.PI
    const wave = 1 + WAVE * Math.sin(3 * angle + index * 2.1)
    return {
      x: c.x + round(Math.cos(angle)) * (box.width / 2 + MARGIN) * wave,
      y: c.y + round(Math.sin(angle)) * (box.height / 2 + MARGIN) * wave,
    }
  }))
}

/** A curved neck from one box to another: as wide as the boxes at its ends, and thin in the middle. */
export function neck(from: Box, to: Box): string {
  // Always left to right, so that a neck bends upwards whichever box came first.
  const [a, b] = centre(from).x <= centre(to).x ? [from, to] : [to, from]
  const [p, q] = [centre(a), centre(b)]
  const length = Math.hypot(q.x - p.x, q.y - p.y)
  if (length === 0) return ''
  const across = { x: (q.y - p.y) / length, y: -(q.x - p.x) / length }
  const reach = (box: Box): number =>
    Math.max(THINNEST, Math.min(length / 3, (Math.abs(across.x) * box.width + Math.abs(across.y) * box.height) / 2 + MARGIN / 2))
  const bend = Math.min(length * BEND, MOST_BEND)
  const edge = (t: number, side: 1 | -1): Point => {
    const end = reach(t < 0.5 ? a : b)
    const half = THINNEST + (end - THINNEST) * (2 * t - 1) ** 2
    const off = bend * Math.sin(Math.PI * t) + side * half
    return { x: p.x + (q.x - p.x) * t + across.x * off, y: p.y + (q.y - p.y) * t + across.y * off }
  }
  const ts = steps(STEPS + 1).map((i) => i / STEPS)
  return outline([...ts.map((t) => edge(t, 1)), ...ts.reverse().map((t) => edge(t, -1))])
}
