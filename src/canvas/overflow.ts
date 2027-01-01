/**
 * Map edits for work that a step sends outside, and its limit on new work (SIM-117, SIM-65). Like the other edits, each returns a
 * new workflow, so one undo takes the whole edit back.
 */
import type { NewWorkLimit, ProcessorParams, SendOut, Workflow, WorkflowNode } from '../types'
import { firstStepInside, isOutside, NEW_WORK_LIMIT, overflowProblem, paramsOf, purpleLine, purpleWayOut, sendsOut, sendsOutside, vendorFor, vendorTarget } from '../utils/new-work-limit'
import { matchVendor, SEND_OUT } from '../utils/send-out'
import { boxHolding, openMap, withOpenMap, wayOutPort } from '../utils/sub-process'
import { addWayOut } from './sub-process-edit'
import { addNode, connect, removeConnections, removeNodes, updateNode } from './workflow-edit'

/** The settings of a step that can send work outside. */
type OutsideSettings = Partial<Pick<ProcessorParams, 'newWorkLimit' | 'sendOut'>>

/** Changes them. The purple line goes when the step no longer sends work outside. */
function setStep(workflow: Workflow, stepId: string, params: OutsideSettings): Workflow {
  const next = updateNode(workflow, stepId, { params })
  if (sendsOutside(next.nodes.find((n) => n.id === stepId))) return next
  const purple = next.connections.filter((c) => c.fromNode === stepId && c.fromPort === 'overflow')
  return purple.length > 0 ? removeConnections(next, purple.map((c) => c.id)) : next
}

/** Sets or clears a step's limit on new work. */
export const setNewWorkLimit = (workflow: Workflow, stepId: string, newWorkLimit: NewWorkLimit | undefined): Workflow =>
  setStep(workflow, stepId, { newWorkLimit })

/** Sets or clears what a step sends outside after hours or for waiting. */
export const setSendOut = (workflow: Workflow, stepId: string, sendOut: SendOut | undefined): Workflow =>
  setStep(workflow, stepId, { sendOut })

/**
 * The same settings for a sub-process: those of the first step inside. Work sent
 * outside gets its way out and its line inside too, so the box has its purple dot. A line that
 * step already has, such as one to a vendor inside, stays.
 */
function setBox(workflow: Workflow, boxId: string, params: OutsideSettings): Workflow {
  const first = firstStepInside(workflow.nodes.find((n) => n.id === boxId))
  if (!first) return workflow
  const before = openMap(workflow, boxId)
  let map = setStep(before, first.id, params)
  if (sendsOutside(map.nodes.find((n) => n.id === first.id))) {
    if (!purpleLine(map.connections, first.id)) map = connectToWayOut(map, first.id)
  } else {
    // The way out goes with its last line, and so does the purple dot of the box.
    const wayOut = purpleLine(before.connections, first.id)?.toNode
    const unused = map.nodes.some((n) => n.id === wayOut && wayOutPort(n) === 'overflow') && !map.connections.some((c) => c.toNode === wayOut)
    if (unused) map = removeNodes(map, [wayOut!])
  }
  return withOpenMap(workflow, map)
}

export const setBoxLimit = (workflow: Workflow, boxId: string, newWorkLimit: NewWorkLimit | undefined): Workflow =>
  setBox(workflow, boxId, { newWorkLimit })

export const setBoxSendOut = (workflow: Workflow, boxId: string, sendOut: SendOut | undefined): Workflow =>
  setBox(workflow, boxId, { sendOut })

/** Joins the purple dot of a step inside a sub-process to the purple way out, and adds that when it isn't there. */
function connectToWayOut(map: Workflow, stepId: string): Workflow {
  let next = map
  let wayOutId = purpleWayOut(map)?.id
  if (wayOutId === undefined) {
    const ways = map.nodes.filter((n) => n.type === 'wayout').map((n) => n.position)
    const at = ways.length > 0 ? { x: Math.max(...ways.map((p) => p.x)), y: Math.max(...ways.map((p) => p.y)) + 110 } : { x: 620, y: 210 }
    const added = addWayOut(map, 'overflow', at)
    next = added.workflow
    wayOutId = added.id
  }
  const result = connect(next, stepId, 'overflow', wayOutId, 'claims')
  return result.ok ? result.workflow : next
}

/** Room for one box and the gap around it. */
const BOX = { width: 240, height: 130 }

/** The first free place below a step, a little to the right. */
function placeBelow(workflow: Workflow, at: { x: number; y: number }): { x: number; y: number } {
  const place = { x: at.x + 60, y: at.y + 180 }
  const taken = (): boolean =>
    workflow.nodes.some((n) => Math.abs(n.position.x - place.x) < BOX.width && Math.abs(n.position.y - place.y) < BOX.height)
  while (taken()) place.y += BOX.height
  return place
}

/** An empty cost gets the default back. Undefined when none was empty. */
function filledCosts({ newWorkLimit: limit, sendOut }: OutsideSettings): OutsideSettings | undefined {
  const filled = {
    ...(limit?.whenFull === 'sendOutside' && !(limit.costPerItem >= 0) && { newWorkLimit: { ...limit, costPerItem: NEW_WORK_LIMIT.costPerItem } }),
    ...(sendOut && !(sendOut.costPerItem >= 0) && { sendOut: { ...sendOut, costPerItem: SEND_OUT.costPerItem } }),
  }
  return Object.keys(filled).length > 0 ? filled : undefined
}

