/**
 * Curve library: every time or rate the engine takes can be a named curve.
 *
 * A curve is plain data (JSON-safe, so it can live in the workflow file). It is
 * checked on load with `validateCurve` and turned into a sampler with `curveFromSpec`.
 * Sampling uses the seeded RNG only, so the same seed gives the same draws.
 *
 * Generic by design (hard constraint 13): no industry names or default values here.
 * Ready-made shapes are listed in `CURVE_LIBRARY`; a user's own curve is a
 * `histogram` (share of draws falling in each range).
 */
import { constant, exponential, lognormal, triangular, type Sampler } from './distributions'
import type { Rng } from './rng'
import type { ValidationIssue } from './network'

export interface HistogramBin {
  from: number
  to: number
  /** Percent of draws that fall in this range. All bins together must total exactly 100. */
  share: number
}

/**
 * A long-tail curve as a person describes it: half of draws are `typical` or less, and 1 in
 * 10 are `slow` or more. Kept as typed; one unit of either number is `unitMinutes` minutes.
 */
export interface TypicalSlow {
  typical: number
  slow: number
  unitMinutes: number
}

export type CurveSpec =
  | { type: 'constant'; value: number }
  | { type: 'uniform'; min: number; max: number }
  | { type: 'exponential'; mean: number }
  | { type: 'triangular'; min: number; mode: number; max: number }
  /** Draws use `mean` and `cv`. `typicalSlow` is there when they were worked out from that pair. */
  | { type: 'lognormal'; mean: number; cv: number; typicalSlow?: TypicalSlow }
  | { type: 'histogram'; bins: HistogramBin[] }

export type CurveType = CurveSpec['type']

export interface CurveInfo {
  type: CurveType
  label: string
  /** One line a user can read to decide whether this shape fits. */
  description: string
  params: string[]
}

/** The ready-made curves, for pickers and docs. */
export const CURVE_LIBRARY: readonly CurveInfo[] = [
  { type: 'constant', label: 'Fixed', description: 'Always the same value.', params: ['value'] },
  { type: 'uniform', label: 'Even spread', description: 'Any value between min and max is equally likely.', params: ['min', 'max'] },
  { type: 'exponential', label: 'Random gaps', description: 'Many short, a few long. Typical for gaps between random arrivals.', params: ['mean'] },
  { type: 'triangular', label: 'Min / most likely / max', description: 'You know the smallest, the usual and the largest value.', params: ['min', 'mode', 'max'] },
  { type: 'lognormal', label: 'Skewed (long tail)', description: 'Most near the typical value, a long tail of hard ones. cv is spread relative to the mean.', params: ['mean', 'cv'] },
  { type: 'histogram', label: 'Draw your own', description: 'Say what share of values fall in each range, e.g. most within 2-3 days and a long tail after.', params: ['bins'] },
]

export const CURVE_TYPES: readonly CurveType[] = CURVE_LIBRARY.map((c) => c.type)

const SHARE_TOLERANCE = 1e-9

/** The standard normal value that 90% of draws fall below. */
const Z90 = 1.2815515655446004

/** The long-tail curve with the given 50% and 90% points. Its settings are NaN when no curve fits. */
export function lognormalFromTypicalSlow(entry: TypicalSlow): Extract<CurveSpec, { type: 'lognormal' }> {
  const { typical, slow, unitMinutes } = entry
  const fits = typical > 0 && slow > typical && unitMinutes > 0
  const sigma = fits ? Math.log(slow / typical) / Z90 : NaN
  return {
    type: 'lognormal',
    mean: typical * unitMinutes * Math.exp((sigma * sigma) / 2),
    cv: Math.sqrt(Math.expm1(sigma * sigma)),
    typicalSlow: entry,
  }
}

/** The 50% and 90% points of a long-tail curve, in minutes. */
export function lognormalPoints(mean: number, cv: number): { typical: number; slow: number } {
  const sigma2 = Math.log1p(cv * cv)
  const typical = mean * Math.exp(-sigma2 / 2)
  return { typical, slow: typical * Math.exp(Z90 * Math.sqrt(sigma2)) }
}

