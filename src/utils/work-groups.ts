/**
 * Groups of work types, for example Calls and Claims (SIM-136). The shares in each group total
 * 100% on their own. A step can end the work it finishes and create new work of another group,
 * the way a call about a new loss becomes a claim.
 *
 * A project without a list of groups has one group, and then nothing about groups shows.
 */
import type { WorkType, WorkTypeGroup } from '../project/project'
import type { CreatesWork, InputParams, ProcessorParams, Workflow, WorkflowNode } from '../types'
import { flattenSubProcesses, mapAllNodes } from './sub-process'
import { totalShare, workTypesOf } from './work-types'

/** Names for the first two groups. The types there already go in the first (REQ-065). */
export const DEFAULT_GROUP_NAMES = ['Claims', 'Calls'] as const
const NEW_GROUP_NAME = 'New group'

export const groupName = (group: Pick<WorkTypeGroup, 'name'>): string => group.name.trim() || 'Unnamed group'

export const groupsOf = (workflow: Workflow): readonly WorkTypeGroup[] => workflow.workTypeGroups ?? []

/** Whether the project tells groups apart. */
export const hasGroups = (workflow: Workflow): boolean => groupsOf(workflow).length > 1

/** The id of a type's group. Types that name none are in the first. Undefined when the project has one group only. */
export const groupOfType = (workflow: Workflow, type: Pick<WorkType, 'groupId'>): string | undefined => type.groupId ?? groupsOf(workflow)[0]?.id

/** The types of one group. Every type when the project has no groups. */
export const typesInGroup = (workflow: Workflow, groupId: string | undefined): WorkType[] =>
  workTypesOf(workflow).filter((t) => groupOfType(workflow, t) === groupId)

/** The group an input brings in. */
export const inputGroup = (workflow: Workflow, input: WorkflowNode): string | undefined =>
  (input.params as Partial<InputParams> | undefined)?.groupId ?? groupsOf(workflow)[0]?.id

/** The group that work closed without payment is taken from. */
export const closedGroup = (workflow: Workflow): string | undefined => workflow.closedWithoutPayment?.groupId ?? groupsOf(workflow)[0]?.id

/** What a step creates from the work it finishes. Only counts in a project with groups. */
export const createsAt = (workflow: Workflow, node: WorkflowNode): CreatesWork | undefined =>
  hasGroups(workflow) && node.type === 'processor' && !node.inside && !(node.params as Partial<ProcessorParams> | undefined)?.outside
    ? (node.params as Partial<ProcessorParams> | undefined)?.creates
    : undefined

/**
 * The groups whose work gets to each step, following the lines from the inputs, by step id. A
 * sub-process box has the groups that enter it. A step that no work reaches is not in it.
 */
export function groupsByStep(workflow: Workflow): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  if (!hasGroups(workflow)) return out
  const { nodes, connections } = flattenSubProcesses(workflow).workflow
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const toVisit = nodes.filter((n) => n.type === 'input').map((n) => ({ id: n.id, group: inputGroup(workflow, n)! }))
  for (let next = toVisit.pop(); next; next = toVisit.pop()) {
    const { id, group } = next
    const seen = out.get(id) ?? new Set()
    if (seen.has(group)) continue
    out.set(id, seen.add(group))
    const node = byId.get(id)
    if (!node) continue
    const creates = createsAt(workflow, node)
    for (const c of connections) {
      if (c.fromNode !== id) continue
      // Extra work sent outside was never done here, and work sent back to this step is the same work again.
      const same = !creates || c.fromPort === 'overflow' || c.toNode === id
      toVisit.push({ id: c.toNode, group: same ? group : creates.groupId })
    }
  }
  return out
}

/** The types a step works on. Every type while no work reaches it, so that it can be set up first. */
export function typesAt(workflow: Workflow, stepId: string): WorkType[] {
  const groups = groupsByStep(workflow).get(stepId)
  const types = workTypesOf(workflow)
  return groups ? types.filter((t) => groups.has(groupOfType(workflow, t)!)) : types
}

const newId = (groups: readonly WorkTypeGroup[]): string => {
  let n = 1
  while (groups.some((g) => g.id === `group-${n}`)) n++
  return `group-${n}`
}

