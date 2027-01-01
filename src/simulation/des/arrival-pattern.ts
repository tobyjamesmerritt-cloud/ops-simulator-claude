/**
 * Arrival patterns: a source's arrival rate follows a shape over time.
 *
 * The rate at any moment is
 *
 *   perDay / 1440 × weekly[day of week] × monthly[month] × hourly[hour of day]
 *
 * where each shape is given as relative weights (e.g. Mon–Sun 120, 110, 100, 90, 85,
 * 15, 10) and is normalised so it averages 1. So shapes move work around in time but
 * never change the stated average:
 * - `weekly` keeps the weekly total (perDay × 7).
 * - `monthly` keeps the yearly total (perDay × 365), weighting months by their days.
 * - `hourly` keeps each day's total; an hour with weight 0 gets no arrivals.
 * Combined, totals are exact over whole weeks within a season. A calendar year is 52
 * weeks and a day or two, so a yearly total can differ by that extra day (under 0.1%).
 *
 * Instead of `weekly` and `monthly`, `daily` gives one weight for each day of the run. It is
 * for volumes that follow a calendar the engine does not know; `perDay` is then the average
 * over those days, and nothing arrives after the last one.
 *
 * Within each clock hour the rate is constant and arrivals are random (Poisson), so a
 * pattern with no shapes is the same process as random gaps with mean 1440 / perDay.
 * Each arrival uses exactly one random number (inversion of the cumulative rate).
 *
 * Generic by design (hard constraint 13): no industry names or default values here.
 * Pure TypeScript; no UI or browser imports.
 */
import { MINUTES_PER_DAY, weekOffsetOfDate } from './calendar'
import type { Rng } from './rng'
import type { ValidationIssue } from './network'

export interface ArrivalPattern {
  /** Average number of arrivals per day (over a week, or over a year when `monthly` is set). */
  perDay: number
  /** 7 relative weights, Monday to Sunday. */
  weekly?: readonly number[]
  /** 12 relative weights, January to December. Needs a run `startDate`. */
  monthly?: readonly number[]
  /** 24 relative weights, one per clock hour (00:00–01:00 first). */
  hourly?: readonly number[]
  /** Relative weights, one per day of the run, day 0 first. Not together with `weekly` or `monthly`. */
  daily?: readonly number[]
}

export interface ArrivalProcess {
  /** Arrival rate (per minute) at simulation time t. */
  rateAt(t: number): number
  /** Time of the next arrival after `now`; Infinity if no more arrivals can come. */
  next(now: number, rng: Rng): number
  /** Expected number of arrivals in [from, to). */
  expectedBetween(from: number, to: number): number
}

const MINUTES_PER_HOUR = 60
const MS_PER_DAY = 86_400_000
/** Days in each month of a 365-day year, for weighting the monthly shape. */
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

function checkShape(shape: unknown, length: number, name: string, path: string, issues: ValidationIssue[]): void {
  if (shape === undefined) return
  const p = `${path}.${name}`
  if (!Array.isArray(shape) || shape.length !== length) {
    issues.push({ path: p, message: `${name} needs exactly ${length} values` })
    return
  }
  let positive = false
  shape.forEach((w: unknown, i) => {
    if (!isNum(w) || w < 0) issues.push({ path: `${p}[${i}]`, message: 'weight must be a number, 0 or more' })
    else if (w > 0) positive = true
  })
  if (!positive && issues.every((x) => !x.path.startsWith(p))) {
    issues.push({ path: p, message: `${name} needs at least one weight above 0` })
  }
}

/** Checks a pattern. Returns no issues if it is safe to run. */
export function validateArrivalPattern(pattern: unknown, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (typeof pattern !== 'object' || pattern === null) {
    issues.push({ path, message: 'pattern must be an object with perDay' })
    return issues
  }
  const p = pattern as Record<string, unknown>
  if (!isNum(p.perDay) || p.perDay <= 0) issues.push({ path: `${path}.perDay`, message: 'perDay must be a number above 0' })
  checkShape(p.weekly, 7, 'weekly', path, issues)
  checkShape(p.monthly, 12, 'monthly', path, issues)
  checkShape(p.hourly, 24, 'hourly', path, issues)
  if (p.daily !== undefined) {
    checkShape(p.daily, Array.isArray(p.daily) ? Math.max(1, p.daily.length) : 1, 'daily', path, issues)
    if (p.weekly !== undefined || p.monthly !== undefined) issues.push({ path: `${path}.daily`, message: 'daily cannot be combined with weekly or monthly' })
  }
  return issues
}

