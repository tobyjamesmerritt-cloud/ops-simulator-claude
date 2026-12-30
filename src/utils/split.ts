/**
 * Splits the people of a role between two kinds of work, by weekday and hour (SIM-118, REQ-048).
 *
 * The number is a share of the people on duty: 75% of 8 people is 6 on the first kind. The rest
 * do the role's other steps. Every function returns new data and leaves its input untouched.
 */
import type { Team, TeamSplit } from '../project/project'
import type { Workflow } from '../types'
import { parseClock, WEEKDAYS } from '../simulation/des/calendar'
import { goesFirst, groupPeople, stepsOfRole, updateRole } from './roles'
import { hoursADay, workingHoursIssue } from './working-hours'

export const HOURS = 24

/** Names to start from. The user can change both. */
export const DEFAULT_SPLIT_NAMES = { name: 'Calls', restName: 'Claims' } as const

/**
 * The share to start from by weekday, Monday first. The PO's sketch of 2026-12-30: heavy on
 * Monday, half on Tuesday, light for the rest of the week. A guess, meant to be changed.
 */
export const DEFAULT_SPLIT_PERCENT: readonly number[] = [75, 50, 20, 20, 20, 0, 0]
/** One share for the whole week, when the user asks for that. A guess too. */
const DEFAULT_ONE_SHARE = 40

/** The share at each hour of the week: 7 days, Monday first, of 24 hours. */
export const hourlyPercent = (split: TeamSplit): number[][] =>
  typeof split.percent === 'number' ? WEEKDAYS.map(() => Array<number>(HOURS).fill(split.percent as number)) : split.percent

/** The steps of the first kind that the role still does. */
export const splitSteps = (workflow: Workflow, role: Team): string[] => {
  const own = new Set(stepsOfRole(workflow, role.id).map((n) => n.id))
  return (role.split?.steps ?? []).filter((id) => own.has(id))
}

/** What stops a split from running, or null. */
export function splitIssue(workflow: Workflow, role: Team): string | null {
  const { split } = role
  if (!split) return null
  const steps = splitSteps(workflow, role).length
  if (steps === 0) return `its split needs at least one step for ${split.name}.`
  if (steps === stepsOfRole(workflow, role.id).length) return `its split needs at least one step for ${split.restName}.`
  if (hourlyPercent(split).flat().some((v) => !(v >= 0 && v <= 100))) return `each share for ${split.name} must be a number from 0 to 100.`
  return null
}

// ---- Edits

/** Starts a split. The steps that go first are the first kind; otherwise it is the role's first step. */
export function addSplit(workflow: Workflow, role: Team): Workflow {
  const own = stepsOfRole(workflow, role.id).map((n) => n.id)
  const first = goesFirst(workflow, role)
  const steps = first.length > 0 && first.length < own.length ? first : own.slice(0, 1)
  return updateRole(workflow, role.id, { split: { ...DEFAULT_SPLIT_NAMES, steps, percent: DEFAULT_SPLIT_PERCENT.map((v) => Array<number>(HOURS).fill(v)) } })
}

export const updateSplit = (workflow: Workflow, role: Team, change: Partial<TeamSplit>): Workflow =>
  role.split ? updateRole(workflow, role.id, { split: { ...role.split, ...change } }) : workflow

export const setSplitStep = (workflow: Workflow, role: Team, stepId: string, chosen: boolean): Workflow =>
  updateSplit(workflow, role, { steps: [...splitSteps(workflow, role).filter((id) => id !== stepId), ...(chosen ? [stepId] : [])] })

/** Changes one hour of a day, or all of them. */
export const setShare = (split: TeamSplit, day: number, hour: number | null, percent: number): number[][] =>
  hourlyPercent(split).map((hours, d) => (d === day ? hours.map((v, h) => (hour === null || h === hour ? percent : v)) : hours))

/** One share for the whole week, or a share for each hour of it. */
export const setOneShare = (split: TeamSplit, one: boolean): TeamSplit['percent'] =>
  one ? DEFAULT_ONE_SHARE : hourlyPercent(split)

// ---- What the bars show

/** People on duty by weekday and hour, before shrinkage. Someone there for half the hour counts as half. */
export function peopleOnDuty(role: Team): number[][] {
  const out = WEEKDAYS.map(() => Array<number>(HOURS).fill(0))
  for (const group of role.shifts) {
    const people = groupPeople(role, group)
    if (workingHoursIssue(group) || !(people > 0)) continue
    const start = parseClock(group.start)!
    const end = start + hoursADay(group) * 60
    for (const day of group.days) {
      for (let hour = Math.floor(start / 60); hour * 60 < end; hour++) {
        const part = Math.min(end, (hour + 1) * 60) - Math.max(start, hour * 60)
        const d = (WEEKDAYS.indexOf(day) + Math.floor(hour / HOURS)) % WEEKDAYS.length
        out[d][hour % HOURS] += (people * part) / 60
      }
    }
  }
  return out
}

export interface SplitColumn {
  /** The weekday, or the hour, by position. */
  at: number
  /** People on duty: at that hour, or on average over the hours that someone is there. */
  people: number
  percent: number
  /** On a day: its hours don't all have the same share. */
  varies: boolean
  /** People on duty that the first kind needs. Null when that can't be said. */
  need: number | null
}

/** One column for each weekday, or with a `day` one for each hour that someone is on duty. */
export function splitColumns(role: Team, need: number[][] | null, day: number | null): SplitColumn[] {
  if (!role.split) return []
  const percent = hourlyPercent(role.split)
  const duty = peopleOnDuty(role)
  if (day !== null) {
    return duty[day].flatMap((people, h) => (people > 0 ? [{ at: h, people, percent: percent[day][h], varies: false, need: need && need[day][h] }] : []))
  }
  return duty.map((hours, d) => {
    const open = hours.flatMap((n, h) => (n > 0 ? [h] : []))
    const total = hours.reduce((a, b) => a + b, 0)
    const shares = open.map((h) => percent[d][h])
    return {
      at: d,
      people: open.length > 0 ? total / open.length : 0,
      percent: total > 0 ? open.reduce((n, h) => n + hours[h] * percent[d][h], 0) / total : 0,
      varies: shares.some((v) => v !== shares[0]),
      need: need && (open.length > 0 ? open.reduce((n, h) => n + need[d][h], 0) / open.length : 0),
    }
  })
}

/** Part of the first kind of work that arrives while nobody of the role is on duty, 0 to 1. */
export function shareOutsideHours(role: Team, need: number[][]): number {
  const duty = peopleOnDuty(role)
  const all = need.flat().reduce((a, b) => a + b, 0)
  const outside = need.reduce((sum, hours, d) => sum + hours.reduce((n, v, h) => n + (duty[d][h] > 0 ? 0 : v), 0), 0)
  return all > 0 ? outside / all : 0
}

/** Whether the share gives nobody although it is more than 0, because it rounds to a whole person. */
export const roundsToNobody = (c: SplitColumn): boolean => c.percent > 0 && c.people > 0 && Math.round((c.people * c.percent) / 100) === 0

