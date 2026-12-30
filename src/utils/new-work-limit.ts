/**
 * A step's limit on new work (SIM-117, REQ-049): the settings, their checks, and the words for
 * the three things that can happen when everyone is full.
 *
 * The setting is per person, because that is how people think of it and because adding
 * people then raises the limit. The engine takes one number for the whole step.
 */
import type { Connection, NewWorkLimit, ProcessorParams, WhenFull, Workflow, WorkflowNode } from '../types'
import { insideOf, wayOutPort } from './sub-process'

/** What a limit starts with when it is switched on. The 2 a day and $50 are the PO's examples; "hold" is a guess. */
export const NEW_WORK_LIMIT: NewWorkLimit = { perPerson: 2, per: 'day', whenFull: 'hold', costPerItem: 50 }

export const WHEN_FULL_CHOICES: readonly { id: WhenFull; label: string; effect: string }[] = [
  { id: 'shareOut', label: 'Share it out anyway', effect: 'People take the extra work too. The results count it as work over the limit.' },
  { id: 'hold', label: 'Hold it in the step before', effect: 'Extra work waits where it came from until the next day or week with room. The oldest goes first.' },
  { id: 'sendOutside', label: 'Send it outside', effect: 'Extra work leaves by the purple dot and is done by others, at a cost for each item.' },
]

export const whenFullLabel = (id: WhenFull): string => WHEN_FULL_CHOICES.find((c) => c.id === id)!.label

export const paramsOf = (node: WorkflowNode | undefined): Partial<ProcessorParams> => (node?.params ?? {}) as Partial<ProcessorParams>

/** Work at this step is done by others, such as a vendor. */
export const isOutside = (node: WorkflowNode | undefined): boolean => node?.type === 'processor' && paramsOf(node).outside === true

/** The step has a purple dot. */
export const sendsOutside = (node: WorkflowNode | undefined): boolean =>
  node?.type === 'processor' && !node.inside && !isOutside(node) && paramsOf(node).newWorkLimit?.whenFull === 'sendOutside'

/**
 * The first step inside a sub-process, which takes in all its new work. The limit of the box is
 * the limit of this step (SIM-140). Undefined when the way in leads to no step of our own yet.
 */
export function firstStepInside(box: WorkflowNode | undefined): WorkflowNode | undefined {
  const inner = box ? insideOf(box) : []
  const wayIn = inner.find((n) => n.type === 'wayin')
  const line = box?.inside?.connections.find((c) => c.fromNode === wayIn?.id)
  const step = inner.find((n) => n.id === line?.toNode)
  return step?.type === 'processor' && !isOutside(step) ? step : undefined
}

export const purpleLine = (connections: readonly Connection[], stepId: string): Connection | undefined =>
  connections.find((c) => c.fromNode === stepId && c.fromPort === 'overflow')

/** Extra work sent outside by the first step of this sub-process has no line to follow inside it. */
const stuckInside = (box: WorkflowNode): boolean => {
  const first = firstStepInside(box)
  return sendsOutside(first) && !purpleLine(box.inside!.connections, first!.id)
}

/** Extra work of a step inside leaves by the purple dot of this sub-process. */
const passesOnExtraWork = (box: WorkflowNode): boolean => {
  const wayOut = insideOf(box).find((n) => wayOutPort(n) === 'overflow')
  return wayOut !== undefined && insideOf(box).some((n) => sendsOutside(n) && purpleLine(box.inside!.connections, n.id)?.toNode === wayOut.id)
}

/** New items the whole step takes in a day or week. NaN when a number is missing. */
export function stepLimit(limit: Pick<NewWorkLimit, 'perPerson'>, people: number): number {
  // Rounded first, so that 0.29 for each of 100 people is 29 and not 28.
  return Math.floor(+(limit.perPerson * people).toFixed(6))
}

/** What stops these settings from running. Whether the purple dot has a line is checked apart. */
export function newWorkLimitIssues(limit: NewWorkLimit, people: number): string[] {
  const out: string[] = []
  if (!(limit.perPerson > 0 && Number.isFinite(limit.perPerson))) out.push('"New items per person" must be more than 0.')
  else if (stepLimit(limit, people) < 1) out.push(`"New items per person" is so low that the step takes less than 1 item a ${limit.per}.`)
  if (limit.whenFull === 'sendOutside' && !(limit.costPerItem >= 0 && Number.isFinite(limit.costPerItem))) {
    out.push('"Cost of each item sent outside" must be 0 or more.')
  }
  return out
}

/** Where a step's own finished work goes, else the first end point: a vendor's work should go there too. */
export function vendorTarget(workflow: Workflow, stepId: string): { node: string; port: string } | undefined {
  const own = workflow.connections.find((c) => c.fromNode === stepId && c.fromPort === 'igo')
  if (own) return { node: own.toNode, port: own.toPort }
  const end = workflow.nodes.find((n) => n.type === 'endpoint' || (n.type === 'wayout' && n.params?.port === 'igo'))
  return end && { node: end.id, port: 'claims' }
}

/**
 * A vendor already on the map that suits this step: its work goes on to where the step's own
 * goes, or nowhere yet. Any other would skip steps, or send the work back to this one.
 */
export function vendorFor(workflow: Workflow, stepId: string): WorkflowNode | undefined {
  const target = vendorTarget(workflow, stepId)
  return workflow.nodes.find((n) => {
    if (!isOutside(n) || n.id === target?.node) return false
    const lines = workflow.connections.filter((c) => c.fromNode === n.id)
    return lines.every((c) => c.toNode === target?.node)
  })
}

/**
 * The warning when a step or sub-process sends work outside and the work has nowhere to go;
 * null when there is no such problem. `fixOverflow` puts it right.
 */
export function overflowProblem(workflow: Workflow, stepId: string): string | null {
  const step = workflow.nodes.find((n) => n.id === stepId)
  if (!step) return null
  if (step.inside && stuckInside(step)) {
    const first = firstStepInside(step)!
    return `You’ve chosen to send extra work outside, but inside the sub-process the purple dot of “${first.label || first.id}” isn’t connected.`
  }
  if (!(step.inside ? passesOnExtraWork(step) : sendsOutside(step)) || purpleLine(workflow.connections, stepId)) return null
  const vendor = vendorFor(workflow, stepId)
  if (!vendor && workflow.nodes.some(isOutside)) {
    return 'You’ve chosen to send extra work outside, but the purple dot isn’t connected, and no vendor on the map sends its work where this step does.'
  }
  return vendor
    ? `You’ve chosen to send extra work outside, but the purple dot isn’t connected to “${vendor.label || vendor.id}”.`
    : 'You’ve chosen to send extra work outside, but there’s no vendor step to send it to.'
}
