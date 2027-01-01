/**
 * Results by the people who do the work (SIM-147): each role, and each step with people of its
 * own. How their paid time was used, how much work they got, and what they finished and closed.
 * Every figure is worked out within a run first, then given as a range across runs.
 */
import { rangeOf, type Range, type ReplicationRun } from '../simulation/des/run-summary'
import type { Team, TeamShift } from '../project/project'
import { groupPeople, peopleIn, roleName } from '../utils/roles'
import { hoursADay } from '../utils/working-hours'

/** What a step of a role, or the whole role, got done. */
export interface WorkDone {
  /** Share of the people's available time spent on it, 0 to 1. */
  occupancy: Range
  /** Times someone finished their part of an item. An item that comes back counts again. */
  finished: Range
  /** For each person, each day they are due to work. */
  finishedPerPersonDay: Range
  /** Items that left the map and were last worked on here. */
  closed: Range
  closedPerPersonDay: Range
}

export interface CrewResult extends WorkDone {
  /** The role's id, or the step's when its people are its own. */
  id: string
  name: string
  isRole: boolean
  people: number
  /** Shares of paid time. Together they are 1. */
  working: Range
  free: Range
  away: Range
  /** Work that reached them, as a part of the time they had for it. Work that left after waiting
   * too long is not in it. With a split, this is the busier side. Above 1 is more than they can do. */
  load: Range
  /** Finished, as a part of what reached them. */
  finishedShare: Range
  steps: ({ id: string } & WorkDone)[]
}

export interface PeopleResult {
  crews: CrewResult[]
  /** Items that left the map, as a part of those that arrived. */
  closeRate: Range
  /** Items that left the map and were last worked on by others. */
  closedOutside: Range
}

/** What is known before the run about the people of a role or a step. */
export interface Crew {
  id: string
  name: string
  isRole: boolean
  people: number
  /** Length of an average working day of one person, in minutes. */
  dayMinutes: number
  steps: string[]
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0)
/** NaN when there is nothing to divide by, so that the run is left out. */
const part = (a: number, b: number): number => (b > 0 ? a / b : NaN)

/** An average over the days that people work, so a group of 6 counts 6 times. */
function averageDay(groups: readonly { shift: TeamShift; people: number }[]): number {
  const days = sum(groups.map((g) => g.people * g.shift.days.length))
  return part(sum(groups.map((g) => g.people * g.shift.days.length * hoursADay(g.shift) * 60)), days)
}

export const roleCrew = (role: Team, steps: string[]): Crew => ({
  id: role.id, name: roleName(role), isRole: true, people: peopleIn(role), steps,
  dayMinutes: averageDay(role.shifts.map((shift) => ({ shift, people: groupPeople(role, shift) }))),
})

export const stepCrew = (id: string, name: string, people: number, shift: TeamShift): Crew => ({
  id, name, isRole: false, people, steps: [id], dayMinutes: averageDay([{ shift, people: 1 }]),
})

/** Work that reached a crew against its time. Judged like "Overloaded", so the two agree. */
function loadOf(run: ReplicationRun, crew: Crew): number {
  if (sum(crew.steps.map((id) => run.result.steps[id].arrived)) === 0) return 0
  if (crew.isRole) {
    const team = run.teamOverload![crew.id]
    // The sides of a split can't help each other, so the busier one decides how many people it takes.
    return Math.max(...(team.sides ?? [team]).map((s) => (s.neededPerDay === 0 ? 0 : part(s.neededPerDay, s.workablePerDay))))
  }
  const step = run.overload[crew.id]
  return part(step.arrivedPerDay, step.canDoPerDay)
}

function crewResult(runs: readonly ReplicationRun[], crew: Crew): CrewResult {
  const over = (of: (run: ReplicationRun) => number): Range => rangeOf(runs.map(of))
  const time = (run: ReplicationRun) => (crew.isRole ? run.result.teams![crew.id] : run.result.steps[crew.id])
  const count = (ids: readonly string[], of: 'completed' | 'closed' | 'arrived') => (run: ReplicationRun): number =>
    sum(ids.map((id) => run.result.steps[id][of]))
  const done = (ids: readonly string[]): Omit<WorkDone, 'occupancy'> => {
    const each = (of: 'completed' | 'closed'): Range =>
      over((run) => part(count(ids, of)(run), part(time(run).rosteredMinutes, crew.dayMinutes)))
    return {
      finished: over(count(ids, 'completed')),
      finishedPerPersonDay: each('completed'),
      closed: over(count(ids, 'closed')),
      closedPerPersonDay: each('closed'),
    }
  }
  /** Someone who finishes an item after they were due off was working, not away. */
  const awayShare = (run: ReplicationRun): number => {
    const t = time(run)
    return part(t.absenceMinutes + t.offWorkMinutes - t.lateFinishMinutes, t.rosteredMinutes)
  }
  const workingShare = (run: ReplicationRun): number => (time(run).rosteredMinutes > 0 ? time(run).utilisationOfRostered : NaN)
  return {
    id: crew.id,
    name: crew.name,
    isRole: crew.isRole,
    people: crew.people,
    occupancy: over((run) => time(run).utilisation),
    working: over(workingShare),
    free: over((run) => Math.max(0, 1 - workingShare(run) - awayShare(run))),
    away: over(awayShare),
    load: over((run) => loadOf(run, crew)),
    finishedShare: over((run) => part(count(crew.steps, 'completed')(run), count(crew.steps, 'arrived')(run))),
    ...done(crew.steps),
    // The busy share of a step with a role is already a part of the time of the whole role.
    steps: crew.steps.map((id) => ({ id, occupancy: over((run) => run.result.steps[id].utilisation), ...done([id]) })),
  }
}

export function peopleResults(crews: readonly Crew[], outside: readonly string[], runs: readonly ReplicationRun[]): PeopleResult {
  return {
    crews: crews.map((c) => crewResult(runs, c)),
    closeRate: rangeOf(runs.map(({ result }) => part(sum(Object.values(result.exited)), result.arrived))),
    closedOutside: rangeOf(runs.map(({ result }) => sum(outside.map((id) => result.steps[id].closed)))),
  }
}
