/**
 * Finds the step or role that holds the work up (SIM-113), from the results of a run. A limit on
 * new work comes first: work held by it never reaches the people, so they look fine or idle.
 */
import type { RunOutcome } from '../run/run-workflow'
import { formatCount, formatPercent, isHoldingBack, roleRows, overloadCell } from '../results/results-view'
import { roleName } from '../utils/roles'

type Done = Extract<RunOutcome, { status: 'done' }>

/** People less busy than this could be fewer. A guess. */
export const IDLE_BELOW = 0.5

export type Problem = {
  /** e.g. "First contact is full, and work piles up in front of it." */
  title: string
  facts: string
} & (
  | { kind: 'limit'; stepId: string; roleId?: string }
  | { kind: 'short'; roleId: string }
  | { kind: 'short'; stepId: string }
)

const name = (o: Done, id: string): string => o.labels[id] || id

/** What makes the map fall behind, the first to fix in front. Empty when everything keeps up. */
export function findProblems(outcome: Done): Problem[] {
  const { summary, limits } = outcome
  const half = summary.replications / 2
  const full = Object.keys(limits)
    .filter((id) => isHoldingBack(summary, id, limits[id]))
    .sort((a, b) => summary.steps[b].heldAtEnd.p50 - summary.steps[a].heldAtEnd.p50)
    .map((id): Problem => {
      const s = summary.steps[id]
      const role = outcome.roles.find((r) => r.id === outcome.roleOfStep[id])
      const busy = (role ? summary.teams![role.id] : s).utilisation.p50
      return {
        kind: 'limit', stepId: id, ...(role && { roleId: role.id }),
        title: `${name(outcome, id)} is full, and work piles up in front of it.`,
        facts: `Its limit on new work let in ${formatCount(s.newTaken.p50)} of ${formatCount(s.newOffered.p50)} items, and ${formatCount(s.heldAtEnd.p50)} were still held at the end. ` +
          `${role ? roleName(role) : 'Its people'} ${role ? 'is' : 'are'} ${formatPercent(busy)} busy, so ${busy < IDLE_BELOW ? 'the limit is the cause, not a shortage of people.' : 'the limit holds the work before their time runs out.'}`,
      }
    })
  const roles = roleRows(outcome).filter((r) => r.overload.level === 'yes')
    .sort((a, b) => shortage(outcome, b.id) - shortage(outcome, a.id))
    .map((r): Problem => ({
      kind: 'short', roleId: r.id,
      title: `${r.label} does not have enough time for the work.`,
      facts: `${r.overload.text.replace(/^Yes: /, '').replace(/^./, (c) => c.toUpperCase())}. ${r.label} is ${r.utilisation.mid} busy.`,
    }))
  const steps = Object.keys(summary.steps)
    .filter((id) => !outcome.outside.includes(id) && outcome.roleOfStep[id] === undefined && summary.steps[id].overload.runsFallingBehind >= half)
    .map((id): Problem => ({
      kind: 'short', stepId: id,
      title: `${name(outcome, id)} does not have enough people for the work.`,
      facts: `${overloadCell(summary, id).text.replace(/^Yes: /, '').replace(/^./, (c) => c.toUpperCase())}.`,
    }))
  return [...full, ...roles, ...steps]
}

const shortage = (o: Done, roleId: string): number => {
  const { neededPerDay, workablePerDay } = o.summary.teams![roleId].overload
  return neededPerDay.p50 / workablePerDay.p50
}

/** Roles with far more people than the work needs, the least busy first. */
export const idleRoles = (outcome: Done): string[] =>
  outcome.roles.map((r) => r.id)
    .filter((id) => outcome.summary.teams![id].utilisation.p50 < IDLE_BELOW)
    .sort((a, b) => outcome.summary.teams![a].utilisation.p50 - outcome.summary.teams![b].utilisation.p50)
