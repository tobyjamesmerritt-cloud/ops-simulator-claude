/**
 * Pure edits on a saved workflow: add, change, move and remove nodes, and add or remove
 * connections. The canvas, palette and inspector all go through these, so the workflow in
 * the store is always the one that is saved and run.
 *
 * Every function returns a new workflow and leaves its input untouched.
 */
import { lognormalFromTypicalSlow } from '../simulation/des/curves'
import { sendsOutside } from '../utils/new-work-limit'
import { STARTING_TIME_AWAY } from '../utils/send-out'
import { allNodes, insideOf, mapAllNodes, wayOutPort } from '../utils/sub-process'
import type { Connection, InputParams, ProcessorParams, Workflow, WorkflowNode } from '../types'

/** Drag-and-drop data type for palette items, so the canvas ignores other drops. */
export const PALETTE_DRAG_TYPE = 'application/x-ops-sim-node'

/** What the palette can add. An outside step is a step whose work is done by others. Junctions still load from files but are not offered. */
export type PaletteNodeType = 'input' | 'processor' | 'outside' | 'endpoint'

export const PALETTE_ITEMS: readonly { type: PaletteNodeType; label: string; hint: string }[] = [
  { type: 'input', label: 'Input', hint: 'Where work arrives' },
  { type: 'processor', label: 'Step', hint: 'People doing the work' },
  { type: 'outside', label: 'Outside step', hint: 'Waiting on a customer or vendor' },
  { type: 'endpoint', label: 'End point', hint: 'Where work leaves' },
]

/** Starting settings for a new input. Every value is visible and editable in the inspector. */
export const NEW_INPUT_PARAMS: InputParams = {
  demandRate: 100,
  demandUnit: 'day',
  demandProfile: 'flat',
  startTime: 0,
}

/** Starting settings for a new step: everything in good order, goes on to the next node. */
export const NEW_STEP_PARAMS: ProcessorParams = {
  staffCount: 1,
  ratePerStaff: 0,
  meanHandleTime: 10,
  handleTimeDist: 'bell',
  igoRate: 1,
  nigoRate: 0,
  escalationRate: 0,
  reworkMultiplier: 1,
  failThreshold: 10,
}

/**
 * Starting settings for an outside step. The time is a guess: half are back within 5 days and
 * 9 in 10 within 10, in days of 24 hours.
 */
export function newOutsideParams(): Pick<ProcessorParams, 'outside' | 'handleTimeCurve' | 'meanHandleTime' | 'igoRate' | 'nigoRate' | 'escalationRate'> {
  const handleTimeCurve = lognormalFromTypicalSlow(STARTING_TIME_AWAY)
  return { outside: true, handleTimeCurve, meanHandleTime: handleTimeCurve.mean, igoRate: 1, nigoRate: 0, escalationRate: 0 }
}

const DEFAULT_LABELS: Record<PaletteNodeType, string> = {
  input: 'New input',
  processor: 'New step',
  outside: 'New outside step',
  endpoint: 'End point',
}

/** Which source ports may feed which target ports (typed connections, hard constraint 6). */
export const OUT_PORTS: Record<WorkflowNode['type'], readonly Connection['fromPort'][]> = {
  input: ['claims'],
  processor: ['igo', 'nigo', 'escalate', 'overflow'],
  junction: ['merged'],
  endpoint: [],
  wayin: ['claims'],
  wayout: [],
}
export const IN_PORTS: Record<WorkflowNode['type'], readonly Connection['toPort'][]> = {
  input: [],
  processor: ['claims'],
  junction: ['flowA', 'flowB'],
  endpoint: ['claims'],
  wayin: [],
  wayout: ['claims'],
}

/** What a node is called on screen. */
export const TYPE_NAMES: Record<WorkflowNode['type'], string> = {
  input: 'Input',
  processor: 'Step',
  junction: 'Junction',
  endpoint: 'End point',
  wayin: 'Way in',
  wayout: 'Way out',
}

/** What this box is called on screen. */
export const typeName = (node: WorkflowNode): string => (node.inside ? 'Sub-process' : TYPE_NAMES[node.type])

/** A node in an edit's description, e.g. `step “Review”`. */
export function describeNode(workflow: Workflow, id: string): string {
  const node = workflow.nodes.find((n) => n.id === id)
  return node ? `${typeName(node).toLowerCase()} “${node.label || node.id}”` : id
}

