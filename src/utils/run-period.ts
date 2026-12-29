/**
 * The period a run covers: its start date and length (REQ-037), and how many times it is
 * repeated, from which seed (SIM-58). Dates are plain calendar
 * dates with no time zone, as in the engine, so a run gives the same answer everywhere.
 */
import type { Workflow } from '../types'
import { weekOffsetOfDate } from '../simulation/des/calendar'
import { MINUTES_PER_DAY, runLengthMinutes } from './compile-workflow'
import { DEFAULT_REPLICATIONS } from '../simulation/des/run-summary'

/** Longest run the Run box accepts. It is there to catch typing mistakes. */
export const MAX_RUN_DAYS = 366
/** Lengths offered as one-click choices. */
export const RUN_LENGTH_CHOICES = [
  { label: '1 day', days: 1 },
  { label: '1 week', days: 7 },
  { label: '2 weeks', days: 14 },
  { label: '30 days', days: 30 },
] as const

const MS_PER_DAY = 86_400_000

export function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    weekOffsetOfDate(value)
    return true
  } catch {
    return false
  }
}

export function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10)
}

/** The first Monday on or after today, on the user's own calendar. The start date offered until one is chosen. */
export function defaultStartDate(today = new Date()): string {
  const iso = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())).toISOString().slice(0, 10)
  return addDays(iso, (8 - today.getDay()) % 7)
}

const withYear = new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const noYear = new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })

/** e.g. "Mon, Jan 4, 2027", or "Mon, Jan 4" without the year. */
export function formatDate(isoDate: string, year = true): string {
  return (year ? withYear : noYear).format(Date.parse(`${isoDate}T00:00:00Z`))
}

/** Days the run touches; a part day counts as one. */
export function runDays(settings: Workflow['settings']): number {
  return Math.ceil(runLengthMinutes(settings) / MINUTES_PER_DAY)
}

/** What is wrong with a period typed into the Run box, or null when it can run. */
export function periodIssue(startDate: string, days: number): string | null {
  if (!isRealDate(startDate)) return 'Choose a start date.'
  if (!(Number.isInteger(days) && days >= 1 && days <= MAX_RUN_DAYS)) return `Days must be a whole number from 1 to ${MAX_RUN_DAYS}.`
  return null
}

export function withPeriod(settings: Workflow['settings'], startDate: string, days: number): Workflow['settings'] {
  return { ...settings, startDate, granularity: 'day', runDuration: days }
}

/** e.g. "14 days: Mon, Jan 4, 2027 to Sun, Jan 17, 2027". A run with no start date gives its length only. */
export function describePeriod(startDate: string | undefined, minutes: number): string {
  const days = minutes / MINUTES_PER_DAY
  const length = days >= 1 ? `${+days.toFixed(1)} ${days === 1 ? 'day' : 'days'}` : `${+(minutes / 60).toFixed(1)} hours`
  if (startDate === undefined) return length
  const last = addDays(startDate, Math.ceil(days) - 1)
  return last === startDate ? `${length}: ${formatDate(startDate)}` : `${length}: ${formatDate(startDate)} to ${formatDate(last)}`
}

// ---------------------------------------------------------------------------
// Repeats and seed (SIM-58)
// ---------------------------------------------------------------------------

/**
 * Fewest repeats the Run box accepts. Results are always ranges over several runs
 * (hard constraint 3), never one run.
 */
export const MIN_REPEATS = 2
/** Most repeats the Run box accepts. It is there to keep a run from taking minutes. */
export const MAX_REPEATS = 500
/** Below this, the P10 and P90 rest on one or two runs each, so the ranges are rough. */
export const FEW_REPEATS = 10
/** Seed used until one is chosen. */
export const DEFAULT_SEED = 1
/** Largest seed the Run box accepts. Any whole number works; this keeps it short enough to read out. */
export const MAX_SEED = 999_999

/** Repeats a run uses: the saved choice, or the default. */
export function runRepeats(settings: Workflow['settings']): number {
  return settings.replications ?? DEFAULT_REPLICATIONS
}

/** Seed a run uses: the saved choice, or the default. */
export function runSeed(settings: Workflow['settings']): number {
  return settings.seed ?? DEFAULT_SEED
}

/** What is wrong with a number of repeats, or null when it can run. */
export function repeatsIssue(repeats: number): string | null {
  if (!(Number.isInteger(repeats) && repeats >= MIN_REPEATS && repeats <= MAX_REPEATS)) {
    return `Repeats must be a whole number from ${MIN_REPEATS} to ${MAX_REPEATS}.`
  }
  return null
}

/** What is wrong with a seed, or null when it can run. */
export function seedIssue(seed: number): string | null {
  if (!(Number.isInteger(seed) && seed >= 0 && seed <= MAX_SEED)) return `The seed must be a whole number from 0 to ${MAX_SEED}.`
  return null
}

/** A word of caution for a number of repeats that runs but gives rough ranges, or null. */
export function repeatsNote(repeats: number): string | null {
  return Number.isInteger(repeats) && repeats >= MIN_REPEATS && repeats < FEW_REPEATS
    ? `With fewer than ${FEW_REPEATS} repeats the ranges are rough. Use more before you rely on them.`
    : null
}

export function withRepeats(settings: Workflow['settings'], replications: number, seed: number): Workflow['settings'] {
  return { ...settings, replications, seed }
}
