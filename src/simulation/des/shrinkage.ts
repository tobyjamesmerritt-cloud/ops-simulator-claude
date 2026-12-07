/**
 * Shrinkage: paid time that is not available for work.
 *
 * Generic staffing mode (Product Brief): shrinkage is a set of named components, each a
 * percentage of paid (rostered) time, applied in one of two ways:
 * - `absence`: whole-day absence (e.g. vacation, sickness). For every shift a worker is
 *   rostered on, they are absent for the whole shift with this probability.
 * - `off-work`: in-day time off the queue (e.g. breaks, meetings, coaching, training).
 *   The day is cut into blocks of `OFF_WORK_BLOCK_MINUTES`; in each block each present
 *   worker is off work with a probability chosen so that the component's share of paid
 *   time is met on average.
 *
 * Components add up as shares of paid time: 12% absence + 9% off-work = 21% shrinkage,
 * i.e. 79% of rostered time is available for work.
 *
 * Shrinkage is never zero by default (hard constraint 7). Steps without their own
 * setting use the model's `defaultShrinkage`, and when that is omitted too,
 * `DEFAULT_SHRINKAGE`. Use `NO_SHRINKAGE` to switch it off on purpose (e.g. to check the
 * engine against queueing theory); `shrinkageWarnings` flags that.
 *
 * Pure TypeScript; no UI or browser imports.
 */
import type { Rng } from './rng'
import { MINUTES_PER_DAY, MINUTES_PER_WEEK, WEEKDAYS, parseClock, type ShiftTemplate } from './calendar'

export type ShrinkageType = 'absence' | 'off-work'
export const SHRINKAGE_TYPES: readonly ShrinkageType[] = ['absence', 'off-work']

export interface ShrinkageComponent {
  name: string
  /** Percentage of paid time, 0–100. */
  percent: number
  type: ShrinkageType
}

export interface Shrinkage {
  components: readonly ShrinkageComponent[]
}

/**
 * Generic office default, about 21% (Reference Scenario: "office default built
 * bottom-up"). Synthetic, illustrative values; the PO may refine the split.
 */
export const DEFAULT_SHRINKAGE: Shrinkage = {
  components: [
    { name: 'Vacation and holidays', percent: 8, type: 'absence' },
    { name: 'Sickness and other absence', percent: 4, type: 'absence' },
    { name: 'Breaks', percent: 5, type: 'off-work' },
    { name: 'Meetings and coaching', percent: 2, type: 'off-work' },
    { name: 'Training', percent: 2, type: 'off-work' },
  ],
}

/** Explicitly no shrinkage. Triggers a warning; meant for theory checks. */
export const NO_SHRINKAGE: Shrinkage = { components: [] }

/** Total shrinkage below this percentage triggers a warning. */
export const LOW_SHRINKAGE_WARNING_PERCENT = 10

/** Length of the in-day blocks in which off-work time is drawn (minutes). */
export const OFF_WORK_BLOCK_MINUTES = 30

export interface ShrinkageIssue {
  path: string
  message: string
}

export function validateShrinkage(s: Shrinkage, path: string): ShrinkageIssue[] {
  const issues: ShrinkageIssue[] = []
  if (!s || !Array.isArray(s.components)) {
    issues.push({ path, message: 'shrinkage must have a components list' })
    return issues
  }
  let total = 0
  s.components.forEach((c, i) => {
    const p = `${path}.components[${i}]`
    if (!c.name) issues.push({ path: `${p}.name`, message: 'name must not be empty' })
    if (!SHRINKAGE_TYPES.includes(c.type)) issues.push({ path: `${p}.type`, message: `type must be "absence" or "off-work" (got "${c.type}")` })
    if (!(Number.isFinite(c.percent) && c.percent >= 0 && c.percent <= 100)) {
      issues.push({ path: `${p}.percent`, message: `percent must be between 0 and 100 (got ${c.percent})` })
    } else total += c.percent
  })
  if (total >= 100) issues.push({ path, message: `total shrinkage must be below 100% (got ${total}%)` })
  return issues
}

export interface ShrinkageTotals {
  /** Percent of paid time lost to whole-day absence. */
  absencePercent: number
  /** Percent of paid time lost to in-day off-work time. */
  offWorkPercent: number
  totalPercent: number
  /** Probability a rostered worker is absent for a whole shift. */
  absenceProbability: number
  /** Probability a present worker is off work in a block. */
  offWorkProbability: number
}

export function shrinkageTotals(s: Shrinkage): ShrinkageTotals {
  let absencePercent = 0
  let offWorkPercent = 0
  for (const c of s.components) {
    if (c.type === 'absence') absencePercent += c.percent
    else offWorkPercent += c.percent
  }
  const absenceProbability = absencePercent / 100
  // Off-work is a share of paid time, so scale it to the time workers are present.
  const offWorkProbability = absenceProbability < 1 ? offWorkPercent / 100 / (1 - absenceProbability) : 0
  return {
    absencePercent,
    offWorkPercent,
    totalPercent: absencePercent + offWorkPercent,
    absenceProbability,
    offWorkProbability,
  }
}

/**
 * Number of successes in n trials with probability p. Exact inversion with one uniform
 * draw; a rounded normal approximation for very large n * p (never reached by
 * realistic team sizes).
 */
