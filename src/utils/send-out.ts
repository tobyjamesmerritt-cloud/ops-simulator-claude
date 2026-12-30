/**
 * Work that a step sends outside after hours, or because it has waited too long (SIM-65, SIM-137,
 * REQ-046): the settings, their checks, and whether the vendor it goes to is ready for that work.
 */
import type { CurveSpec } from '../simulation/des/curves'
import type { CreatesWork, SendOut, StepTime, Workflow, WorkflowNode } from '../types'
import { setParams } from './group-guide'
import { isOutside, paramsOf, purpleLine } from './new-work-limit'
import { flattenSubProcesses } from './sub-process'
import { createsAt, groupName, groupOfType, groupsOf, typesAt } from './work-groups'

/** Minutes. From the Reference Scenario v1.0: callers hang up after 3 minutes on average. */
export const DEFAULT_LONGEST_WAIT = 3
/** The default cost is the PO's example for work sent outside. */
export const SEND_OUT: SendOut = { afterHours: true, longestWait: DEFAULT_LONGEST_WAIT, costPerItem: 50 }

export const minutesText = (minutes: number): string => (Number.isFinite(minutes) ? `${+minutes.toFixed(2)} min` : '? min')

/** For the box on the map: "after hours or after 3 min". */
export function describeSendOut(s: SendOut): string {
  const waits = [s.longestWait, ...Object.values(s.byType ?? {})].filter((x): x is number => typeof x === 'number')
  const wait = waits.length === 0 ? '' : waits.every((x) => x === waits[0]) ? `after ${minutesText(waits[0])}` : 'after a wait'
  return [s.afterHours ? 'after hours' : '', wait].filter(Boolean).join(' or ')
}

/** What stops these settings from running. `named` gives the name of a work type. */
export function sendOutIssues(s: SendOut, named: (typeId: string) => string): string[] {
  const bad = (x: number | 'never' | undefined): boolean => x !== undefined && x !== 'never' && !(x >= 0 && Number.isFinite(x))
  return [
    ...(bad(s.longestWait) ? ['"Longest wait" must be 0 minutes or more.'] : []),
    ...Object.entries(s.byType ?? {}).filter(([, x]) => bad(x)).map(([id]) => `"Longest wait" of "${named(id)}" must be 0 minutes or more.`),
    ...(s.costPerItem >= 0 && Number.isFinite(s.costPerItem) ? [] : ['"Cost of each item sent outside" must be 0 or more.']),
  ]
}

/** The same curve with every time multiplied. */
function scaled(c: CurveSpec, by: number): CurveSpec {
  switch (c.type) {
    case 'constant': return { ...c, value: c.value * by }
    case 'uniform': return { ...c, min: c.min * by, max: c.max * by }
    case 'exponential': return { ...c, mean: c.mean * by }
    case 'triangular': return { ...c, min: c.min * by, mode: c.mode * by, max: c.max * by }
    case 'lognormal': return { ...c, mean: c.mean * by, ...(c.typicalSlow && { typicalSlow: { ...c.typicalSlow, typical: c.typicalSlow.typical * by, slow: c.typicalSlow.slow * by } }) }
    case 'histogram': return { ...c, bins: c.bins.map((b) => ({ ...b, from: b.from * by, to: b.to * by })) }
  }
}

/** The times of our step, as times of a vendor: "one touch" is only known for our own people. */
function timesOf(workflow: Workflow, step: WorkflowNode): Record<string, unknown> {
  const p = paramsOf(step)
  const byType = Object.entries(p.timeByType ?? {}).flatMap(([id, time]): [string, StepTime][] => {
    const type = workflow.workTypes?.find((t) => t.id === id)
    if (time !== 'touch') return [[id, time]]
    return type ? [[id, scaled(type.touchTime, 1 / type.touches)]] : []
  })
  return {
    handleTimeCurve: p.handleTimeCurve, meanHandleTime: p.meanHandleTime, handleTimeDist: p.handleTimeDist,
    timeByType: byType.length > 0 ? Object.fromEntries(byType) : undefined,
  }
}

const everyStep = (workflow: Workflow): WorkflowNode[] => flattenSubProcesses(workflow).workflow.nodes

/** The outside step at the end of a step's purple line, also when that line leaves a sub-process. */
export function vendorOf(workflow: Workflow, stepId: string): WorkflowNode | undefined {
  const { nodes, connections } = flattenSubProcesses(workflow).workflow
  const seen = new Set<string>()
  let line = purpleLine(connections, stepId)
  while (line && !seen.has(line.toNode)) {
    const at = line.toNode
    const node = nodes.find((n) => n.id === at)
    if (node?.type !== 'junction') return isOutside(node) ? node : undefined
    seen.add(at)
    line = connections.find((c) => c.fromNode === at)
  }
  return undefined
}

export interface VendorProblem {
  vendor: WorkflowNode
  /** One or more full sentences. */
  why: string
  /** What `matchVendor` changes on the vendor. */
  params: Record<string, unknown>
}

/**
 * Why the vendor of a step isn't ready for the work it gets: it still has the time a new outside
 * step starts with, meant for claims and not for calls, or it does not create the work that our step does.
 */
export function vendorProblem(workflow: Workflow, stepId: string): VendorProblem | null {
  const vendor = vendorOf(workflow, stepId)
  const step = everyStep(workflow).find((n) => n.id === stepId)
  if (!vendor || !step) return null
  const name = `“${vendor.label || vendor.id}”`
  const curve = paramsOf(vendor).handleTimeCurve
  const why: string[] = []
  let params: Record<string, unknown> = {}
  if (paramsOf(step).sendOut && curve?.type === 'lognormal' && curve.typicalSlow && isStartingTime(curve.typicalSlow) && !paramsOf(vendor).timeByType) {
    why.push(`${name} still has the time a new outside step starts with: typically 5 days away. That is far too long for work that can’t wait here.`)
    params = timesOf(workflow, step)
  }
  const creates: CreatesWork | undefined = createsAt(workflow, step)
  if (creates && !createsAt(workflow, vendor) && typesAt(workflow, stepId).some((t) => groupOfType(workflow, t) !== creates.groupId && !creates.except.includes(t.id))) {
    const made = groupName(groupsOf(workflow).find((g) => g.id === creates.groupId) ?? { name: '' })
    why.push(`Work finished at “${step.label || step.id}” creates ${made}, but at ${name} it doesn’t, so the ${made} from work sent outside would be missing.`)
    params = { ...params, creates: { ...creates } }
  }
  return why.length > 0 ? { vendor, why: why.join(' '), params } : null
}

/** The time a new outside step starts with (`newOutsideParams`). */
export const STARTING_TIME_AWAY = { typical: 5, slow: 10, unitMinutes: 1440 }
const isStartingTime = (t: { typical: number; slow: number; unitMinutes: number }): boolean =>
  t.typical === STARTING_TIME_AWAY.typical && t.slow === STARTING_TIME_AWAY.slow && t.unitMinutes === STARTING_TIME_AWAY.unitMinutes

/** Gives the vendor of a step the same times, and lets it create the same work. */
export function matchVendor(workflow: Workflow, stepId: string): Workflow {
  const problem = vendorProblem(workflow, stepId)
  return problem ? setParams(workflow, problem.vendor.id, problem.params) : workflow
}
