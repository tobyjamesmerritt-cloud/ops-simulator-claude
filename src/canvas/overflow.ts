/**
 * Map edits for a step's limit on new work (SIM-117). Like the other edits, each returns a
 * new workflow, so one undo takes the whole edit back.
 */
import type { NewWorkLimit, Workflow } from '../types'
import { isOutside, NEW_WORK_LIMIT, paramsOf } from '../utils/new-work-limit'
import { addNode, connect, removeConnections, updateNode } from './workflow-edit'

/** Sets or clears a step's limit. The purple line goes when the step no longer sends work outside. */
export function setNewWorkLimit(workflow: Workflow, stepId: string, limit: NewWorkLimit | undefined): Workflow {
  const next = updateNode(workflow, stepId, { params: { newWorkLimit: limit } })
  if (limit?.whenFull === 'sendOutside') return next
  const purple = next.connections.filter((c) => c.fromNode === stepId && c.fromPort === 'overflow')
  return purple.length > 0 ? removeConnections(next, purple.map((c) => c.id)) : next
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

/**
 * Gives extra work somewhere to go: adds a vendor step unless the map has one, connects the
 * purple dot to it, and sends the vendor's finished work where the step sends its own.
 */
export function fixOverflow(workflow: Workflow, stepId: string): Workflow {
  const step = workflow.nodes.find((n) => n.id === stepId)
  const limit = paramsOf(step).newWorkLimit
  if (!step || !limit) return workflow
  let next = workflow
  let vendorId = workflow.nodes.find(isOutside)?.id
  if (vendorId === undefined) {
    const added = addNode(next, 'outside', placeBelow(next, step.position))
    vendorId = added.id
    next = updateNode(added.workflow, vendorId, { label: 'Vendor' })
  }
  if (!(limit.costPerItem >= 0)) next = setNewWorkLimit(next, stepId, { ...limit, costPerItem: NEW_WORK_LIMIT.costPerItem })
  const line = (from: string, port: string, to: string, toPort: string): void => {
    const result = connect(next, from, port, to, toPort)
    if (result.ok) next = result.workflow
  }
  line(stepId, 'overflow', vendorId, 'claims')
  if (!next.connections.some((c) => c.fromNode === vendorId)) {
    const own = next.connections.find((c) => c.fromNode === stepId && c.fromPort === 'igo' && c.toNode !== vendorId)
    const end = next.nodes.find((n) => n.type === 'endpoint')
    if (own) line(vendorId, 'igo', own.toNode, own.toPort)
    else if (end) line(vendorId, 'igo', end.id, 'claims')
  }
  return next
}
