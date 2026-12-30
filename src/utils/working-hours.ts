/**
 * Working hours (SIM-112): one setting for every step, and a step can have its own.
 *
 * Saved in the same shape as a team's shift. A step with a role (SIM-53) works the hours of the role.
 * A project saved before this setting has none and uses the default.
 */
import type { TeamShift } from '../project/project'
import type { Workflow } from '../types'
import { MON_TO_FRI, parseClock, validateShifts, WEEKDAYS, type Weekday } from '../simulation/des/calendar'

export type WorkingHours = TeamShift

/** PO decision, 2026-12-29: 8 hours, Monday to Friday. The 09:00 start is a guess. */
export const DEFAULT_WORKING_HOURS: WorkingHours = { days: [...MON_TO_FRI], start: '09:00', end: '17:00' }

export const AROUND_THE_CLOCK: WorkingHours = { days: [...WEEKDAYS], start: '00:00', end: '24:00' }

const MINUTES_PER_DAY = 1440
const clock = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

export function workingHoursOf(settings: Workflow['settings']): WorkingHours {
  return settings.workingHours ?? DEFAULT_WORKING_HOURS
}

/** Length of the working day in hours. NaN when a time is not valid. */
export function hoursADay(w: WorkingHours): number {
  const start = parseClock(w.start) ?? NaN
  const end = parseClock(w.end) ?? NaN
  return (end > start ? end - start : end + MINUTES_PER_DAY - start) / 60
}

/** The same days with a new start or length. A 24-hour day always runs midnight to midnight. */
export function withDay(w: WorkingHours, start: string, hours: number): WorkingHours {
  const length = Math.round(hours * 60)
  if (length >= MINUTES_PER_DAY) return { ...w, start: '00:00', end: '24:00' }
  const end = (parseClock(start) ?? 0) + length
  return { ...w, start, end: clock(end > MINUTES_PER_DAY ? end - MINUTES_PER_DAY : end) }
}

export function toggleDay(w: WorkingHours, day: Weekday): WorkingHours {
  return { ...w, days: WEEKDAYS.filter((d) => (d === day) !== w.days.includes(d)) }
}

/** What stops these hours from running, or null. */
export function workingHoursIssue(w: WorkingHours): string | null {
  if (w.days.length === 0) return 'Choose at least one working day.'
  return validateShifts([{ name: 'hours', headcount: 1, ...w }], 'hours').length ? 'Working hours need a start time and a length.' : null
}

export function isAroundTheClock(w: WorkingHours): boolean {
  return w.days.length === WEEKDAYS.length && hoursADay(w) === 24
}

/** True when people are at work at some point on this day, also when the shift began the evening before. */
export function worksOn(w: WorkingHours, day: Weekday): boolean {
  if (w.days.includes(day)) return true
  const start = parseClock(w.start) ?? 0
  const pastMidnight = start + hoursADay(w) * 60 > MINUTES_PER_DAY
  const dayBefore = WEEKDAYS[(WEEKDAYS.indexOf(day) + WEEKDAYS.length - 1) % WEEKDAYS.length]
  return pastMidnight && w.days.includes(dayBefore)
}

export const dayName = (d: Weekday): string => d[0].toUpperCase() + d.slice(1)

function describeDays(days: readonly Weekday[]): string {
  if (days.length === WEEKDAYS.length) return 'every day'
  const at = WEEKDAYS.map((d) => days.includes(d))
  const first = at.indexOf(true)
  const last = at.lastIndexOf(true)
  const unbroken = last - first + 1 === days.length
  return unbroken && days.length > 2
    ? `${dayName(WEEKDAYS[first])} to ${dayName(WEEKDAYS[last])}`
    : WEEKDAYS.filter((d) => days.includes(d)).map(dayName).join(', ')
}

/** e.g. "8 hours a day, Mon to Fri, from 09:00". */
export function describeWorkingHours(w: WorkingHours): string {
  if (isAroundTheClock(w)) return '24 hours a day, 7 days a week'
  const hours = hoursADay(w)
  const length = `${+hours.toFixed(2)} ${hours === 1 ? 'hour' : 'hours'} a day, ${describeDays(w.days)}`
  return hours === 24 ? length : `${length}, from ${w.start}`
}