/** Adds a group without any types. The first time, the types there already become a group too. */
export function addGroup(workflow: Workflow): Workflow {
  const groups = groupsOf(workflow)
  const next = groups.length > 0 ? [...groups] : [{ id: 'group-1', name: DEFAULT_GROUP_NAMES[0] as string }]
  next.push({ id: newId(next), name: next.length === 1 ? DEFAULT_GROUP_NAMES[1] : NEW_GROUP_NAME })
  return {
    ...workflow,
    workTypeGroups: next,
    workTypes: workTypesOf(workflow).map((t) => ({ ...t, groupId: t.groupId ?? next[0].id })),
  }
}

export const renameGroup = (workflow: Workflow, id: string, name: string): Workflow =>
  ({ ...workflow, workTypeGroups: groupsOf(workflow).map((g) => (g.id === id ? { ...g, name } : g)) })

/** Why a group can't be removed yet, or null when it can. */
export function whyKeepGroup(workflow: Workflow, id: string): string | null {
  if (typesInGroup(workflow, id).length > 0) return 'Move or remove its work types first.'
  const users = flattenSubProcesses(workflow).workflow.nodes.filter((n) =>
    (n.type === 'input' && inputGroup(workflow, n) === id) || createsAt(workflow, n)?.groupId === id)
  return users.length > 0 ? `Used by ${users.map((n) => n.label || n.id).join(', ')}.` : null
}

/** Removes a group that nothing uses. With one group left, the project has no groups again. */
export function removeGroup(workflow: Workflow, id: string): Workflow {
  if (whyKeepGroup(workflow, id) !== null) return workflow
  const left = groupsOf(workflow).filter((g) => g.id !== id)
  const { workTypeGroups: _old, closedWithoutPayment: closed, ...rest } = workflow
  if (left.length > 1) {
    return {
      ...rest,
      workTypeGroups: left,
      // Whatever names no group is in the first one, which may be a different one now.
      workTypes: workTypesOf(workflow).map((t) => ({ ...t, groupId: groupOfType(workflow, t) })),
      nodes: workflow.nodes.map((n) => (n.type === 'input' ? { ...n, params: { ...n.params, groupId: inputGroup(workflow, n) } } : n)),
      ...(closed && { closedWithoutPayment: { ...closed, groupId: closedGroup(workflow) === id ? left[0].id : closedGroup(workflow) } }),
    }
  }
  const { groupId: _group, ...ends } = closed ?? {}
  return {
    ...rest,
    ...(closed && { closedWithoutPayment: ends as typeof closed }),
    workTypes: workTypesOf(workflow).map(({ groupId: _g, ...t }) => t),
    nodes: mapAllNodes(workflow.nodes, (n) => {
      if (!n.params || !('groupId' in n.params || 'creates' in n.params)) return n
      const { groupId: _g, creates: _c, ...params } = n.params
      return { ...n, params }
    }),
  }
}

/** Changes the shares of a group to total exactly 100, keeping how they compare. One decimal; the largest takes what is left over. */
export function scaleShares(workflow: Workflow, groupId: string | undefined): Workflow {
  const types = typesInGroup(workflow, groupId)
  const total = totalShare(types)
  if (!(total > 0) || types.some((t) => !(t.sharePercent >= 0))) return workflow
  const tenths = new Map(types.map((t) => [t.id, Math.round((t.sharePercent / total) * 1000)]))
  const largest = types.reduce((a, b) => (b.sharePercent > a.sharePercent ? b : a))
  tenths.set(largest.id, tenths.get(largest.id)! + 1000 - [...tenths.values()].reduce((a, b) => a + b, 0))
  return { ...workflow, workTypes: workTypesOf(workflow).map((t) => (tenths.has(t.id) ? { ...t, sharePercent: tenths.get(t.id)! / 10 } : t)) }
}

/** The settings "creates new work" starts with: another group than the one the step works on. Null when there is none. */
export function newCreates(workflow: Workflow, stepId: string): CreatesWork | null {
  const here = groupsByStep(workflow).get(stepId) ?? new Set([groupsOf(workflow)[1]?.id])
  const other = groupsOf(workflow).find((g) => !here.has(g.id)) ?? groupsOf(workflow)[0]
  return other ? { groupId: other.id, except: [], endId: '' } : null
}
