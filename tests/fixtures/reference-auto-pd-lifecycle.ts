/**
 * Reference Auto PD with handling modelled as a case lifecycle, per "Reference Scenario —
 * Claims Assumptions v0.2" (Diary follow-ups). Synthetic, illustrative data only.
 *
 * The 240-minute (usual) handling total is spread over about 8 diary touches of
 * 30 minutes (usual) each, about one every 11 days. Every step uses the v0.2 spread:
 * easy = half the usual time, hard = 2.5 × usual, so a touch is triangular(15, 30, 75)
 * with mean 40 and the handling total averages 8 × 40 = 320 minutes.
 *
 * Built on the v0.1 fixture so other steps are unchanged; only handling differs.
 */
import { constant, triangular } from '../../src/simulation/des/distributions'
import type { NetworkModel } from '../../src/simulation/des/network'
import { revisitRoutes } from '../../src/simulation/des/revisits'
import { DAY, referenceAutoPd, type ReferenceAutoPdOptions } from './reference-auto-pd'

export const DIARY_TOUCHES = 8
export const DIARY_INTERVAL_DAYS = 11
export const DIARY_TOUCH = triangular(15, 30, 75)
export const DIARY_TOUCH_MEAN = (15 + 30 + 75) / 3

export interface LifecycleOptions extends ReferenceAutoPdOptions {
  handlers?: number
  meanVisits?: number
  intervalDays?: number
}

export function referenceAutoPdLifecycle(opts: LifecycleOptions = {}): NetworkModel {
  const model = referenceAutoPd(opts)
  const handling = model.steps.find((s) => s.id === 'handling')!
  handling.servers = opts.handlers ?? 50
  handling.service = DIARY_TOUCH
  handling.routes = revisitRoutes({
    stepId: 'handling',
    meanVisits: opts.meanVisits ?? DIARY_TOUCHES,
    revisitWait: constant((opts.intervalDays ?? DIARY_INTERVAL_DAYS) * DAY),
    onward: handling.routes,
  })
  return model
}
