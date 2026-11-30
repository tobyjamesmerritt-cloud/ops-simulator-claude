/**
 * Revisit loop: a building block for long-running cases (case lifecycle).
 *
 * A case is not worked in one sitting. It gets a touch, then waits (a diary date, a
 * vendor, the customer) using no staff, then comes back to the same step for another
 * touch, and so on until it moves on. `revisitRoutes` builds that loop from the
 * engine's existing routes: after each touch the item either moves on (via the
 * `onward` routes) or takes an external wait and returns to the same step.
 *
 * The number of touches per item is random with the requested mean (geometric: each
 * touch has the same chance, 1 / meanVisits, of being the last). Items keep their
 * creation time, so with the default queue order a returning case goes ahead of newer
 * work.
 *
 * Generic: no industry identifiers. Pure TypeScript; no UI or browser imports.
 */
import type { Sampler } from './distributions'
import type { Route } from './network'

export interface RevisitOptions {
  /** The step that owns the case; revisits come back here. */
  stepId: string
  /** Average number of touches per item at this step, including the first. Must be >= 1. */
  meanVisits: number
  /** External wait between touches (minutes), e.g. a diary follow-up. Uses no staff. */
  revisitWait: Sampler
  /** Where work goes after its last touch. Shares are percentages totalling 100. */
  onward: Route[]
}

const SHARE_TOLERANCE = 1e-9

/** Percentage of touches after which the item comes back for another touch. */
export function revisitShare(meanVisits: number): number {
  if (!(Number.isFinite(meanVisits) && meanVisits >= 1)) {
    throw new Error(`revisitShare: meanVisits must be a finite number >= 1 (got ${meanVisits})`)
  }
  return 100 * (1 - 1 / meanVisits)
}

/**
 * Builds a step's routes for a revisit loop. Use the result as the step's `routes`.
 * With meanVisits = 1 the onward routes are returned unchanged (no loop).
 */
export function revisitRoutes(opts: RevisitOptions): Route[] {
  const back = revisitShare(opts.meanVisits)
  if (typeof opts.revisitWait !== 'function') throw new Error('revisitRoutes: revisitWait must be a sampler')
  if (opts.onward.length === 0) throw new Error('revisitRoutes: at least one onward route is required')
  let total = 0
  for (const r of opts.onward) {
    if (!(Number.isFinite(r.share) && r.share >= 0)) {
      throw new Error(`revisitRoutes: onward share must be >= 0 (got ${r.share})`)
    }
    if (r.to === opts.stepId) throw new Error('revisitRoutes: an onward route must not return to the same step')
    total += r.share
  }
  if (Math.abs(total - 100) > SHARE_TOLERANCE) {
    throw new Error(`revisitRoutes: onward shares must total 100% (got ${total}%)`)
  }
  if (back === 0) return opts.onward.map((r) => ({ ...r }))
  const scale = (100 - back) / 100
  return [
    ...opts.onward.map((r) => ({ ...r, share: r.share * scale })),
    { to: opts.stepId, share: back, wait: opts.revisitWait },
  ]
}

/**
 * Expected results of a revisit loop, for sizing and for checking a run.
 * Excludes time queueing for a worker at each touch.
 */
export function revisitExpectations(meanVisits: number, meanTouch: number, meanWait: number): {
  /** Worker-minutes per item over all touches. */
  touchMinutesPerItem: number
  /** Minutes spent in revisit waits per item. */
  waitMinutesPerItem: number
  /** Chance an item has at most k touches, for k = 1, 2, … (geometric). */
  probAtMostVisits: (k: number) => number
} {
  revisitShare(meanVisits)
  const p = 1 / meanVisits
  return {
    touchMinutesPerItem: meanVisits * meanTouch,
    waitMinutesPerItem: (meanVisits - 1) * meanWait,
    probAtMostVisits: (k: number) => (k < 1 ? 0 : 1 - (1 - p) ** Math.floor(k)),
  }
}
