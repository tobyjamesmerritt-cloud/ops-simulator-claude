/**
 * Map edits for a step's limit on new work (SIM-117). Like the other edits, each returns a
 * new workflow, so one undo takes the whole edit back.
 */
import type { NewWorkLimit, Workflow } from '../types'
import { firstStepInside, NEW_WORK_LIMIT, overflowProblem, paramsOf, purpleLine, purpleWayOut, vendorFor, vendorTarget } from '../utils/new-work-limit'
import { boxHolding, openMap, withOpenMap, wayOutPort } from '../utils/sub-process'
import { addWayOut } from './sub-process-edit'
import { addNode, connect, removeConnections, removeNodes, updateNode } from './workflow-edit'

/** Sets or clears a step's limit. The purple line goes when the step no longer sends work outside. */
export function setNewWorkLimit(workflow: Workflow, stepId: string, limit: NewWorkLimit | undefined): Workflow {
  const next = updateNode(workflow, stepId, { params: { newWorkLimit: limit } })
  if (limit?.whenFull === 'sendOutside') return next
  const purple = next.connections.filter((c) => c.fromNode === stepId && c.fromPort === 'overflow')
  return purple.length > 0 ? removeConnections(next, purple.map((c) => c.id)) : next
}

/**
 * Sets or clears the limit of a sub-process: the limit of the first step inside. Extra work sent
 * outside gets its way out and its line inside too, so the box has its purple dot. A line that
 * step already has, such as one to a vendor inside, stays.
 */
export function setBoxLimit(workflow: Workflow, boxId: string, limit: NewWorkLimit | undefined): Workflow {
  const first = firstStepInside(workflow.nodes.find((n) => n.id === boxId))
  if (!first) return workflow
  const before = openMap(workflow, boxId)
  let map = setNewWorkLimit(before, first.id, limit)
  if (limit?.whenFull === 'sendOutside') {
    if (!purpleLine(map.connections, first.id)) map = connectToWayOut(map, first.id)
  } else {
    // The way out goes with its last line, and so does the purple dot of the box.
    const wayOut = purpleLine(before.connections, first.id)?.toNode
    const unused = map.nodes.some((n) => n.id === wayOut && wayOutPort(n) === 'overflow') && !map.connections.some((c) => c.toNode === wayOut)
    if (unused) map = removeNodes(map, [wayOut!])
  }
  return withOpenMap(workflow, map)
}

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

/** An empty cost gets the default back. */
const withCost = (limit: NewWorkLimit): NewWorkLimit => (limit.costPerItem >= 0 ? limit : { ...limit, costPerItem: NEW_WORK_LIMIT.costPerItem })

/**
 * Gives extra work somewhere to go: adds a vendor step unless the map has one that suits, connects the
 * purple dot of the step or sub-process to it, and sends the vendor's finished work where the step sends its own.
 */
export function fixOverflow(workflow: Workflow, stepId: string): Workflow {
  const step = workflow.nodes.find((n) => n.id === stepId)
  const limit = paramsOf(step?.inside ? firstStepInside(step) : step).newWorkLimit
  if (!step || !(limit || step.inside)) return workflow
  let next = workflow
  if (step.inside) {
    if (limit?.whenFull === 'sendOutside') next = setBoxLimit(next, stepId, withCost(limit))
    if (overflowProblem(next, stepId) === null) return next
  }
  if (purpleWayOut(workflow)) return connectToWayOut(setNewWorkLimit(next, stepId, withCost(limit!)), stepId)
  let vendorId = vendorFor(workflow, stepId)?.id
  if (vendorId === undefined) {
    const added = addNode(next, 'outside', placeBelow(next, step.position))
    vendorId = added.id
    const taken = (label: string): boolean => workflow.nodes.some((n) => n.label === label)
    let label = 'Vendor'
    for (let k = 2; taken(label); k++) label = `Vendor ${k}`
    next = updateNode(added.workflow, vendorId, { label })
  }
  if (!step.inside && limit !== withCost(limit!)) next = setNewWorkLimit(next, stepId, withCost(limit!))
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
 * The same for a step anywhere in the project. Extra work that leaves the sub-process holding the
 * step also gets its line on the main map, so one fix takes it all the way to a vendor.
 */
export function fixOverflowAnywhere(workflow: Workflow, stepId: string): Workflow {
  const boxId = boxHolding(workflow, stepId)
  if (boxId === null) return fixOverflow(workflow, stepId)
  const next = withOpenMap(workflow, fixOverflow(openMap(workflow, boxId), stepId))
  return overflowProblem(next, boxId) === null ? next : fixOverflow(next, boxId)
}

/** Puts the unused purple way out of a sub-process to use: the step gets a limit that sends extra work outside, and the lines for it. */
export function putWayOutToUse(workflow: Workflow, stepId: string): Workflow {
  const map = openMap(workflow, boxHolding(workflow, stepId))
  const limit = paramsOf(map.nodes.find((n) => n.id === stepId)).newWorkLimit ?? NEW_WORK_LIMIT
  return fixOverflowAnywhere(withOpenMap(workflow, setNewWorkLimit(map, stepId, { ...limit, whenFull: 'sendOutside' })), stepId)
}
