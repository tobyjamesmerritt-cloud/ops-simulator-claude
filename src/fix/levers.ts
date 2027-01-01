/**
 * What the user can change in a trial run (SIM-146): people, the limit on new work, the time an
 * item takes, and how much work arrives. Each is one number, so a change can start on any day
 * and can be put on the map afterwards. Nothing here changes the map by itself.
 */
import type { CurveSpec } from '../simulation/des/curves'
import { MINUTES_PER_DAY } from '../simulation/des/calendar'
import type { ModelChange, StepChange } from '../simulation/des/network'
import type { InputParams, ProcessorParams, StepTime, Workflow, WorkflowNode } from '../types'
import { compileWorkflow, type CompileResult } from '../utils/compile-workflow'
import { paramsOf } from '../utils/new-work-limit'
import { groupPeople, roleIdOf, roleName, rolesOf, staffedSteps, stepsOfRole, updateGroup } from '../utils/roles'
import { boxHolding, mapAllNodes } from '../utils/sub-process'
import { workTypesOf } from '../utils/work-types'

/** What a lever changes. `time` is a percentage of the time an item takes on the map, and so is `arrivals` for volumes by week or month. */
export type LeverTarget =
  | { kind: 'people'; roleId: string; group: number }
  | { kind: 'people'; stepId: string }
  | { kind: 'limit'; stepId: string }
  | { kind: 'time'; stepId: string }
  | { kind: 'arrivals'; inputId: string }

export type Lever = LeverTarget & {
  id: string
  /** What it changes, e.g. "Auto Adjuster". */
  who: string
  /** What the number counts, e.g. "people". */
  unit: string
  /** On the map now. */
  value: number
}

export interface LeverChange {
  leverId: string
  value: number
}

/** Changes that start on a day of the run; 1 is the first. */
export interface RunChange {
  fromDay: number
  changes: LeverChange[]
}

export const LEVER_KINDS: readonly { kind: Lever['kind']; label: string }[] = [
  { kind: 'people', label: 'People' },
  { kind: 'limit', label: 'Limit on new work' },
  { kind: 'time', label: 'Time for one item' },
  { kind: 'arrivals', label: 'Work arriving' },
]

const nameOf = (n: WorkflowNode): string => n.label || n.id

/** The name as in the results: a step inside a sub-process has the name of its box in front. */
export function stepName(workflow: Workflow, step: WorkflowNode): string {
  const box = workflow.nodes.find((n) => n.id === boxHolding(workflow, step.id))
  return box && nameOf(box) !== nameOf(step) ? `${nameOf(box)} › ${nameOf(step)}` : nameOf(step)
}

export function leversOf(workflow: Workflow): Lever[] {
  const steps = staffedSteps(workflow)
  const roles = rolesOf(workflow).filter((r) => stepsOfRole(workflow, r.id).length > 0)
  return [
    ...roles.flatMap((r) => r.shifts.map((g, i): Lever => ({
      kind: 'people', id: `role ${r.id} ${i}`, roleId: r.id, group: i, unit: 'people', value: groupPeople(r, g),
      who: r.shifts.length > 1 ? `${roleName(r)}, starting ${g.start}` : roleName(r),
    }))),
    ...steps.filter((n) => roleIdOf(n) === undefined).map((n): Lever => ({
      kind: 'people', id: `people ${n.id}`, stepId: n.id, unit: 'people', value: paramsOf(n).staffCount ?? NaN, who: stepName(workflow, n),
    })),
    ...steps.flatMap((n): Lever[] => {
      const limit = paramsOf(n).newWorkLimit
      return limit ? [{ kind: 'limit', id: `limit ${n.id}`, stepId: n.id, unit: `new items a ${limit.per} for each person`, value: limit.perPerson, who: stepName(workflow, n) }] : []
    }),
    ...steps.map((n): Lever => ({ kind: 'time', id: `time ${n.id}`, stepId: n.id, unit: '% of the time it takes now', value: 100, who: stepName(workflow, n) })),
    ...workflow.nodes.filter((n) => n.type === 'input').map((n): Lever => {
      const p = (n.params ?? {}) as Partial<InputParams>
      const lever = { kind: 'arrivals' as const, id: `arrivals ${n.id}`, inputId: n.id, who: nameOf(n) }
      // A number for each week or month is scaled as a whole.
      if (p.volumes) return { ...lever, unit: '% of the work that arrives now', value: 100 }
      return { ...lever, unit: `new items ${p.demandUnit === 'hour' ? 'an hour' : `a ${p.demandUnit ?? 'day'}`}`, value: p.demandRate ?? NaN }
    }),
  ]
}

/** What is wrong with a new value, or null. */
export function valueIssue(lever: Lever, value: number): string | null {
  if (lever.kind === 'people') return Number.isInteger(value) && value >= 1 ? null : 'People must be a whole number, 1 or more.'
  return Number.isFinite(value) && value > 0 ? null : 'The new number must be more than 0.'
}

const number = (v: number): string => new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(v)

/** e.g. "Auto Adjuster: 5 → 12 people". */
export function describeChange(lever: Lever, value: number): string {
  const unit = lever.unit.startsWith('%') ? lever.unit : ` ${lever.unit}`
  return `${lever.who}: ${number(lever.value)} → ${number(value)}${unit}`
}

