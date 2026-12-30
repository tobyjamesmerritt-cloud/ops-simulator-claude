/**
 * Work types (SIM-54): the edits the Work types screen makes, the checks before a run, and
 * how each type becomes a type in the engine.
 *
 * A work type's touch time covers the whole piece of work. A step does one touch of it, so
 * a step set to "one touch" takes the touch time divided by the touches.
 */
import type { ClosedWithoutPayment, WorkType, WorkTypeGroup } from '../project/project'
import { curveFromSpec, curveMean, validateCurve, type CurveSpec } from '../simulation/des/curves'
import type { Sampler } from '../simulation/des/distributions'
import { mapAllNodes } from './sub-process'
import type { InputParams, ProcessorParams, StepTime, Workflow, WorkflowNode } from '../types'

const SHARE_TOLERANCE = 1e-9
const tidy = (n: number): number => +n.toFixed(6)

/** What a new work type starts with when nothing is known about it (REQ-065). */
export const NEW_WORK_TYPE = {
  name: 'New work type',
  touches: 1,
  /** 1.5 hours. The spread is a guess. */
  touchTime: { type: 'lognormal', mean: 90, cv: 0.5 },
  /** 2 weeks. */
  target: { halfClosedDays: 14, mostClosedDays: NaN },
} as const satisfies Partial<WorkType>

/** What "closed without payment" starts with when it is switched on. */
export const NEW_CLOSED_WITHOUT_PAYMENT: ClosedWithoutPayment = {
  sharePercent: 20,
  touchTime: { type: 'lognormal', mean: 20, cv: 0.5 },
  stepId: '',
  endId: '',
}

export const workTypeName = (type: WorkType): string => type.name || 'Unnamed work type'

export const workTypesOf = (workflow: Workflow): WorkType[] => workflow.workTypes ?? []

export function totalShare(types: readonly WorkType[]): number {
  return tidy(types.reduce((sum, t) => sum + t.sharePercent, 0))
}

/** Adds a work type with the default values and whatever share is still free in its group. */
export function addWorkType(workflow: Workflow, groupId?: string): Workflow {
  const types = workTypesOf(workflow)
  const used = new Set(types.map((t) => t.id))
  let n = 1
  while (used.has(`type-${n}`)) n++
  const total = totalShare(groupId === undefined ? types : types.filter((t) => t.groupId === groupId))
  const sharePercent = Number.isFinite(total) ? tidy(Math.max(0, 100 - total)) : 0
  return { ...workflow, workTypes: [...types, { id: `type-${n}`, sharePercent, ...structuredClone(NEW_WORK_TYPE), ...(groupId !== undefined && { groupId }) }] }
}

export function updateWorkType(workflow: Workflow, id: string, change: Partial<Omit<WorkType, 'id'>>): Workflow {
  return { ...workflow, workTypes: workTypesOf(workflow).map((t) => (t.id === id ? { ...t, ...change } : t)) }
}

/** The input's own mix, or undefined when it uses the shared one. */
export const ownMix = (node: WorkflowNode): InputParams['workTypeMix'] =>
  node.type === 'input' ? (node.params as Partial<InputParams> | undefined)?.workTypeMix : undefined

/** The work types with the shares one input has. Without a mix of its own, the shared shares. */
export function typesWithMix(types: readonly WorkType[], mix: Record<string, number> | undefined): readonly WorkType[] {
  return mix ? types.map((t) => ({ ...t, sharePercent: mix[t.id] ?? 0 })) : types
}

/** Each work type's share as a mix, for an input to start from or change. */
export const mixOf = (types: readonly WorkType[]): Record<string, number> => Object.fromEntries(types.map((t) => [t.id, t.sharePercent]))

/** Removes a work type, with every time a step and every share an input kept for it. */
export function removeWorkType(workflow: Workflow, id: string): Workflow {
  return {
    ...workflow,
    workTypes: workTypesOf(workflow).filter((t) => t.id !== id),
    nodes: mapAllNodes(workflow.nodes, (n) => {
      const mix = ownMix(n)
      if (mix) {
        const { [id]: _old, ...others } = mix
        // Without any work types left there is nothing to mix.
        return { ...n, params: { ...n.params, workTypeMix: workTypesOf(workflow).some((t) => t.id !== id) ? others : undefined } }
      }
      const { timeByType: times, needsByType: needs, creates, sendOut } = (n.params ?? {}) as Partial<ProcessorParams>
      const params = {
        ...(sendOut?.byType && id in sendOut.byType && { sendOut: { ...sendOut, byType: Object.fromEntries(Object.entries(sendOut.byType).filter(([x]) => x !== id)) } }),
        ...(times && id in times && { timeByType: withStepTime(times, id, undefined) }),
        ...(needs && id in needs && { needsByType: withNeed(needs, id, undefined) }),
        ...(creates?.except.includes(id) && { creates: { ...creates, except: creates.except.filter((t) => t !== id) } }),
      }
      return Object.keys(params).length > 0 ? { ...n, params: { ...n.params, ...params } } : n
    }),
  }
}

/** Sets the time a step takes on one work type. Undefined means the step's own handle time. */
export function withStepTime(times: Record<string, StepTime> | undefined, id: string, time: StepTime | undefined): Record<string, StepTime> {
  const { [id]: _old, ...others } = times ?? {}
  return time === undefined ? others : { ...others, [id]: time }
}

