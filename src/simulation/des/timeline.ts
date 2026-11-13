/**
 * Rolls a daily timeline up to calendar weeks or months.
 *
 * Flows (arrivals, completions, minutes) add up within a group; stocks (open items,
 * queue length) take the value at the end of the group. Dates are plain calendar
 * dates with no time zone. Pure TypeScript; no UI or browser imports.
 */

export type Grouping = 'day' | 'week' | 'month'

export interface CalendarGroups {
  /** Start date of each group, "YYYY-MM-DD" (the first simulated day that falls in it). */
  starts: string[]
  /** Number of simulated days in each group. A short first or last group is a part week or month. */
  days: number[]
  /** Group number of each simulated day. */
  groupOfDay: number[]
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function parseDate(isoDate: string): number {
  const m = DATE_RE.exec(isoDate)
  if (!m) throw new Error(`startDate must be "YYYY-MM-DD" (got "${isoDate}")`)
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const ms = Date.UTC(y, mo - 1, d)
  const check = new Date(ms)
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    throw new Error(`startDate is not a real date ("${isoDate}")`)
  }
  return ms
}

const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const MS_PER_DAY = 86_400_000

/**
 * Assigns each of `dayCount` days, starting at `startDate`, to a group. Weeks run
 * Monday to Sunday; months are calendar months.
 */
export function calendarGroups(startDate: string, dayCount: number, by: Grouping): CalendarGroups {
  if (!(Number.isInteger(dayCount) && dayCount >= 0)) throw new Error('dayCount must be a whole number >= 0')
  const start = parseDate(startDate)
  const out: CalendarGroups = { starts: [], days: [], groupOfDay: [] }
  let key = ''
  for (let i = 0; i < dayCount; i++) {
    const ms = start + i * MS_PER_DAY
    const date = new Date(ms)
    let k: string
    if (by === 'day') k = iso(ms)
    else if (by === 'month') k = iso(ms).slice(0, 7)
    else k = iso(ms - ((date.getUTCDay() + 6) % 7) * MS_PER_DAY) // the Monday of this week
    if (k !== key) {
      key = k
      out.starts.push(iso(ms))
      out.days.push(0)
    }
    out.days[out.days.length - 1]++
    out.groupOfDay.push(out.starts.length - 1)
  }
  return out
}

function checkLength(values: readonly number[], groups: CalendarGroups): void {
  if (values.length !== groups.groupOfDay.length) {
    throw new Error(`expected ${groups.groupOfDay.length} daily values (got ${values.length})`)
  }
}

/** Totals a daily flow (e.g. arrivals) within each group. */
export function sumByGroup(daily: readonly number[], groups: CalendarGroups): number[] {
  checkLength(daily, groups)
  const out = groups.starts.map(() => 0)
  daily.forEach((v, i) => { out[groups.groupOfDay[i]] += v })
  return out
}

/** Takes the end-of-group value of a daily stock (e.g. open items). */
export function lastByGroup(daily: readonly number[], groups: CalendarGroups): number[] {
  checkLength(daily, groups)
  const out = groups.starts.map(() => 0)
  daily.forEach((v, i) => { out[groups.groupOfDay[i]] = v })
  return out
}