/** The same curve with every time multiplied. */
export function scaleCurve(c: CurveSpec, by: number): CurveSpec {
  switch (c.type) {
    case 'constant': return { ...c, value: c.value * by }
    case 'exponential': return { ...c, mean: c.mean * by }
    case 'uniform': return { ...c, min: c.min * by, max: c.max * by }
    case 'triangular': return { ...c, min: c.min * by, mode: c.mode * by, max: c.max * by }
    case 'lognormal': return {
      ...c, mean: c.mean * by,
      ...(c.typicalSlow && { typicalSlow: { ...c.typicalSlow, typical: c.typicalSlow.typical * by, slow: c.typicalSlow.slow * by } }),
    }
    case 'histogram': return { ...c, bins: c.bins.map((b) => ({ ...b, from: b.from * by, to: b.to * by })) }
  }
}

function arrivalsOf(input: WorkflowNode, value: number): Partial<InputParams> {
  const { volumes } = (input.params ?? {}) as Partial<InputParams>
  return volumes ? { volumes: { ...volumes, values: volumes.values.map((v) => (v * value) / 100) } } : { demandRate: value }
}

function scaleTimes(workflow: Workflow, step: WorkflowNode, by: number): Partial<ProcessorParams> {
  const p = paramsOf(step)
  const own = Object.entries(p.timeByType ?? {}).map(([id, time]): [string, StepTime] => {
    if (time !== 'touch') return [id, scaleCurve(time, by)]
    // One touch is set by the work type, for every step that uses it, so this step gets a time of its own.
    const type = workTypesOf(workflow).find((t) => t.id === id)
    return [id, type ? scaleCurve(type.touchTime, by / type.touches) : time]
  })
  return {
    meanHandleTime: (p.meanHandleTime ?? NaN) * by,
    ...(p.handleTimeCurve && { handleTimeCurve: scaleCurve(p.handleTimeCurve, by) }),
    ...(p.timeByType && { timeByType: Object.fromEntries(own) }),
  }
}

/** The map with the changes on it. One that no longer fits the map is left out. */
export function applyChanges(workflow: Workflow, changes: readonly LeverChange[]): Workflow {
  const levers = leversOf(workflow)
  return changes.reduce((w, { leverId, value }) => {
    const lever = levers.find((l) => l.id === leverId)
    if (!lever) return w
    if ('roleId' in lever) {
      const role = rolesOf(w).find((r) => r.id === lever.roleId)
      return role ? updateGroup(w, role, lever.group, { headcount: value }) : w
    }
    const id = lever.kind === 'arrivals' ? lever.inputId : lever.stepId
    return {
      ...w,
      nodes: mapAllNodes(w.nodes, (n) => {
        if (n.id !== id) return n
        const p = paramsOf(n)
        const params = lever.kind === 'arrivals' ? arrivalsOf(n, value)
          : lever.kind === 'people' ? { staffCount: value }
          : lever.kind === 'limit' ? { newWorkLimit: { ...p.newWorkLimit, perPerson: value } }
          : scaleTimes(w, n, value / 100)
        return { ...n, params: { ...n.params, ...params } }
      }),
    }
  }, workflow)
}

/**
 * Compiles a map with changes that start on a day of the run. From day 1 that is the changed map
 * itself. Later, the run starts as the map is now and the engine makes the changes at the
 * start of that day. Limits are those after the change.
 */
export function compileWithChange(workflow: Workflow, change: RunChange | undefined): CompileResult {
  if (!change || change.changes.length === 0) return compileWorkflow(workflow)
  const after = compileWorkflow(applyChanges(workflow, change.changes))
  if (change.fromDay <= 1 || !after.model) return after
  const before = compileWorkflow(workflow)
  if (!before.model) return before
  const changed = (kind: Lever['kind']): Lever[] =>
    leversOf(workflow).filter((l) => l.kind === kind && change.changes.some((c) => c.leverId === l.id))
  const steps: Record<string, StepChange> = {}
  const teams: NonNullable<ModelChange['teams']> = {}
  const sources: NonNullable<ModelChange['sources']> = {}
  const stepAfter = (id: string) => after.model!.steps.find((s) => s.id === id)!
  for (const l of changed('people')) {
    if ('roleId' in l) {
      const { servers, shifts } = after.model.teams!.find((t) => t.id === l.roleId)!
      teams[l.roleId] = { servers, shifts }
    } else if ('stepId' in l) {
      const { servers, shifts } = stepAfter(l.stepId)
      steps[l.stepId] = { servers, shifts }
    }
  }
  for (const l of changed('time')) {
    if (!('stepId' in l)) continue
    const { service, byType = {} } = stepAfter(l.stepId)
    const own = Object.entries(byType).flatMap(([type, t]) => (t.service ? [[type, t.service] as const] : []))
    steps[l.stepId] = { ...steps[l.stepId], service, serviceByType: Object.fromEntries(own) }
  }
  for (const l of changed('arrivals')) {
    if (!('inputId' in l)) continue
    const { interarrival, pattern } = after.model.sources.find((s) => s.id === l.inputId)!
    sources[l.inputId] = { interarrival, pattern }
  }
  // A limit is set for each person, so new people change it too.
  for (const [id, { count }] of Object.entries(after.limits)) {
    if (count !== before.limits[id].count) steps[id] = { ...steps[id], intakeCount: count }
  }
  const at = (change.fromDay - 1) * MINUTES_PER_DAY
  return { ...after, model: { ...before.model, changes: [{ at, sources, teams, steps }] } }
}