/**
 * Gives work sent outside somewhere to go: adds a vendor step unless the map has one that suits, connects the
 * purple dot of the step or sub-process to it, and sends the vendor's finished work where the step sends its own.
 */
export function fixOverflow(workflow: Workflow, stepId: string): Workflow {
  const step = workflow.nodes.find((n) => n.id === stepId)
  const sender = step?.inside ? firstStepInside(step) : step
  if (!step || !(sendsOutside(sender) || step.inside)) return workflow
  let next = workflow
  const filled = filledCosts(paramsOf(sender))
  if (step.inside) {
    if (sendsOutside(sender)) next = setBox(next, stepId, filled ?? {})
    if (overflowProblem(next, stepId) === null) return next
  } else if (filled) next = setStep(next, stepId, filled)
  if (purpleWayOut(workflow)) return connectToWayOut(next, stepId)
  let vendorId = vendorFor(workflow, stepId)?.id
  if (vendorId === undefined) {
    const added = addNode(next, 'outside', placeBelow(next, step.position))
    vendorId = added.id
    const taken = (label: string): boolean => workflow.nodes.some((n) => n.label === label)
    let label = 'Vendor'
    for (let k = 2; taken(label); k++) label = `Vendor ${k}`
    next = updateNode(added.workflow, vendorId, { label })
  }
  const line = (from: string, port: string, to: string, toPort: string): void => {
    const result = connect(next, from, port, to, toPort)
    if (result.ok) next = result.workflow
  }
  line(stepId, 'overflow', vendorId, 'claims')
  if (!next.connections.some((c) => c.fromNode === vendorId)) {
    const target = vendorTarget(workflow, stepId)
    if (target) line(vendorId, 'igo', target.node, target.port)
  }
  return next
}

/**
 * The same for a step anywhere in the project. Work that leaves the sub-process holding the
 * step also gets its line on the main map, so one fix takes it all the way to a vendor that is ready for it.
 */
export function fixOverflowAnywhere(workflow: Workflow, stepId: string): Workflow {
  const boxId = boxHolding(workflow, stepId)
  if (boxId === null) return readyVendor(fixOverflow(workflow, stepId), stepId)
  const next = withOpenMap(workflow, fixOverflow(openMap(workflow, boxId), stepId))
  return readyVendor(overflowProblem(next, boxId) === null ? next : fixOverflow(next, boxId), stepId)
}

/** Work sent from a sub-process is sent by its first step. */
const readyVendor = (workflow: Workflow, id: string): Workflow =>
  matchVendor(workflow, firstStepInside(workflow.nodes.find((n) => n.id === id))?.id ?? id)

/** Boxes on this map whose work a vendor could take: our own steps, and sub-processes with a first step. */
export const canSendTo = (map: Workflow, vendorId: string): WorkflowNode[] =>
  map.nodes.filter((n) => n.id !== vendorId && n.type === 'processor' && !isOutside(n) && (!n.inside || firstStepInside(n) !== undefined))

/**
 * Puts a vendor that gets no work to use: the step sends it work after hours and after a wait,
 * and the vendor's finished work goes where the step sends its own. `boxId` is the open sub-process, if any.
 */
export function sendWorkTo(workflow: Workflow, boxId: string | null, stepId: string, vendorId: string): Workflow {
  let map = openMap(workflow, boxId)
  const step = map.nodes.find((n) => n.id === stepId)
  const sender = step?.inside ? firstStepInside(step) : step
  if (!step || !sender) return workflow
  const sendOut = sendsOut(paramsOf(sender)) ? paramsOf(sender).sendOut : SEND_OUT
  map = (step.inside ? setBoxSendOut : setSendOut)(map, stepId, sendOut)
  const old = purpleLine(map.connections, stepId)
  if (old) map = removeConnections(map, [old.id])
  const line = (from: string, port: string, to: string, toPort: string): void => {
    const result = connect(map, from, port, to, toPort)
    if (result.ok) map = result.workflow
  }
  const target = vendorTarget(map, stepId)
  line(stepId, 'overflow', vendorId, 'claims')
  if (target && target.node !== vendorId && !map.connections.some((c) => c.fromNode === vendorId)) line(vendorId, 'igo', target.node, target.port)
  return matchVendor(withOpenMap(workflow, map), sender.id)
}

/** Puts the unused purple way out of a sub-process to use: a step that sends nothing outside yet gets a limit that does, and the lines for it. */
export function putWayOutToUse(workflow: Workflow, stepId: string): Workflow {
  const map = openMap(workflow, boxHolding(workflow, stepId))
  const step = map.nodes.find((n) => n.id === stepId)
  if (sendsOutside(step)) return fixOverflowAnywhere(workflow, stepId)
  return sendExtraOutside(workflow, stepId)
}

/** Has a step send the work over its limit outside, whatever it did with it before, with the lines and the vendor for it. */
export function sendExtraOutside(workflow: Workflow, stepId: string): Workflow {
  const map = openMap(workflow, boxHolding(workflow, stepId))
  const step = map.nodes.find((n) => n.id === stepId)
  if (!step) return workflow
  const limit = paramsOf(step).newWorkLimit ?? NEW_WORK_LIMIT
  return fixOverflowAnywhere(withOpenMap(workflow, setNewWorkLimit(map, stepId, { ...limit, whenFull: 'sendOutside' })), stepId)
}