export function binomial(n: number, p: number, rng: Rng): number {
  if (n <= 0 || p <= 0) return 0
  if (p >= 1) return n
  if (p > 0.5) return n - binomial(n, 1 - p, rng)
  const q = 1 - p
  let f = Math.pow(q, n)
  if (n * p > 500 || f === 0) {
    const z = Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next())
    return Math.min(n, Math.max(0, Math.round(n * p + z * Math.sqrt(n * p * q))))
  }
  const r = p / q
  let u = rng.next()
  let k = 0
  while (u >= f && k < n) {
    u -= f
    k++
    f *= (r * (n - k + 1)) / k
  }
  return k
}

/** One weekly occurrence of a shift: starts at `offset` (minutes from Monday 00:00). */
interface ShiftSlot {
  offset: number
  length: number
  headcount: number
}

/**
 * Tracks how many rostered workers are present (not absent) at any moment, for one
 * step. Absence is drawn once per shift occurrence, the first time it is needed.
 * Fixed 24/7 staffing is treated as one 24-hour shift a day.
 */
export class PresenceTracker {
  private readonly slots: ShiftSlot[]
  /** Sorted weekly offsets at which presence or off-work may change. */
  private readonly boundaries: number[]
  /** Sorted weekly offsets at which a shift occurrence starts or ends. */
  private readonly slotBoundaries: number[]
  private readonly absent = new Map<number, number>()
  private lowestWeekKept = -1
  /** Presence is constant on [cachedFrom, cachedUntil). */
  private cachedFrom = Infinity
  private cachedUntil = -Infinity
  private cachedPresent = 0

  constructor(
    staffing: { shifts?: readonly ShiftTemplate[]; servers?: number },
    private readonly weekOffsetAtStart: number,
    private readonly absenceProbability: number,
    withOffWorkBlocks: boolean,
  ) {
    this.slots = []
    if (staffing.shifts) {
      for (const s of staffing.shifts) {
        const start = parseClock(s.start) as number
        const end = parseClock(s.end) as number
        const length = end > start ? end - start : end + MINUTES_PER_DAY - start
        for (const d of s.days) {
          this.slots.push({ offset: WEEKDAYS.indexOf(d) * MINUTES_PER_DAY + start, length, headcount: s.headcount })
        }
      }
    } else {
      for (let d = 0; d < 7; d++) this.slots.push({ offset: d * MINUTES_PER_DAY, length: MINUTES_PER_DAY, headcount: staffing.servers as number })
    }
    const b = new Set<number>()
    for (const s of this.slots) {
      b.add(s.offset % MINUTES_PER_WEEK)
      b.add((s.offset + s.length) % MINUTES_PER_WEEK)
    }
    this.slotBoundaries = [...b].sort((x, y) => x - y)
    if (withOffWorkBlocks) for (let m = 0; m < MINUTES_PER_WEEK; m += OFF_WORK_BLOCK_MINUTES) b.add(m)
    this.boundaries = [...b].sort((x, y) => x - y)
  }

  /** Workers rostered and not absent at simulation time t. Draws absences lazily. */
  presentAt(t: number, rng: Rng): number {
    if (t >= this.cachedFrom && t < this.cachedUntil) return this.cachedPresent
    const present = this.computePresent(t, rng)
    this.cachedFrom = t
    this.cachedUntil = this.next(this.slotBoundaries, t)
    this.cachedPresent = present
    return present
  }

  private computePresent(t: number, rng: Rng): number {
    const abs = t + this.weekOffsetAtStart
    let present = 0
    this.slots.forEach((slot, j) => {
      const week = Math.floor((abs - slot.offset) / MINUTES_PER_WEEK)
      const start = week * MINUTES_PER_WEEK + slot.offset
      if (abs - start >= slot.length) return
      const key = (week + 1) * this.slots.length + j
      let a = this.absent.get(key)
      if (a === undefined) {
        a = binomial(slot.headcount, this.absenceProbability, rng)
        this.absent.set(key, a)
      }
      present += slot.headcount - a
    })
    // Forget shift occurrences that can no longer be active.
    const currentWeek = Math.floor(abs / MINUTES_PER_WEEK)
    if (currentWeek - 1 > this.lowestWeekKept) {
      const minKey = currentWeek * this.slots.length // keys of week >= currentWeek - 1
      for (const k of this.absent.keys()) if (k < minKey) this.absent.delete(k)
      this.lowestWeekKept = currentWeek - 1
    }
    return present
  }

  /** Next simulation time strictly after t at which presence or off-work may change. */
  nextChangeAfter(t: number): number {
    return this.next(this.boundaries, t)
  }

  private next(boundaries: readonly number[], t: number): number {
    const abs = t + this.weekOffsetAtStart
    const w = ((abs % MINUTES_PER_WEEK) + MINUTES_PER_WEEK) % MINUTES_PER_WEEK
    // Binary search for the first boundary after w.
    let lo = 0
    let hi = boundaries.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (boundaries[mid] > w) hi = mid
      else lo = mid + 1
    }
    if (lo < boundaries.length) return t + (boundaries[lo] - w)
    return t + (MINUTES_PER_WEEK - w + boundaries[0])
  }
}