/** Nodes and lines in an edit's description. The lines of a node are not mentioned. */
export function describeItems(workflow: Workflow, nodeIds: readonly string[], lineIds: readonly string[] = []): string {
  if (nodeIds.length === 1) return describeNode(workflow, nodeIds[0])
  if (nodeIds.length > 1) return `${nodeIds.length} boxes`
  return lineIds.length === 1 ? 'a line' : `${lineIds.length} lines`
}

/** A node id not used in the workflow yet, e.g. "step-3". */
export function nextNodeId(workflow: Workflow, type: WorkflowNode['type'] | PaletteNodeType): string {
  const word = type === 'processor' ? 'step' : type === 'endpoint' ? 'end' : type
  // Ids inside a sub-process carry the id of its box, so that no two boxes in a project share one.
  const prefix = workflow.within === undefined ? word : `${workflow.within}.${word}`
  const used = new Set(workflow.nodes.map((n) => n.id))
  for (let i = 1; ; i++) {
    const id = `${prefix}-${i}`
    if (!used.has(id)) return id
  }
}

export function addNode(workflow: Workflow, type: PaletteNodeType, position: { x: number; y: number }): { workflow: Workflow; id: string } {
  const id = nextNodeId(workflow, type)
  const node: WorkflowNode = { id, type: type === 'outside' ? 'processor' : type, position: { ...position }, label: DEFAULT_LABELS[type] }
  if (type === 'input') node.params = { ...NEW_INPUT_PARAMS }
  if (type === 'processor') node.params = { ...NEW_STEP_PARAMS }
  if (type === 'outside') node.params = { ...newOutsideParams() }
  return { workflow: { ...workflow, nodes: [...workflow.nodes, node] }, id }
}

export function updateNode(workflow: Workflow, id: string, change: { label?: string; params?: Record<string, unknown> }): Workflow {
  return {
    ...workflow,
    nodes: workflow.nodes.map((n) => {
      if (n.id !== id) return n
      const next: WorkflowNode = { ...n }
      if (change.label !== undefined) next.label = change.label
      if (change.params !== undefined) next.params = { ...(n.params ?? {}), ...change.params }
      return next
    }),
  }
}

export function moveNode(workflow: Workflow, id: string, position: { x: number; y: number }): Workflow {
  return {
    ...workflow,
    nodes: workflow.nodes.map((n) => (n.id === id ? { ...n, position: { x: position.x, y: position.y } } : n)),
  }
}

/**
 * Removes the nodes and every connection to or from them. Work closed without payment, and
 * work that creates nothing, also forget them: ids are used again, so it would otherwise close at a later, different step.
 */
export function removeNodes(workflow: Workflow, ids: readonly string[]): Workflow {
  // Work always needs its way in.
  const removed = workflow.nodes.filter((n) => ids.includes(n.id) && n.type !== 'wayin')
  const gone = new Set(allNodes(removed).map((n) => n.id))
  const closed = workflow.closedWithoutPayment
  return {
    ...workflow,
    ...(closed && {
      closedWithoutPayment: { ...closed, stepId: gone.has(closed.stepId) ? '' : closed.stepId, endId: gone.has(closed.endId) ? '' : closed.endId },
    }),
    nodes: mapAllNodes(workflow.nodes.filter((n) => !gone.has(n.id)), (n) => {
      const creates = (n.params as Partial<ProcessorParams> | undefined)?.creates
      return creates && gone.has(creates.endId) ? { ...n, params: { ...n.params, creates: { ...creates, endId: '' } } } : n
    }),
    connections: workflow.connections.filter((c) => !gone.has(c.fromNode) && !gone.has(c.toNode)),
  }
}

export function removeConnections(workflow: Workflow, ids: readonly string[]): Workflow {
  const gone = new Set(ids)
  return { ...workflow, connections: workflow.connections.filter((c) => !gone.has(c.id)) }
}

/**
 * Whether a step sends its work more than one way. Worked out from the shares and lines, so
 * the file format does not change. A step that does not split shows one plain exit.
 */
export function stepSplits(workflow: Workflow, stepId: string): boolean {
  const p = workflow.nodes.find((n) => n.id === stepId)?.params as Partial<ProcessorParams> | undefined
  const allInOne = p?.igoRate === 1 && !p.nigoRate && !p.escalationRate
  return !allInOne || workflow.connections.some((c) => c.fromNode === stepId && c.fromPort !== 'igo' && c.fromPort !== 'overflow')
}

/** Starting shares when a step begins to split. Visible and editable in the inspector. */
export const NEW_SPLIT = { igoRate: 0.8, nigoRate: 0.15, escalationRate: 0.05 }