/** Sets how much of one work type needs an outside step. Undefined means the same as the rest. */
export function withNeed(needs: Record<string, number> | undefined, id: string, percent: number | undefined): Record<string, number> {
  const { [id]: _old, ...others } = needs ?? {}
  return percent === undefined ? others : { ...others, [id]: percent }
}

export function setClosedWithoutPayment(workflow: Workflow, closed: ClosedWithoutPayment | undefined): Workflow {
  const { closedWithoutPayment: _old, ...rest } = workflow
  return closed ? { ...rest, closedWithoutPayment: closed } : rest
}

/** Average minutes for one touch, or NaN when a value is missing or wrong. */
export function minutesPerTouch(type: Pick<WorkType, 'touches' | 'touchTime'>): number {
  if (!(type.touches > 0) || validateCurve(type.touchTime, '').length > 0) return NaN
  return curveMean(type.touchTime) / type.touches
}

/** Problems with a curve that must take some time on average. */
export function timeIssues(curve: unknown): string[] {
  const issues = validateCurve(curve, '').map((i) => i.message)
  return issues.length === 0 && !(curveMean(curve as CurveSpec) > 0) ? ['the average must be more than 0 minutes'] : issues
}

/** Everything about the work types that stops a run. Problems with the map are the compiler's job. */
export function workTypeIssues(types: readonly WorkType[], closed?: ClosedWithoutPayment, groups: readonly WorkTypeGroup[] = []): string[] {
  const out: string[] = []
  for (const t of types) {
    const at = `Work type "${workTypeName(t)}"`
    if (!shareOk(t)) out.push(`${at}: the share of volume must be between 0% and 100%.`)
    if (!(t.touches > 0 && Number.isFinite(t.touches))) out.push(`${at}: touches must be more than 0.`)
    out.push(...timeIssues(t.touchTime).map((m) => `${at}, touch time: ${m}.`))
  }
  if (groups.length > 1) {
    for (const g of groups) {
      const total = totalIssue(types.filter((t) => (t.groupId ?? groups[0].id) === g.id))
      if (total) out.push(`Work type shares in "${g.name}" ${total}`)
    }
  } else {
    const total = totalIssue(types)
    if (total) out.push(`Work type shares ${total}`)
  }
  if (closed) {
    if (!(closed.sharePercent >= 0 && closed.sharePercent <= 100)) out.push('Closed without payment: the share must be between 0% and 100%.')
    out.push(...timeIssues(closed.touchTime).map((m) => `Closed without payment, touch time: ${m}.`))
  }
  return out
}

const shareOk = (t: WorkType): boolean => t.sharePercent >= 0 && t.sharePercent <= 100

function totalIssue(types: readonly WorkType[]): string | null {
  const total = totalShare(types)
  return types.length > 0 && Number.isFinite(total) && !sharesTotal100(types) ? `must total exactly 100% (they total ${total}%).` : null
}

/** What stops a run in the shares of one input, from `typesWithMix`. */
export function mixIssues(types: readonly WorkType[]): string[] {
  const out = types.filter((t) => !shareOk(t)).map((t) => `the share of "${workTypeName(t)}" must be between 0% and 100%.`)
  const total = totalIssue(types)
  return total ? [...out, `its work type shares ${total}`] : out
}

export function sharesTotal100(types: readonly WorkType[]): boolean {
  return Math.abs(types.reduce((sum, t) => sum + t.sharePercent, 0) - 100) <= SHARE_TOLERANCE
}

/** Problems with the days set as a target. They do not stop a run, which never uses them. */
export function targetIssue({ halfClosedDays: half, mostClosedDays: most }: NonNullable<WorkType['target']>): string | null {
  if (half <= 0 || most <= 0) return 'Days must be more than 0.'
  return most < half ? 'The day by which 90% are closed cannot be before the day by which half are.' : null
}

/** One kind of work as the engine sees it. */
export interface EngineType {
  id: string
  /** Percent of the volume the shares are for: all of it, or one input's. */
  share: number
  /** The work type it comes from. None when the project has no work types. */
  workType?: WorkType
  /** This part of the work type is closed without payment. */
  closes: boolean
}

/**
 * The engine's types. Work closed without payment is a second version of each work type: it
 * behaves the same up to the step where it closes, so the mix is the same for both.
 * Empty when all work is alike.
 */
export function engineTypes(types: readonly WorkType[], closed?: ClosedWithoutPayment): EngineType[] {
  const base: Omit<EngineType, 'closes'>[] = types.length > 0
    ? types.map((t) => ({ id: t.id, share: t.sharePercent, workType: t }))
    : [{ id: 'all work', share: 100 }]
  if (!closed || closed.sharePercent === 0) return types.length > 0 ? base.map((t) => ({ ...t, closes: false })) : []
  return base.flatMap((t) => {
    const share = (t.share * closed.sharePercent) / 100
    return [
      { ...t, share: t.share - share, closes: false },
      { ...t, id: `${t.id} (closed without payment)`, share, closes: true },
    ]
  })
}

/** Handle time of one touch: the touch time for the whole piece of work, shared out over its touches. */
export function oneTouch(type: WorkType): Sampler {
  const whole = curveFromSpec(type.touchTime, `${type.id}.touchTime`)
  return (rng) => whole(rng) / type.touches
}