/** What is wrong with a long-tail curve that was entered as typical and slow, or null. */
function typicalSlowProblem(c: Record<string, unknown>): string | null {
  const entry = c.typicalSlow as Partial<TypicalSlow> | null
  if (typeof entry !== 'object' || entry === null) return 'typical and slow must be given together'
  const { typical, slow, unitMinutes } = entry
  if (!isNum(typical) || typical <= 0) return 'the typical time must be a number above 0'
  if (!isNum(slow)) return 'the slow time must be a number'
  if (slow <= typical) return `the slow time (${slow}) must be longer than the typical time (${typical})`
  if (!isNum(unitMinutes) || unitMinutes <= 0) return 'the time unit must be a number of minutes above 0'
  const { mean, cv } = lognormalFromTypicalSlow({ typical, slow, unitMinutes })
  if (!isNum(mean) || !isNum(cv)) return 'the slow time is too far above the typical time'
  const same = (a: unknown, b: number): boolean => isNum(a) && Math.abs(a - b) <= 1e-6 * b
  if (!same(c.mean, mean) || !same(c.cv, cv)) return 'the average and spread do not match the typical and slow times; enter the times again'
  return null
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

/** Checks a curve definition. Returns no issues if it is safe to sample. */
export function validateCurve(spec: unknown, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const bad = (field: string, message: string): void => {
    issues.push({ path: field ? `${path}.${field}` : path, message })
  }
  if (typeof spec !== 'object' || spec === null) {
    bad('', 'curve must be an object with a type')
    return issues
  }
  const c = spec as Record<string, unknown>
  const type = c.type
  if (typeof type !== 'string' || !CURVE_TYPES.includes(type as CurveType)) {
    bad('type', `unknown curve type "${String(type)}" (use ${CURVE_TYPES.join(', ')})`)
    return issues
  }
  const num = (field: string, ok: (n: number) => boolean, rule: string): number | undefined => {
    const v = c[field]
    if (!isNum(v) || !ok(v)) {
      bad(field, `${field} must be ${rule}`)
      return undefined
    }
    return v
  }
  switch (type as CurveType) {
    case 'constant':
      num('value', (n) => n >= 0, 'a number, 0 or more')
      break
    case 'uniform': {
      const min = num('min', (n) => n >= 0, 'a number, 0 or more')
      const max = num('max', (n) => n >= 0, 'a number, 0 or more')
      if (min !== undefined && max !== undefined && !(min < max)) bad('max', 'max must be greater than min')
      break
    }
    case 'exponential':
      num('mean', (n) => n > 0, 'a number above 0')
      break
    case 'triangular': {
      const min = num('min', (n) => n >= 0, 'a number, 0 or more')
      const mode = num('mode', (n) => n >= 0, 'a number, 0 or more')
      const max = num('max', (n) => n >= 0, 'a number, 0 or more')
      if (min !== undefined && mode !== undefined && max !== undefined && !(min <= mode && mode <= max && min < max)) {
        bad('', 'need min <= mode <= max and min < max')
      }
      break
    }
    case 'lognormal':
      if (c.typicalSlow !== undefined) {
        const problem = typicalSlowProblem(c)
        if (problem) bad('', problem)
        break
      }
      num('mean', (n) => n > 0, 'a number above 0')
      num('cv', (n) => n > 0, 'a number above 0')
      break
    case 'histogram': {
      const bins = c.bins
      if (!Array.isArray(bins) || bins.length === 0) {
        bad('bins', 'bins must be a list with at least one range')
        break
      }
      let total = 0
      let previousTo = -Infinity
      let ok = true
      bins.forEach((b: unknown, i) => {
        const p = `bins[${i}]`
        const bin = b as Partial<HistogramBin> | null
        if (typeof bin !== 'object' || bin === null || !isNum(bin.from) || !isNum(bin.to) || !isNum(bin.share)) {
          bad(p, 'each range needs numeric from, to and share')
          ok = false
          return
        }
        if (bin.from < 0) { bad(`${p}.from`, 'from must be 0 or more'); ok = false }
        if (!(bin.from < bin.to)) { bad(`${p}.to`, 'to must be greater than from'); ok = false }
        if (bin.share < 0) { bad(`${p}.share`, 'share must be 0 or more'); ok = false }
        if (bin.from < previousTo) { bad(`${p}.from`, 'ranges must be in order and must not overlap'); ok = false }
        previousTo = bin.to
        total += bin.share
      })
      if (ok && Math.abs(total - 100) > SHARE_TOLERANCE) {
        bad('bins', `shares must total exactly 100% (they total ${total})`)
      }
      break
    }
  }
  return issues
}

/** Builds a sampler from a curve definition. Throws if the curve is invalid. */
export function curveFromSpec(spec: CurveSpec, path = 'curve'): Sampler {
  const issues = validateCurve(spec, path)
  if (issues.length > 0) {
    throw new Error(`invalid curve: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`)
  }
  switch (spec.type) {
    case 'constant':
      return constant(spec.value)
    case 'uniform': {
      const { min, max } = spec
      return (rng: Rng) => min + rng.next() * (max - min)
    }
    case 'exponential':
      return exponential(spec.mean)
    case 'triangular':
      return triangular(spec.min, spec.mode, spec.max)
    case 'lognormal':
      return lognormal(spec.mean, spec.cv)
    case 'histogram': {
      // One random number per draw: it picks the range, then the position within it.
      const bins = spec.bins.filter((b) => b.share > 0)
      const cumulative: number[] = []
      let running = 0
      for (const b of bins) {
        running += b.share / 100
        cumulative.push(running)
      }
      return (rng: Rng) => {
        const u = rng.next()
        let i = cumulative.findIndex((c) => u < c)
        if (i < 0) i = bins.length - 1 // guards rounding at the very top
        const lower = i === 0 ? 0 : cumulative[i - 1]
        const width = cumulative[i] - lower
        const within = Math.min(Math.max((u - lower) / width, 0), 1 - Number.EPSILON)
        return bins[i].from + within * (bins[i].to - bins[i].from)
      }
    }
  }
}

/** Long-run average of a curve, for checks and summaries. */
export function curveMean(spec: CurveSpec): number {
  switch (spec.type) {
    case 'constant':
      return spec.value
    case 'uniform':
      return (spec.min + spec.max) / 2
    case 'exponential':
      return spec.mean
    case 'triangular':
      return (spec.min + spec.mode + spec.max) / 3
    case 'lognormal':
      return spec.mean
    case 'histogram':
      return spec.bins.reduce((sum, b) => sum + (b.share / 100) * ((b.from + b.to) / 2), 0)
  }
}
