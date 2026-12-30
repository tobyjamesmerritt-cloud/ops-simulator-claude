/**
 * Sub-processes (SIM-129): a step whose work is drawn on a map of its own, one level deep.
 *
 * The inside starts at one way in and has one way out for each dot on the box. Before a run
 * the box is replaced by the steps inside it (`flattenSubProcesses`), so the engine never
 * sees a sub-process, and drawing the same work this way never changes the results.
 */
import type { Connection, WayOutParams, Workflow, WorkflowNode } from '../types'
import { describeOutput, OVERFLOW_OUTPUT, STEP_OUTPUTS } from './step-outputs'

export type WayOutPort = WayOutParams['port']

/** Every dot a sub-process can have, in the order they are drawn. */
export const WAYS_OUT = [...STEP_OUTPUTS, OVERFLOW_OUTPUT] as const

export const insideOf = (node: WorkflowNode): readonly WorkflowNode[] => node.inside?.nodes ?? []

export const wayOutPort = (node: WorkflowNode): WayOutPort | undefined =>
  node.type === 'wayout' ? (node.params?.port as WayOutPort | undefined) : undefined

/** The dots a sub-process box has: one for each way out inside it. */
export const waysOutOf = (box: WorkflowNode) => WAYS_OUT.filter((o) => insideOf(box).some((n) => wayOutPort(n) === o.id))

/** These boxes and every box inside them. */
export const allNodes = (nodes: readonly WorkflowNode[]): WorkflowNode[] => nodes.flatMap((n) => [n, ...insideOf(n)])

/** Changes boxes on the main map and inside sub-processes alike. */
export function mapAllNodes(nodes: readonly WorkflowNode[], change: (n: WorkflowNode) => WorkflowNode): WorkflowNode[] {
  return nodes.map((n) => {
    const next = change(n)
    return next.inside ? { ...next, inside: { ...next.inside, nodes: next.inside.nodes.map(change) } } : next
  })
}

/** The sub-process box that this box is inside, or null when it is on the main map. */
export const boxHolding = (workflow: Workflow, nodeId: string): string | null =>
  workflow.nodes.find((n) => insideOf(n).some((i) => i.id === nodeId))?.id ?? null

/** The map to edit: the inside of the sub-process `boxId`, or the main map when that is null or gone. */
export function openMap(workflow: Workflow, boxId: string | null): Workflow {
  const inside = boxId === null ? undefined : workflow.nodes.find((n) => n.id === boxId)?.inside
  if (boxId === null || !inside) return workflow
  const { nodes: _nodes, connections: _connections, stages: _stages, lanes: _lanes, ...shared } = workflow
  return { ...shared, ...inside, within: boxId }
}

export const mapHolding = (workflow: Workflow, nodeId: string): Workflow => openMap(workflow, boxHolding(workflow, nodeId))

/**
 * Puts an edited map back. A way out that was deleted takes its dot on the box with it, and so
 * the line from that dot.
 */
export function withOpenMap(workflow: Workflow, edited: Workflow): Workflow {
  const { within, nodes, connections, stages, lanes, ...shared } = edited
  // A map that is not divided has no `stages` or `lanes` at all, so that undo sees no change.
  if (within === undefined) return edited
  const { teams: _teams, workTypes: _types, workTypeGroups: _groups, closedWithoutPayment: _closed, parties: _parties, ...main } = workflow
  const ports = new Set(nodes.map(wayOutPort))
  return {
    ...main,
    ...shared,
    nodes: workflow.nodes.map((n) => {
      if (n.id !== within) return n
      const { stages: _stages, lanes: _lanes, ...inside } = n.inside!
      return { ...n, inside: { ...inside, nodes, connections, ...(stages && { stages }), ...(lanes && { lanes }) } }
    }),
    connections: workflow.connections.filter((c) => c.fromNode !== within || ports.has(c.fromPort as WayOutPort)),
  }
}

export interface FlatWorkflow {
  /** Ordinary boxes only. A step from inside a sub-process is named after both. */
  workflow: Workflow
  /** What to say when work reaches one of these boxes and can go no further, by box id. */
  deadEnds: Record<string, string>
  /** Ways out for work that is not in good order. Work sent back to a step through one is rework. */
  reworkExits: ReadonlySet<string>
  warnings: { id: string; message: string }[]
}

/**
 * Replaces each sub-process with the steps inside it. Its box becomes a junction that passes
 * work on to the first step, and each way out one that passes work on along the box's line.
 */
export function flattenSubProcesses(workflow: Workflow): FlatWorkflow {
  const deadEnds: Record<string, string> = {}
  const reworkExits = new Set<string>()
  const warnings: FlatWorkflow['warnings'] = []
  if (!workflow.nodes.some((n) => n.inside)) return { workflow, deadEnds, reworkExits, warnings }

  const boxes = new Map(workflow.nodes.filter((n) => n.inside).map((n) => [n.id, n]))
  const nodes = workflow.nodes.flatMap((box): WorkflowNode[] => {
    if (!box.inside) return [box]
    const name = box.label || box.id
    const { nodes: inner, connections } = box.inside
    deadEnds[box.id] = `Sub-process "${name}": its way in has no line. Open it and drag a line from the way in to the first step.`
    const kept = inner.filter((n) => n.type !== 'wayin').map((n): WorkflowNode => {
      const port = wayOutPort(n)
      if (port === undefined) {
        const own = n.label || n.id
        return { ...n, label: own === name ? name : `${name} › ${own}` }
      }
      const output = WAYS_OUT.find((o) => o.id === port)!
      deadEnds[n.id] = `Sub-process "${name}": some of its work leaves by the ${describeOutput(output)}, but that dot has no line. Drag a line from it to where that work goes next.`
      if (port === 'nigo') reworkExits.add(n.id)
      const line = workflow.connections.find((c) => c.fromNode === box.id && c.fromPort === port)
      if (line && !connections.some((c) => c.toNode === n.id)) {
        warnings.push({ id: line.id, message: `Sub-process "${name}": the ${describeOutput(output)}, has a line, but nothing inside goes to that way out, so nothing goes down it.` })
      }
      return { id: n.id, type: 'junction', position: n.position, label: n.label }
    })
    return [{ id: box.id, type: 'junction', position: box.position, label: name }, ...kept]
  })

  const main = workflow.connections.flatMap((c): Connection[] => {
    const box = boxes.get(c.fromNode)
    if (!box) return [c]
    const exit = insideOf(box).find((n) => wayOutPort(n) === c.fromPort)
    return exit ? [{ ...c, fromNode: exit.id, fromPort: 'merged' }] : []
  })
  const inner = [...boxes.values()].flatMap((box) => {
    const ways = new Set(insideOf(box).filter((n) => n.type === 'wayin').map((n) => n.id))
    return box.inside!.connections.map((c): Connection => (ways.has(c.fromNode) ? { ...c, fromNode: box.id, fromPort: 'merged' } : c))
  })
  return { workflow: { ...workflow, nodes, connections: [...main, ...inner] }, deadEnds, reworkExits, warnings }
}
