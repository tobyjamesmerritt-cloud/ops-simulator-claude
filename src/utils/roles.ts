/**
 * Roles (SIM-53, SIM-125): people set up once who can do many steps. A role is a `Team` in the
 * project file. Its people start in groups, for example 6 at 8 am and 4 at noon.
 *
 * A step has one role or people of its own. The people of a role count once, however many
 * steps they do. Every function returns a new workflow and leaves its input untouched.
 */
import type { Team, TeamShift } from '../project/project'
import type { Workflow, WorkflowNode } from '../types'
import { parseClock } from '../simulation/des/calendar'
import { isOutside, paramsOf } from './new-work-limit'
import { shrinkagePercentIssue, shrinkagePercentOf } from './shrinkage-setting'
import { allNodes, insideOf, mapAllNodes } from './sub-process'
import { describeWorkingHours, hoursADay, isAroundTheClock, withDay, workingHoursIssue, workingHoursOf } from './working-hours'

/** Soft fills for the shapes behind the steps, handed out in the order of the roles. */
export const ROLE_COLOURS = ['#f5b8dc', '#a9e3d2', '#b5d3f7', '#f7e0a3', '#d3c5f5', '#f8cbb0'] as const

export const NEW_ROLE_NAME = 'New role'
/** How much later a second group starts than the one before. A guess: 8 am and noon was the PO's example. */
const NEXT_START_HOURS = 4

export const rolesOf = (workflow: Workflow): readonly Team[] => workflow.teams ?? []
export const roleName = (role: Team): string => role.name.trim() || role.id
export const roleColour = (workflow: Workflow, roleId: string): string =>
  ROLE_COLOURS[Math.max(0, rolesOf(workflow).findIndex((r) => r.id === roleId)) % ROLE_COLOURS.length]

/** Steps with people here: not an outside step and not the box of a sub-process. */
const isStaffed = (node: WorkflowNode): boolean => node.type === 'processor' && !node.inside && !isOutside(node)
export const staffedSteps = (workflow: Workflow): WorkflowNode[] => allNodes(workflow.nodes).filter(isStaffed)

/** The id of the role that does this step. Undefined when the step has people of its own. */
export const roleIdOf = (node: WorkflowNode): string | undefined => (isStaffed(node) ? paramsOf(node).teamId : undefined)
export const roleOf = (workflow: Workflow, node: WorkflowNode): Team | undefined => {
  const id = roleIdOf(node)
  return id === undefined ? undefined : rolesOf(workflow).find((r) => r.id === id)
}
export const stepsOfRole = (workflow: Workflow, roleId: string): WorkflowNode[] =>
  staffedSteps(workflow).filter((n) => roleIdOf(n) === roleId)

/** The role to show behind a box. A sub-process shows one when the same role does all the work inside. */
export function roleBehind(node: WorkflowNode): string | undefined {
  if (!node.inside) return roleIdOf(node)
  const inside = insideOf(node).filter(isStaffed).map(roleIdOf)
  return inside.length > 0 && inside.every((id) => id === inside[0]) ? inside[0] : undefined
}

/** People in one group. A file can leave this out, and then the whole role works these hours. */
export const groupPeople = (role: Team, group: TeamShift): number => group.headcount ?? role.headcount

/** Everyone in the role, each counted once. */
export const peopleIn = (role: Team): number =>
  role.shifts.some((g) => g.headcount !== undefined) ? role.shifts.reduce((n, g) => n + groupPeople(role, g), 0) : role.headcount

/** Everyone who can work a step: its role, or people of its own. NaN when that is not filled in. */
export function peopleOn(workflow: Workflow, step: WorkflowNode): number {
  const role = roleOf(workflow, step)
  return role ? peopleIn(role) : paramsOf(step).staffCount ?? NaN
}

/** The minute of the day the first group starts. */
export const firstStart = (role: Team): number =>
  role.shifts.some(isAroundTheClock) ? 0 : Math.min(...role.shifts.map((g) => parseClock(g.start) ?? 0))

/** Length of the role's working day in minutes, for a time entered in days. The first group counts. */
export const roleDayMinutes = (role: Team): number => (role.shifts.length > 0 ? hoursADay(role.shifts[0]) * 60 : NaN)

/** Steps whose work goes first, the most urgent first. Steps the role no longer does are left out. */
export const goesFirst = (workflow: Workflow, role: Team): string[] => {
  const own = new Set(stepsOfRole(workflow, role.id).map((n) => n.id))
  return (role.goesFirst ?? []).filter((id) => own.has(id))
}

