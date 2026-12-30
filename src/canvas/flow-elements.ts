/** Converts a saved workflow into React Flow nodes and edges, so an opened file is drawn. */
import type { Edge, Node } from '@xyflow/react'
import type { Workflow, WorkflowNode } from '../types'
import { firstStepInside, isOutside, overflowProblem, paramsOf, sendsOut, sendsOutside } from '../utils/new-work-limit'
import { partiesOf, partyName, waitsOn } from '../utils/parties'
import { unreachedSteps } from '../utils/reach'
import { describeSendOut, vendorProblem } from '../utils/send-out'
import { roleName, roleOf } from '../utils/roles'
import { subProcessTimes } from '../utils/sub-process-times'
import { stepsInside } from './sub-process-edit'
import { wayOutPort, waysOutOf } from '../utils/sub-process'
import { createsAt, groupName, groupsOf, hasGroups, inputGroup } from '../utils/work-groups'
import { stepSplits } from './workflow-edit'

const nameOf = (workflow: Workflow, id: string | undefined): string => groupName(groupsOf(workflow).find((g) => g.id === id) ?? { name: '' })

/** What the step creates from the work it finishes, for its box. */
function creating(workflow: Workflow, step: WorkflowNode): { creates?: string } {
  const creates = createsAt(workflow, step)
  return creates ? { creates: nameOf(workflow, creates.groupId) } : {}
}

/** `whole` is the project's main map, for what depends on the rest of it when `workflow` is the inside of a sub-process. */
export function toFlowElements(workflow: Workflow, whole: Workflow = workflow): { nodes: Node[]; edges: Edge[] } {
  const unreached = unreachedSteps(whole)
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
      ...(unreached.has(n.id) && { unreached: true }),
      ...(wayOutPort(n) === 'overflow' && !workflow.connections.some((c) => c.toNode === n.id) && { unused: true }),
      ...(n.inside ? { ways: waysOutOf(n), steps: stepsInside(n), times: subProcessTimes(workflow, n), limit: paramsOf(firstStepInside(n)).newWorkLimit, overflowProblem: overflowProblem(workflow, n.id) !== null } : n.type === 'processor' ? {
        splits: stepSplits(workflow, n.id),
        ...(role && { role: roleName(role) }),
        ...(isOutside(n) && { waitsOn: partyName(partiesOf(workflow), waitsOn(n)) }),
        // A line in the file keeps its dot, so that it can be seen and removed.
        ...(sendsOutside(n) || workflow.connections.some((c) => c.fromNode === n.id && c.fromPort === 'overflow') ? { overflow: true } : {}),
        ...(overflowProblem(workflow, n.id) !== null ? { overflowProblem: true } : {}),
        ...(sendsOut(paramsOf(n)) && !isOutside(n) && { sendOut: describeSendOut(paramsOf(n).sendOut!) }),
        ...(vendorProblem(whole, n.id) !== null && { vendorProblem: true }),
        ...creating(workflow, n),
      } : n.type === 'input' && hasGroups(workflow) ? { group: nameOf(workflow, inputGroup(workflow, n)) } : {}),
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
