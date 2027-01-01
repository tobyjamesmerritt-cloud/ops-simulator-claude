/**
 * How weeks and months fit together (SIM-63). Months are ordinary calendar months, or they are
 * made of whole weeks: each 13-week quarter is split 5-4-4, 4-5-4 or 4-4-5.
 *
 * Weeks run Monday to Sunday. The year starts on the Monday nearest to the 1st of its first
 * month, so some years (about 1 in 6) have a 53rd week, which joins the last month. With
 * January this gives the ISO week numbers.
 *
 * A day here is a whole number: days since 1970-01-01.
 */
import type { WorkCalendar } from '../types'

export const DEFAULT_CALENDAR: WorkCalendar = { months: 'calendar', yearStart: 1 }

export const MONTH_CHOICES: readonly { id: WorkCalendar['months']; label: string }[] = [
  { id: 'calendar', label: 'Calendar months' },
  { id: '5-4-4', label: '5-4-4 weeks' },
  { id: '4-5-4', label: '4-5-4 weeks' },
  { id: '4-4-5', label: '4-4-5 weeks' },
]

export const MONTHS: readonly string[] = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export const WEEKS_PER_YEAR = 52
const WEEKS_PER_QUARTER = 13
const MS_PER_DAY = 86_400_000

export type PeriodKind = 'week' | 'month'

/** One week or month of a certain year. */
export interface Period {
  /** Week 1 is 0. January is 0, whichever month the year starts in. */
  index: number
  start: number
  days: number
  /** How many days it has in a year without a 53rd week. */
  usualDays: number
}

export const dayOfDate = (isoDate: string): number => Date.parse(`${isoDate}T00:00:00Z`) / MS_PER_DAY
export const dateOfDay = (day: number): string => new Date(day * MS_PER_DAY).toISOString().slice(0, 10)

/** 1970-01-01 was a Thursday. Monday is 0. */
export const weekdayOf = (day: number): number => (((day + 3) % 7) + 7) % 7

/** First day of the year that starts in calendar year `year`. */
function yearStartDay(calendar: WorkCalendar, year: number): number {
  const first = Date.UTC(year, calendar.yearStart - 1, 1) / MS_PER_DAY
  const weekday = weekdayOf(first)
  return weekday <= 3 ? first - weekday : first + 7 - weekday
}

/** The year of whole weeks that a day is in. */
export function workYear(calendar: WorkCalendar, day: number): { start: number; weeks: number } {
  let year = new Date(day * MS_PER_DAY).getUTCFullYear() + 1
  while (yearStartDay(calendar, year) > day) year--
  const start = yearStartDay(calendar, year)
  return { start, weeks: (yearStartDay(calendar, year + 1) - start) / 7 }
}

/** The week or month that a day is in. */
export function periodOf(calendar: WorkCalendar, kind: PeriodKind, day: number): Period {
  if (kind === 'month' && calendar.months === 'calendar') {
    const date = new Date(day * MS_PER_DAY)
    const [y, m] = [date.getUTCFullYear(), date.getUTCMonth()]
    const start = Date.UTC(y, m, 1) / MS_PER_DAY
    const days = Date.UTC(y, m + 1, 1) / MS_PER_DAY - start
    return { index: m, start, days, usualDays: days }
  }
  const { start, weeks } = workYear(calendar, day)
  const week = Math.floor((day - start) / 7)
  if (kind === 'week') return { index: week, start: start + week * 7, days: 7, usualDays: 7 }
  const lengths = calendar.months.split('-').map(Number)
  const quarter = Math.min(3, Math.floor(week / WEEKS_PER_QUARTER))
  let first = quarter * WEEKS_PER_QUARTER
  let position = 0
  while (position < 2 && week >= first + lengths[position]) first += lengths[position++]
  const month = quarter * 3 + position
  const length = lengths[position] + (month === 11 ? weeks - WEEKS_PER_YEAR : 0)
  return {
    index: (calendar.yearStart - 1 + month) % 12,
    start: start + first * 7,
    days: length * 7,
    usualDays: lengths[position] * 7,
  }
}

/** The 52 weeks or 12 months of the year that a day is in, in order. Leaves out a 53rd week. */
export function yearPeriods(calendar: WorkCalendar, kind: PeriodKind, day: number): Period[] {
  const wholeWeeks = kind === 'week' || calendar.months !== 'calendar'
  let next = wholeWeeks ? workYear(calendar, day).start : Date.UTC(new Date(day * MS_PER_DAY).getUTCFullYear(), 0, 1) / MS_PER_DAY
  return Array.from({ length: kind === 'week' ? WEEKS_PER_YEAR : 12 }, () => {
    const period = periodOf(calendar, kind, next)
    next = period.start + period.days
    return period
  })
}

/** Days that 12 months take on average: 52 weeks when months are whole weeks. */
export const daysPerYear = (calendar: WorkCalendar): number => (calendar.months === 'calendar' ? 365 : WEEKS_PER_YEAR * 7)
