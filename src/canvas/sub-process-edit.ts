/** Map edits for sub-processes (SIM-129). Like the other edits, each returns a new workflow, so one undo takes it all back. */
import type { Connection, Workflow, WorkflowNode } from '../types'
import { insideOf, WAYS_OUT, wayOutPort, type WayOutPort } from '../utils/sub-process'
import { isOutside } from '../utils/new-work-limit'
import { addNode, updateNode } from './workflow-edit'

/** Whether this box can become a sub-process. One inside another can't: they go one level deep. */
export const canHoldSteps = (map: Workflow, node: WorkflowNode): boolean =>
  map.within === undefined && node.type === 'processor' && !node.inside && !isOutside(node)

const line = (fromNode: string, fromPort: Connection['fromPort'], toNode: string): Connection =>
  ({ id: `${fromNode}.${fromPort}->${toNode}.claims`, fromNode, fromPort, toNode, toPort: 'claims' })

function wayOut(boxId: string, port: WayOutPort, position: { x: number; y: number }): WorkflowNode {
  return { id: `${boxId}.out-${port}`, type: 'wayout', position, label: WAYS_OUT.find((o) => o.id === port)!.name, params: { port } }
}

/**
 * Turns a step into a sub-process. The step moves inside with all its settings, and the box
 * keeps its name, its place and its lines, so a run gives the same results as before.
 */
export function turnIntoSubProcess(workflow: Workflow, stepId: string): Workflow {
  const step = workflow.nodes.find((n) => n.id === stepId)
  if (!step || !canHoldSteps(workflow, step)) return workflow
  const rate: Record<WayOutPort, unknown> = {
    igo: step.params?.igoRate, nigo: step.params?.nigoRate, escalate: step.params?.escalationRate, overflow: undefined,
  }
  const used = WAYS_OUT.filter(({ id }) => rate[id] !== undefined && rate[id] !== 0 || workflow.connections.some((c) => c.fromNode === stepId && c.fromPort === id))
  // An empty split still needs somewhere for its work to leave.
  const ports = used.length > 0 ? used : [WAYS_OUT[0]]

  const wayIn: WorkflowNode = { id: `${stepId}.in`, type: 'wayin', position: { x: 0, y: 100 }, label: 'Way in' }
  const inner: WorkflowNode = { ...step, id: `${stepId}.step-1`, position: { x: 260, y: 90 } }
  const outs = ports.map(({ id }, i) => wayOut(stepId, id, { x: 620, y: 100 + (i - (ports.length - 1) / 2) * 110 }))
  const { params: _params, ...box } = step
  const closed = workflow.closedWithoutPayment
  const renamed = (id: string): string => (id === stepId ? inner.id : id)
  return {
    ...workflow,
    ...(workflow.teams && {
      teams: workflow.teams.map((t) => ({
        ...t,
        ...(t.goesFirst && { goesFirst: t.goesFirst.map(renamed) }),
        ...(t.split && { split: { ...t.split, steps: t.split.steps.map(renamed) } }),
      })),
    }),
    ...(closed?.stepId === stepId && { closedWithoutPayment: { ...closed, stepId: inner.id } }),
    nodes: workflow.nodes.map((n) => (n.id === stepId
      ? {
          ...box,
          inside: {
            nodes: [wayIn, inner, ...outs],
            connections: [line(wayIn.id, 'claims', inner.id), ...outs.map((o) => line(inner.id, wayOutPort(o)!, o.id))],
          },
        }
      : n)),
  }
}

/** Adds a sub-process to the main map, with one step in it to start from. */
export function addSubProcess(workflow: Workflow, position: { x: number; y: number }): { workflow: Workflow; id: string } {
  const added = addNode(workflow, 'processor', position)
  const box = updateNode(turnIntoSubProcess(added.workflow, added.id), added.id, { label: 'New sub-process' })
  return { workflow: box, id: added.id }
}

/** The ways out that the open sub-process does not have yet. */
export const missingWaysOut = (map: Workflow) =>
  WAYS_OUT.filter((o) => !map.nodes.some((n) => wayOutPort(n) === o.id))

/** Adds a way out to the open sub-process, and so a dot to its box. */
export function addWayOut(map: Workflow, port: WayOutPort, position: { x: number; y: number }): { workflow: Workflow; id: string } {
  const node = wayOut(map.within!, port, position)
  return { workflow: { ...map, nodes: [...map.nodes, node] }, id: node.id }
}

/** How many steps are inside, ways in and out not counted. */
export const stepsInside = (box: WorkflowNode): number => insideOf(box).filter((n) => n.type === 'processor').length