const people = (n: number): string => `${Number.isFinite(n) ? n : '?'} ${n === 1 ? 'person' : 'people'}`
export const describePeople = (role: Team): string => people(peopleIn(role))

/** e.g. "6 people work 8 hours a day, Mon to Fri, from 08:00; 4 people work …, from 12:00". */
export const describeRoleHours = (role: Team): string => role.shifts
  .map((g) => `${people(groupPeople(role, g))} ${groupPeople(role, g) === 1 ? 'works' : 'work'} ${describeWorkingHours(g)}`).join('; ')

/** What stops the role from running. */
export function roleIssues(role: Team): string[] {
  const out: string[] = []
  if (role.shifts.length === 0) out.push('it needs a start time.')
  if (!role.shifts.every((g) => Number.isInteger(groupPeople(role, g)) && groupPeople(role, g) >= 1)) {
    out.push('"People" must be a whole number, 1 or more, at each start time.')
  }
  const hours = role.shifts.map(workingHoursIssue).find((i) => i !== null)
  if (hours) out.push(hours)
  const shrinkage = shrinkagePercentIssue(role.shrinkagePercent)
  if (shrinkage) out.push(`${shrinkage}.`)
  return out
}

// ---- Edits

export function setStepRole(workflow: Workflow, stepId: string, roleId: string | undefined): Workflow {
  return {
    ...workflow,
    nodes: mapAllNodes(workflow.nodes, (n) => {
      if (n.id !== stepId) return n
      const { teamId: _old, ...params } = n.params ?? {}
      return { ...n, params: roleId === undefined ? params : { ...params, teamId: roleId } }
    }),
  }
}

function unused(taken: readonly string[], first: string, next: (i: number) => string): string {
  let name = first
  for (let i = 2; taken.includes(name); i++) name = next(i)
  return name
}

/** Makes a role out of a step's own people and hours, so that the results stay the same. */
export function addRole(workflow: Workflow, stepId: string): { workflow: Workflow; id: string } {
  const roles = rolesOf(workflow)
  const step = paramsOf(staffedSteps(workflow).find((n) => n.id === stepId))
  const id = unused(roles.map((r) => r.id), 'role-1', (i) => `role-${i}`)
  const headcount = step.staffCount ?? NaN
  const role: Team = {
    id,
    name: unused(roles.map((r) => r.name), NEW_ROLE_NAME, (i) => `${NEW_ROLE_NAME} ${i}`),
    headcount,
    shifts: [{ ...(step.workingHours ?? workingHoursOf(workflow.settings)), headcount }],
    shrinkagePercent: shrinkagePercentOf(workflow.settings),
  }
  return { workflow: setStepRole({ ...workflow, teams: [...roles, role] }, stepId, id), id }
}

export function updateRole(workflow: Workflow, roleId: string, change: Partial<Omit<Team, 'id'>>): Workflow {
  return { ...workflow, teams: rolesOf(workflow).map((r) => (r.id === roleId ? { ...r, ...change } : r)) }
}

/** Changes the groups, and the total with them. */
function withGroups(workflow: Workflow, role: Team, groups: TeamShift[]): Workflow {
  const shifts = groups.map((g) => ({ ...g, headcount: groupPeople(role, g) }))
  return updateRole(workflow, role.id, { shifts, headcount: shifts.reduce((n, g) => n + g.headcount, 0) })
}

export const updateGroup = (workflow: Workflow, role: Team, at: number, change: Partial<TeamShift>): Workflow =>
  withGroups(workflow, role, role.shifts.map((g, i) => (i === at ? { ...g, ...change } : g)))

export const removeGroup = (workflow: Workflow, role: Team, at: number): Workflow =>
  withGroups(workflow, role, role.shifts.filter((_, i) => i !== at))

/** Adds one person who starts later than the last group, for just as long and on the same days. */
export function addGroup(workflow: Workflow, role: Team): Workflow {
  const last = role.shifts[role.shifts.length - 1] ?? workingHoursOf(workflow.settings)
  const start = ((parseClock(last.start) ?? 0) + NEXT_START_HOURS * 60) % 1440
  const clock = `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`
  return withGroups(workflow, role, [...role.shifts, { ...withDay(last, clock, hoursADay(last)), headcount: 1 }])
}

/** Removes the role. Its steps go back to the people and hours they had before. */
export function removeRole(workflow: Workflow, roleId: string): Workflow {
  const steps = stepsOfRole(workflow, roleId)
  const without = steps.reduce((w, n) => setStepRole(w, n.id, undefined), workflow)
  return { ...without, teams: rolesOf(workflow).filter((r) => r.id !== roleId) }
}
