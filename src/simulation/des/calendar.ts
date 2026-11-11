/**
 * Working calendars: shift templates compiled into a weekly staffing roster.
 *
 * The world clock runs 24/7 in minutes from the start of the run. A roster says how
 * many workers a step has at any moment; it repeats every week. Holidays and
 * named-person calendars are later slices.
 *
 * Pure TypeScript; no UI or browser imports.
 */
import type { ValidationIssue } from './network'

export const MINUTES_PER_DAY = 1440
export const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
export const MON_TO_FRI: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']

/**
 * A named shift, e.g. "Early" 08:00–16:00 Mon–Fri with 6 people.
 * If `end` is earlier than `start` the shift runs past midnight into the next day;
 * `days` lists the days the shift starts on. "24:00" means midnight at the end of the day.
 */
export interface ShiftTemplate {
  name: string
  /** "HH:MM", 00:00–23:59. */
  start: string
  /** "HH:MM", 00:00–24:00; must differ from `start`. */
  end: string
  days: readonly Weekday[]
  headcount: number
}

/** Monday 00:00 is offset 0 within a week. */
export interface RosterChange {
  offset: number
  capacity: number
}

export interface Roster {
  /** Capacity changes within one week, sorted; the first is always at offset 0. */
  readonly changes: readonly RosterChange[]
  /** True when capacity never changes. */
  readonly constant: boolean
  /** Rostered worker-minutes in one week. */
  readonly weeklyWorkerMinutes: number
  /** Workers on shift at simulation time t (minutes from the run start). */
  capacityAt(t: number): number
  /** Next simulation time strictly after t at which capacity changes; Infinity if never. */
  nextChangeAfter(t: number): number
}

const TIME_RE = /^([01]\d|2[0-4]):([0-5]\d)$/

/** Parses "HH:MM" into minutes after midnight, or undefined if malformed. */
export function parseClock(s: string): number | undefined {
  const m = TIME_RE.exec(s)
  if (!m) return undefined
  const mins = Number(m[1]) * 60 + Number(m[2])
  return mins > MINUTES_PER_DAY ? undefined : mins
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Minutes from Monday 00:00 to 00:00 on the given ISO date ("YYYY-MM-DD"), i.e. the
 * week offset at which a run starting that day begins. Dates are calendar dates with
 * no time zone or daylight-saving shifts.
 */
export function weekOffsetOfDate(isoDate: string): number {
  const m = DATE_RE.exec(isoDate)
  if (!m) throw new Error(`startDate must be "YYYY-MM-DD" (got "${isoDate}")`)
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const ms = Date.UTC(y, mo - 1, d)
  const check = new Date(ms)
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    throw new Error(`startDate is not a real date ("${isoDate}")`)
  }
  const mondayBased = (check.getUTCDay() + 6) % 7 // Sunday 0 -> 6
  return mondayBased * MINUTES_PER_DAY
}

export function validateShifts(shifts: readonly ShiftTemplate[], path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (shifts.length === 0) {
    issues.push({ path, message: 'at least one shift is required' })
    return issues
  }
  shifts.forEach((s, i) => {
    const p = `${path}[${i}]`
    const start = parseClock(s.start)
    const end = parseClock(s.end)
    if (!s.name) issues.push({ path: `${p}.name`, message: 'shift name must not be empty' })
    if (start === undefined || start >= MINUTES_PER_DAY) issues.push({ path: `${p}.start`, message: `start must be "HH:MM" between 00:00 and 23:59 (got "${s.start}")` })
    if (end === undefined) issues.push({ path: `${p}.end`, message: `end must be "HH:MM" between 00:00 and 24:00 (got "${s.end}")` })
    if (start !== undefined && end !== undefined && end === start) issues.push({ path: p, message: 'start and end must differ' })
    if (!Number.isInteger(s.headcount) || s.headcount < 0) issues.push({ path: `${p}.headcount`, message: 'headcount must be a whole number >= 0' })
    if (s.days.length === 0) issues.push({ path: `${p}.days`, message: 'at least one day is required' })
    const seen = new Set<string>()
    s.days.forEach((d, j) => {
      if (!WEEKDAYS.includes(d)) issues.push({ path: `${p}.days[${j}]`, message: `unknown day "${d}"` })
      else if (seen.has(d)) issues.push({ path: `${p}.days[${j}]`, message: `day "${d}" listed twice` })
      seen.add(d)
    })
  })
  if (issues.length === 0 && shifts.every((s) => s.headcount === 0)) {
    issues.push({ path, message: 'no one is ever on shift; work would never be done' })
  }
  return issues
}

/**
 * Compiles shifts into a weekly roster. `weekOffsetAtStart` is the week offset of
 * simulation time 0 (0 = the run starts Monday 00:00).
 */
export function compileRoster(shifts: readonly ShiftTemplate[], weekOffsetAtStart = 0): Roster {
  const issues = validateShifts(shifts, 'shifts')
  if (issues.length) throw new Error(`invalid shifts: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`)
  if (!(Number.isInteger(weekOffsetAtStart) && weekOffsetAtStart >= 0 && weekOffsetAtStart < MINUTES_PER_WEEK)) {
    throw new Error('weekOffsetAtStart must be a whole number of minutes within one week')
  }

  // Difference array over the minutes of one week, wrapping Sunday night into Monday.
  const delta = new Float64Array(MINUTES_PER_WEEK + 1)
  const add = (from: number, to: number, n: number): void => {
    // [from, to) within [0, 2 * week); split at the week boundary.
    if (to <= MINUTES_PER_WEEK) {
      delta[from] += n
      delta[to] -= n
    } else {
      delta[from] += n
      delta[MINUTES_PER_WEEK] -= n
      delta[0] += n
      delta[to - MINUTES_PER_WEEK] -= n
    }
  }
  for (const s of shifts) {
    const start = parseClock(s.start) as number
    const end = parseClock(s.end) as number
    const length = end > start ? end - start : end + MINUTES_PER_DAY - start
    for (const d of s.days) {
      const from = WEEKDAYS.indexOf(d) * MINUTES_PER_DAY + start
      add(from, from + length, s.headcount)
    }
  }

  const changes: RosterChange[] = []
  let level = 0
  let weeklyWorkerMinutes = 0
  for (let m = 0; m < MINUTES_PER_WEEK; m++) {
    level += delta[m]
    weeklyWorkerMinutes += level
    if (changes.length === 0 || changes[changes.length - 1].capacity !== level) changes.push({ offset: m, capacity: level })
  }
  const constant = changes.length === 1

  /** Index of the change in effect at week offset w. */
  const indexAt = (w: number): number => {
    let lo = 0
    let hi = changes.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (changes[mid].offset <= w) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const weekOffset = (t: number): number => {
    const w = (t + weekOffsetAtStart) % MINUTES_PER_WEEK
    return w < 0 ? w + MINUTES_PER_WEEK : w
  }

  return {
    changes,
    constant,
    weeklyWorkerMinutes,
    capacityAt: (t) => changes[indexAt(weekOffset(t))].capacity,
    nextChangeAfter: (t) => {
      if (constant) return Infinity
      const w = weekOffset(t)
      const i = indexAt(w)
      // The entry at offset 0 is a real change only if capacity differs across the
      // Sunday-to-Monday boundary; otherwise skip it so callers never see a no-op change.
      let nextOffset: number
      if (i + 1 < changes.length) nextOffset = changes[i + 1].offset
      else nextOffset = changes[0].capacity !== changes[changes.length - 1].capacity ? MINUTES_PER_WEEK : MINUTES_PER_WEEK + changes[1].offset
      return t + (nextOffset - w)
    },
  }
}
