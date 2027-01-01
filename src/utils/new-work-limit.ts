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

/** The settings that send work outside after hours or for waiting do something. */
export const sendsOut = (p: Partial<ProcessorParams>): boolean =>
  p.sendOut !== undefined && (p.sendOut.afterHours || p.sendOut.longestWait !== undefined || Object.values(p.sendOut.byType ?? {}).some((x) => x !== 'never'))

/** The step has a purple dot: it sends work outside when it is full, after hours, or after a wait. */
export const sendsOutside = (node: WorkflowNode | undefined): boolean =>
  node?.type === 'processor' && !node.inside && !isOutside(node) && (paramsOf(node).newWorkLimit?.whenFull === 'sendOutside' || sendsOut(paramsOf(node)))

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

/** On the inside of a sub-process: the way out for extra work, when it has one. */
export const purpleWayOut = (map: Workflow): WorkflowNode | undefined => map.nodes.find((n) => wayOutPort(n) === 'overflow')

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
 * The vendor on the map that this step should send work to. First one that no line leads to, because it
 * was most likely drawn for this (SIM-142): best one whose work goes on to where the step's own goes, or
 * nowhere yet, then the nearest. Its own line on is the user's choice and stays. Otherwise a vendor in use,
 * but only when its work goes where the step's own goes: any other would skip steps.
 */
export function vendorFor(workflow: Workflow, stepId: string): WorkflowNode | undefined {
  const target = vendorTarget(workflow, stepId)
  const { nodes, connections } = workflow
  const at = nodes.find((n) => n.id === stepId)?.position ?? { x: 0, y: 0 }
  const distance = (n: WorkflowNode): number => Math.hypot(n.position.x - at.x, n.position.y - at.y)
  const suits = (n: WorkflowNode): boolean => connections.every((c) => c.fromNode !== n.id || c.toNode === target?.node)
  // A wait on a customer is not someone to send work to, and a line back to the step would go round for ever.
  const unused = (n: WorkflowNode): boolean =>
    paramsOf(n).waitingOn !== 'customer' && !connections.some((c) => c.toNode === n.id || (c.fromNode === n.id && c.toNode === stepId))
  const vendors = nodes.filter((n) => isOutside(n) && n.id !== target?.node)
  const free = vendors.filter(unused).sort((a, b) => Number(suits(b)) - Number(suits(a)) || distance(a) - distance(b))
  return free[0] ?? vendors.find(suits)
}

/** Where the vendor's own line goes, when that is somewhere else than where the step sends its work. */
function goesElsewhere(workflow: Workflow, stepId: string, vendor: WorkflowNode): string {
  const target = vendorTarget(workflow, stepId)
  const line = workflow.connections.find((c) => c.fromNode === vendor.id && c.toNode !== target?.node)
  if (!line || !target) return ''
  const named = (id: string): string => { const n = workflow.nodes.find((x) => x.id === id); return `“${n?.label || id}”` }
  return ` Its finished work goes to ${named(line.toNode)}, not to ${named(target.node)} like the work of this step. Move that line if that isn’t what you want.`
}

export interface UnusedWayOut {
  why: string
  /** The step whose extra work can leave by it, when the app can set that up. */
  stepId?: string
}

/**
 * Why no work leaves by the purple way out of the sub-process `boxId`, and which step could use
 * it (SIM-141). Null when it has a line, or when there is no such way out.
 */
export function unusedWayOut(workflow: Workflow, boxId: string): UnusedWayOut | null {
  const box = workflow.nodes.find((n) => n.id === boxId)
  const inner = box ? insideOf(box) : []
  const lines = box?.inside?.connections ?? []
  const wayOut = inner.find((n) => wayOutPort(n) === 'overflow')
  if (!wayOut || lines.some((c) => c.toNode === wayOut.id)) return null
  const nothing = 'Nothing leaves by this yet. It is for work that a step sends outside.'
  const named = (n: WorkflowNode): string => `“${n.label || n.id}”`
  const waiting = inner.find((n) => sendsOutside(n) && !purpleLine(lines, n.id))
  if (waiting) return { why: `${nothing} ${named(waiting)} sends work outside, but its purple dot isn’t connected to this.`, stepId: waiting.id }
  const first = firstStepInside(box)
  if (!first) return { why: `${nothing} First draw a line from the way in to a step with people.` }
  if (sendsOutside(first)) return { why: `${nothing} ${named(first)} already sends that work to a step in here, so you can delete this.` }
  return { why: `${nothing} So far no step in here does that: a step gets a purple dot once it sends work outside.`, stepId: first.id }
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
    return `You’ve chosen to send work outside, but inside the sub-process the purple dot of “${first.label || first.id}” isn’t connected.`
  }
  if (!(step.inside ? passesOnExtraWork(step) : sendsOutside(step)) || purpleLine(workflow.connections, stepId)) return null
  const wayOut = purpleWayOut(workflow)
  if (wayOut) return `You’ve chosen to send work outside, but the purple dot isn’t connected to the way out “${wayOut.label}”.`
  const vendor = vendorFor(workflow, stepId)
  if (!vendor && workflow.nodes.some(isOutside)) {
    return 'You’ve chosen to send work outside, but the purple dot isn’t connected, and no vendor on the map sends its work where this step does.'
  }
  return vendor
    ? `You’ve chosen to send work outside, but the purple dot isn’t connected to “${vendor.label || vendor.id}”.${goesElsewhere(workflow, stepId, vendor)}`
    : 'You’ve chosen to send work outside, but there’s no vendor step to send it to.'
}
