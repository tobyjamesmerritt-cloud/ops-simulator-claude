/**
 * Stages and swimlanes (REQ-036, REQ-082): lines across the map that divide it into named
 * bands. Stage lines go up and down; swimlane lines go side to side. They are for reading
 * the map only, and never change a run.
 *
 * Bands are kept in order, from the left or from the top. The first has no line of its own,
 * and every later one starts at its line. So a map with one line has two bands.
 *
 * Pure edits: every function returns a new workflow and leaves its input untouched.
 */
import type { Band } from '../project/project'
import type { Workflow } from '../types'

export type BandKind = 'stages' | 'lanes'

export const BAND_KINDS: readonly BandKind[] = ['stages', 'lanes']

export const BAND_WORDS: Record<BandKind, { one: string; newName: string; idPrefix: string }> = {
  stages: { one: 'stage', newName: 'Stage', idPrefix: 'stage' },
  lanes: { one: 'swimlane', newName: 'Swimlane', idPrefix: 'lane' },
}

/** The narrowest band a line can make, in map units. A step is about 170 wide. */
export const MIN_BAND = 40

/** A line being pulled out of its bar (no id yet) or moved. `at` is null while it is back over the bar. */
export interface LineDrag {
  kind: BandKind
  id: string | null
  at: number | null
}

const clamp = (value: number, low: number, high: number): number => Math.round(Math.min(Math.max(value, low), high))

/** Fewer than two bands means there is no line, so nothing is kept. */
function withBands(workflow: Workflow, kind: BandKind, bands: Band[]): Workflow {
  const next = { ...workflow }
  if (bands.length > 1) next[kind] = bands
  else delete next[kind]
  return next
}

function newBand(bands: readonly Band[], kind: BandKind): Band {
  const { idPrefix, newName } = BAND_WORDS[kind]
  for (let i = 1; ; i++) {
    const id = `${idPrefix}-${i}`
    if (!bands.some((b) => b.id === id)) return { id, name: `${newName} ${i}` }
  }
}

/**
 * Adds a line, which splits the band it lands in. The part before the line keeps the name.
 * Null when that band is too narrow to split.
 */
export function addLine(workflow: Workflow, kind: BandKind, at: number): { workflow: Workflow; id: string } | null {
  const current = workflow[kind]?.length ? workflow[kind] : [newBand([], kind)]
  let index = 0
  while (index + 1 < current.length && (current[index + 1].from ?? 0) <= at) index++
  const low = (current[index].from ?? -Infinity) + MIN_BAND
  const high = (current[index + 1]?.from ?? Infinity) - MIN_BAND
  if (low > high) return null
  const band: Band = { ...newBand(current, kind), from: clamp(at, low, high) }
  return { id: band.id, workflow: withBands(workflow, kind, [...current.slice(0, index + 1), band, ...current.slice(index + 1)]) }
}

/** Moves a line. It stops short of the lines beside it, so bands never swap places. */
export function moveLine(workflow: Workflow, kind: BandKind, id: string, at: number): Workflow {
  const bands = workflow[kind] ?? []
  const index = bands.findIndex((b) => b.id === id)
  if (index < 1) return workflow
  const low = (bands[index - 1].from ?? -Infinity) + MIN_BAND
  const high = (bands[index + 1]?.from ?? Infinity) - MIN_BAND
  if (low > high) return workflow
  return withBands(workflow, kind, bands.map((b, i) => (i === index ? { ...b, from: clamp(at, low, high) } : b)))
}

/** Removes a line. The band after it joins the one before, which keeps its name. */
export function removeLine(workflow: Workflow, kind: BandKind, id: string): Workflow {
  const bands = workflow[kind] ?? []
  const index = bands.findIndex((b) => b.id === id)
  return index < 1 ? workflow : withBands(workflow, kind, bands.filter((b) => b.id !== id))
}

/** Renames a band. A blank name keeps the old one, so that a band can always be seen and clicked. */
export function renameBand(workflow: Workflow, kind: BandKind, id: string, name: string): Workflow {
  const trimmed = name.trim()
  const bands = workflow[kind]
  if (!trimmed || !bands) return workflow
  return { ...workflow, [kind]: bands.map((b) => (b.id === id ? { ...b, name: trimmed } : b)) }
}

/** The map as it will be if the line is let go now. Drawn during the drag, and saved at the end of it. */
export function applyDrag(workflow: Workflow, drag: LineDrag): Workflow {
  if (drag.id === null) return drag.at === null ? workflow : addLine(workflow, drag.kind, drag.at)?.workflow ?? workflow
  return drag.at === null ? removeLine(workflow, drag.kind, drag.id) : moveLine(workflow, drag.kind, drag.id, drag.at)
}

/** The middle of the widest band in view: where a line goes when it is added without dragging. */
export function middleOfWidestBand(bands: readonly Band[] | undefined, viewStart: number, viewEnd: number): number {
  const edges = [viewStart, ...(bands ?? []).flatMap((b) => (b.from !== undefined && b.from > viewStart && b.from < viewEnd ? [b.from] : [])), viewEnd]
  let best = 0
  for (let i = 1; i < edges.length - 1; i++) {
    if (edges[i + 1] - edges[i] > edges[best + 1] - edges[best]) best = i
  }
  return (edges[best] + edges[best + 1]) / 2
}
