/** Converts a saved workflow into React Flow nodes and edges, so an opened file is drawn. */
import type { Edge, Node } from '@xyflow/react'
import type { Workflow } from '../types'
import { isOutside, overflowProblem, sendsOutside } from '../utils/new-work-limit'
import { partiesOf, partyName, waitsOn } from '../utils/parties'
import { roleName, roleOf } from '../utils/roles'
import { subProcessTimes } from '../utils/sub-process-times'
import { stepsInside } from './sub-process-edit'
import { waysOutOf } from '../utils/sub-process'
import { stepSplits } from './workflow-edit'

export function toFlowElements(workflow: Workflow): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = workflow.nodes.map((n) => {
    const role = roleOf(workflow, n)
    return {
    id: n.id,
    type: n.inside ? 'subprocess' : n.type,
    // Work always needs its way in.
    ...(n.type === 'wayin' && { deletable: false }),
    position: { ...n.position },
    data: {
      label: n.label,
      params: n.params,
      ...(n.inside ? { ways: waysOutOf(n), steps: stepsInside(n), times: subProcessTimes(workflow, n) } : n.type === 'processor' ? {
        splits: stepSplits(workflow, n.id),
        ...(role && { role: roleName(role) }),
        ...(isOutside(n) && { waitsOn: partyName(partiesOf(workflow), waitsOn(n)) }),
        // A line in the file keeps its dot, so that it can be seen and removed.
        ...(sendsOutside(n) || workflow.connections.some((c) => c.fromNode === n.id && c.fromPort === 'overflow') ? { overflow: true } : {}),
        ...(overflowProblem(workflow, n.id) !== null ? { overflowProblem: true } : {}),
      } : {}),
    },
    }
  })
  const edges: Edge[] = workflow.connections.map((c) => ({
    id: c.id,
    source: c.fromNode,
    sourceHandle: c.fromPort,
    target: c.toNode,
    targetHandle: c.toPort,
    ...(c.fromPort === 'overflow' ? { className: 'overflow-line' } : {}),
  }))
  return { nodes, edges }
}
