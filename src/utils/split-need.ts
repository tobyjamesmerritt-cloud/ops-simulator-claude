/** How many people the first kind of work of a split needs, worked out from the map without a run (SIM-118). */
import type { Team } from '../project/project'
import { WEEKDAYS } from '../simulation/des/calendar'
import { trafficRatesByType } from '../simulation/des/network'
import type { ArrivalShape, Workflow } from '../types'
import { arrivalsBySlot, DEFAULT_HOURLY, DEFAULT_WEEKLY } from './arrival-shape'
import { averagePerRunDay } from './arrival-volumes'
import { compileWorkflow } from './compile-workflow'
import { HOURS, splitSteps } from './split'
import { allNodes } from './sub-process'
import { averageMinutes } from './sub-process-times'

/** Average arrivals at an input by weekday and hour. */
function arrivalsByHour(params: Record<string, unknown> | undefined, settings: Workflow['settings']): number[][] {
  const shape = params?.arrivalShape as ArrivalShape | undefined
  const perDay = averagePerRunDay(params, settings)
  const days = arrivalsBySlot('weekly', shape?.weekly ?? DEFAULT_WEEKLY.map(() => 1), perDay)
  return days.map((n) => arrivalsBySlot('hourly', shape?.hourly ?? DEFAULT_HOURLY.map(() => 1), n))
}

/**
 * How many people on duty the first kind of work needs at each hour, on average, to keep up.
 * It takes work to reach the step in the hour it arrives, and leaves out waiting. Shrinkage is
 * counted: 9 people at work take 10 on duty at 10%. Null while the map can't run.
 */
export function peopleNeeded(workflow: Workflow, role: Team): number[][] | null {
  const { model } = compileWorkflow(workflow)
  const working = 1 - role.shrinkagePercent / 100
  if (!model || !role.split || !(working > 0)) return null
  const chosen = new Set(splitSteps(workflow, role))
  const steps = allNodes(workflow.nodes).filter((n) => chosen.has(n.id))
  const out = WEEKDAYS.map(() => Array<number>(HOURS).fill(0))
  for (const source of model.sources) {
    // This input alone: one item a minute here and next to nothing anywhere else.
    const gaps = Object.fromEntries(model.sources.map((s) => [s.id, s.id === source.id ? 1 : Number.MAX_VALUE]))
    let minutesEach = 0
    try {
      for (const { type, rates } of trafficRatesByType(model, gaps)) {
        for (const step of steps) minutesEach += (rates[step.id] ?? 0) * averageMinutes(workflow, step, type)
      }
    } catch {
      // Work that goes round almost without end has no average.
      return null
    }
    arrivalsByHour(workflow.nodes.find((n) => n.id === source.id)?.params, workflow.settings)
      .forEach((hours, d) => hours.forEach((n, h) => { out[d][h] += (n * minutesEach) / 60 / working }))
  }
  return out
}
