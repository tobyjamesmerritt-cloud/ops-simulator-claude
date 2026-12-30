/**
 * Says in words how the work of one group moves over the map, and what is still missing (SIM-136),
 * so that groups can be set up without knowing where each setting is.
 */
import type { Workflow, WorkflowNode } from '../types'
import { flattenSubProcesses, mapAllNodes } from './sub-process'
import { createsAt, groupName, groupOfType, groupsByStep, groupsOf, inputGroup, newCreates, typesInGroup } from './work-groups'
import { workTypeName } from './work-types'

export interface GroupGuide {
  /** Where it comes from, one sentence each. Empty while nothing brings it in. */
  arrives: string[]
  /** Whether a step creates it from other work, so it is the end of the chain unless set otherwise. */
  created: boolean
  /** Where it creates other work, one sentence for each such step. */
  creates: { step: WorkflowNode; text: string }[]
  /** Steps that work on it and create nothing yet, so it could be set there. */
  canCreateAt: WorkflowNode[]
}

export const nodeName = (n: WorkflowNode): string => n.label || n.id

/** "A", "A and B", "A, B and C". */
const list = (names: string[]): string => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

export function groupGuide(workflow: Workflow, groupId: string): GroupGuide {
  const groups = groupsOf(workflow)
  const nameOf = (id: string): string => groupName(groups.find((g) => g.id === id) ?? { name: '' })
  const { nodes } = flattenSubProcesses(workflow).workflow
  const reached = groupsByStep(workflow)
  const steps = nodes.filter((n) => n.type === 'processor' && reached.get(n.id)?.has(groupId))
  const types = typesInGroup(workflow, groupId)
  const inputs = nodes.filter((n) => n.type === 'input' && inputGroup(workflow, n) === groupId)
  const created = nodes.flatMap((n) => {
    if (createsAt(workflow, n)?.groupId !== groupId) return []
    const from = [...(reached.get(n.id) ?? [])].filter((g) => g !== groupId)
    return from.length > 0 ? [`Created at ${nodeName(n)}, from finished ${list(from.map(nameOf))}.`] : []
  })
  return {
    arrives: [...(inputs.length > 0 ? [`Comes in at ${list(inputs.map(nodeName))}.`] : []), ...created],
    created: created.length > 0,
    creates: steps.flatMap((step) => {
      const creates = createsAt(workflow, step)
      if (!creates || creates.groupId === groupId) return []
      const ends = types.filter((t) => creates.except.includes(t.id)).map(workTypeName)
      const goes = types.filter((t) => groupOfType(workflow, t) === groupId && !creates.except.includes(t.id)).map(workTypeName)
      const to = nameOf(creates.groupId)
      const parts = [
        ...(goes.length > 0 ? [`each finished ${goes.join(' or ')} creates one new item in ${to}`] : []),
        ...(ends.length > 0 ? [`${list(ends)} just ${ends.length === 1 ? 'ends' : 'end'}`] : []),
      ]
      return parts.length > 0 ? [{ step, text: `At ${nodeName(step)}, ${parts.join(', and ')}.` }] : []
    }),
    canCreateAt: steps.filter((n) => !n.inside && !n.params?.outside && !createsAt(workflow, n)),
  }
}

/** Makes an input bring in this group. */
export const bringIn = (workflow: Workflow, inputId: string, groupId: string): Workflow =>
  setParams(workflow, inputId, { groupId })

/** Makes a step create new work of another group from what it finishes. */
export const createAt = (workflow: Workflow, stepId: string): Workflow =>
  setParams(workflow, stepId, { creates: newCreates(workflow, stepId) ?? undefined })

/** The box can be inside a sub-process. */
export const setParams = (workflow: Workflow, nodeId: string, params: Record<string, unknown>): Workflow =>
  ({ ...workflow, nodes: mapAllNodes(workflow.nodes, (n) => (n.id === nodeId ? { ...n, params: { ...n.params, ...params } } : n)) })