/** Gives a step its three exits. A line it already has stays, as the "in good order" one. */
export function splitStep(workflow: Workflow, stepId: string): Workflow {
  return updateNode(workflow, stepId, { params: { ...NEW_SPLIT } })
}

/**
 * Sends all of a step's work by one exit again. Keeps the "in good order" line, or, when
 * there is none, the first other line, and removes the rest. The purple line is not
 * finished work, so it stays.
 */
export function joinExits(workflow: Workflow, stepId: string): Workflow {
  const lines = workflow.connections.filter((c) => c.fromNode === stepId && c.fromPort !== 'overflow')
  const keep = lines.find((c) => c.fromPort === 'igo') ?? lines[0]
  const one = updateNode(
    removeConnections(workflow, lines.filter((c) => c !== keep).map((c) => c.id)),
    stepId,
    { params: { igoRate: 1, nigoRate: 0, escalationRate: 0 } },
  )
  if (!keep || keep.fromPort === 'igo') return one
  const moved = reconnect(one, keep.id, stepId, 'igo', keep.toNode, keep.toPort)
  return moved.ok ? moved.workflow : one
}

export type ConnectResult = { ok: true; workflow: Workflow; connection: Connection } | { ok: false; reason: string }

/**
 * Adds a connection only if it is valid: both nodes exist, the ports belong to their node
 * types, and the source port is not already used (one connection per port; splits are
 * percentages on the step).
 */
export function connect(workflow: Workflow, fromNode: string, fromPort: string, toNode: string, toPort: string): ConnectResult {
  const from = workflow.nodes.find((n) => n.id === fromNode)
  const to = workflow.nodes.find((n) => n.id === toNode)
  if (!from || !to) return { ok: false, reason: 'both ends must be nodes on the canvas' }
  if (fromNode === toNode) return { ok: false, reason: 'a node cannot connect to itself' }
  if (!(OUT_PORTS[from.type] as readonly string[]).includes(fromPort)) {
    return { ok: false, reason: `a ${from.type} cannot send work from "${fromPort}"` }
  }
  if (from.inside) {
    if (!insideOf(from).some((n) => wayOutPort(n) === fromPort)) return { ok: false, reason: 'that sub-process has no way out by that dot' }
  } else if (fromPort === 'overflow' && !sendsOutside(from)) {
    return { ok: false, reason: 'that step does not send work outside' }
  }
  if (!(IN_PORTS[to.type] as readonly string[]).includes(toPort)) {
    return { ok: false, reason: `a ${to.type} cannot receive work on "${toPort}"` }
  }
  if (workflow.connections.some((c) => c.fromNode === fromNode && c.fromPort === fromPort)) {
    return { ok: false, reason: `"${fromPort}" of "${from.label || from.id}" is already connected` }
  }
  const connection: Connection = {
    id: `${fromNode}.${fromPort}->${toNode}.${toPort}`,
    fromNode,
    fromPort: fromPort as Connection['fromPort'],
    toNode,
    toPort: toPort as Connection['toPort'],
  }
  return { ok: true, connection, workflow: { ...workflow, connections: [...workflow.connections, connection] } }
}

/**
 * Moves one or both ends of a line, under the same rules as a new connection. The line's own
 * port does not count as used. The line gets a new id, because ids are made from the two ends.
 */
export function reconnect(
  workflow: Workflow, connectionId: string, fromNode: string, fromPort: string, toNode: string, toPort: string,
): ConnectResult {
  const index = workflow.connections.findIndex((c) => c.id === connectionId)
  if (index === -1) return { ok: false, reason: 'that line is no longer on the canvas' }
  const result = connect(removeConnections(workflow, [connectionId]), fromNode, fromPort, toNode, toPort)
  if (!result.ok) return result
  const connections = workflow.connections.map((c, i) => (i === index ? result.connection : c))
  return { ...result, workflow: { ...workflow, connections } }
}

/** An empty workflow. */
export function emptyWorkflow(settings: Workflow['settings']): Workflow {
  return { nodes: [], connections: [], settings: { ...settings } }
}

/**
 * Converts a percentage typed in the inspector into the stored 0–1 rate, rounded so
 * that shares typed as whole or decimal percentages still total exactly 1.
 */
export function percentToRate(percent: number): number {
  return Math.round(percent * 1e4) / 1e6
}

export function rateToPercent(rate: number): number {
  return Math.round(rate * 1e6) / 1e4
}