/** Scales weights so their (optionally weighted) average is 1. */
function normalise(weights: readonly number[], by?: readonly number[]): number[] {
  const w = by ?? weights.map(() => 1)
  const totalWeight = w.reduce((a, b) => a + b, 0)
  const mean = weights.reduce((sum, x, i) => sum + x * w[i], 0) / totalWeight
  return weights.map((x) => x / mean)
}

/**
 * Turns a pattern into an arrival process. Time 0 is 00:00 on `startDate`
 * ("YYYY-MM-DD"); without a date the run starts on a Monday, as rosters do.
 */
export function compileArrivalPattern(pattern: ArrivalPattern, startDate?: string): ArrivalProcess {
  const issues = validateArrivalPattern(pattern, 'pattern')
  if (pattern.monthly !== undefined && startDate === undefined) {
    issues.push({ path: 'pattern.monthly', message: 'a monthly shape needs the run startDate' })
  }
  if (issues.length > 0) {
    throw new Error(`invalid arrival pattern: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`)
  }

  const basePerMinute = pattern.perDay / MINUTES_PER_DAY
  const weekly = pattern.weekly ? normalise(pattern.weekly) : undefined
  const monthly = pattern.monthly ? normalise(pattern.monthly, DAYS_IN_MONTH) : undefined
  const daily = pattern.daily ? normalise(pattern.daily) : undefined
  const hourly = pattern.hourly ? normalise(pattern.hourly) : undefined

  const firstWeekday = startDate === undefined ? 0 : weekOffsetOfDate(startDate) / MINUTES_PER_DAY
  const startMs = startDate === undefined ? 0 : Date.parse(`${startDate}T00:00:00Z`)

  // Day factors (weekly × monthly) per day index, computed once per day on demand.
  const dayFactors: number[] = []
  const dayFactor = (day: number): number => {
    let f = dayFactors[day]
    if (f === undefined) {
      f = 1
      if (daily) f = daily[day] ?? 0
      if (weekly) f *= weekly[(firstWeekday + day) % 7]
      if (monthly) f *= monthly[new Date(startMs + day * MS_PER_DAY).getUTCMonth()]
      dayFactors[day] = f
    }
    return f
  }

  const rateAt = (t: number): number => {
    const day = Math.floor(t / MINUTES_PER_DAY)
    const hour = Math.floor((t - day * MINUTES_PER_DAY) / MINUTES_PER_HOUR)
    return basePerMinute * dayFactor(day) * (hourly ? hourly[hour] : 1)
  }

  /** No work arrives from here on. */
  const end = daily ? daily.length * MINUTES_PER_DAY : Infinity

  // Every shape has a positive weight and every month holds every weekday, so some hour
  // in any year has a positive rate. The guard only protects against bad input slipping
  // past validation.
  const MAX_EMPTY_HOURS = 2 * 366 * 24

  return {
    rateAt,
    next(now, rng) {
      // Cumulative rate needed until the next arrival: an exponential draw with mean 1.
      let remaining = -Math.log(1 - rng.next())
      let t = now
      let emptyHours = 0
      for (;;) {
        if (t >= end) return Infinity
        const hourEnd = (Math.floor(t / MINUTES_PER_HOUR) + 1) * MINUTES_PER_HOUR
        const r = rateAt(t)
        if (r > 0) {
          emptyHours = 0
          const needed = remaining / r
          if (t + needed < hourEnd) return t + needed
          remaining = Math.max(0, remaining - r * (hourEnd - t))
        } else if (++emptyHours > MAX_EMPTY_HOURS) {
          return Infinity
        }
        t = hourEnd
      }
    },
    expectedBetween(from, to) {
      let total = 0
      let t = from
      while (t < to) {
        const hourEnd = Math.min((Math.floor(t / MINUTES_PER_HOUR) + 1) * MINUTES_PER_HOUR, to)
        total += rateAt(t) * (hourEnd - t)
        t = hourEnd
      }
      return total
    },
  }
}
