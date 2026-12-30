/** Where to put the bridges between the boxes of one role, so that they make one shape. */
export interface Box { x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }

const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })

/** Joins each box to the nearest one that is already part of the shape. One line fewer than there are boxes. */
export function joinNearest(boxes: readonly Box[]): [Point, Point][] {
  const [start, ...left] = boxes.map(centre)
  if (!start) return []
  const joined = [start]
  const lines: [Point, Point][] = []
  while (left.length > 0) {
    let best: { from: Point; at: number; distance: number } | undefined
    left.forEach((p, at) => joined.forEach((from) => {
      const distance = Math.hypot(p.x - from.x, p.y - from.y)
      if (!best || distance < best.distance) best = { from, at, distance }
    }))
    const [next] = left.splice(best!.at, 1)
    lines.push([best!.from, next])
    joined.push(next)
  }
  return lines
}
