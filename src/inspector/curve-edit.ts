/**
 * SIM-41 (canvas side): helpers for picking a curve in the inspector. The curves
 * themselves live in the engine (src/simulation/des/curves.ts); this file only turns a
 * picker choice into a curve definition and back, keeping the average where it can.
 */
import {
  CURVE_LIBRARY, curveMean, lognormalFromTypicalSlow, lognormalPoints, validateCurve, type CurveSpec, type CurveType, type TypicalSlow,
} from '../simulation/des/curves'
import { BELL_HANDLE_TIME_CV } from '../utils/compile-workflow'

const round = (n: number): number => Math.round(n * 1e4) / 1e4

/**
 * A starting curve of the chosen type with the given average, so switching shape in
 * the picker keeps the step's average handle time.
 */
export function curveWithMean(type: CurveType, mean: number): CurveSpec {
  const m = Number.isFinite(mean) && mean > 0 ? mean : 10
  switch (type) {
    case 'constant':
      return { type, value: round(m) }
    case 'uniform':
      return { type, min: round(m / 2), max: round(m * 1.5) }
    case 'exponential':
      return { type, mean: round(m) }
    case 'triangular':
      // min, most likely, max = m/2, m, 1.5m: average m, symmetric.
      return { type, min: round(m / 2), mode: round(m), max: round(m * 1.5) }
    case 'lognormal':
      return { type, mean: round(m), cv: BELL_HANDLE_TIME_CV }
    case 'histogram':
      // Three ranges around the average: half quick, a third typical, the rest slow.
      return {
        type,
        bins: [
          { from: 0, to: round(m * 0.75), share: 50 },
          { from: round(m * 0.75), to: round(m * 1.5), share: 30 },
          { from: round(m * 1.5), to: round(m * 3.25), share: 20 },
        ],
      }
  }
}

/** What the picker offers: each curve in the library, and a second way to enter the long-tail one. */
export type CurveChoice = CurveType | 'typicalSlow'

export const CURVE_CHOICES: readonly { value: CurveChoice; label: string; description: string }[] = [
  {
    value: 'typicalSlow',
    label: 'Typical and slow',
    description: 'Half take the typical time or less. 1 in 10 take the slow time or longer.',
  },
  ...CURVE_LIBRARY.map((c) => ({ value: c.type, label: c.label, description: c.description })),
]

/** The pair a curve was entered as, or null if it was entered another way. */
export function typicalSlowOf(curve: CurveSpec | null): TypicalSlow | null {
  return curve?.type === 'lognormal' ? curve.typicalSlow ?? null : null
}

export function choiceOf(curve: CurveSpec | null): CurveChoice | '' {
  return typicalSlowOf(curve) ? 'typicalSlow' : curve?.type ?? ''
}

/** The curve to start from after a new choice in the picker. It stays as close to the old one as it can. */
export function curveForChoice(choice: CurveChoice, from: CurveSpec | null): CurveSpec {
  const mean = from ? safeCurveMean(from) : NaN
  const longTail = from?.type === 'lognormal' && Number.isFinite(mean) ? from : null
  if (choice === 'typicalSlow') {
    const { mean: m, cv } = longTail ?? (curveWithMean('lognormal', mean) as Extract<CurveSpec, { type: 'lognormal' }>)
    const { typical, slow } = lognormalPoints(m, cv)
    // The shortest numbers that keep the spread within 1%.
    for (let digits = 3; digits <= 15; digits++) {
      const short = (n: number): number => Number(n.toPrecision(digits))
      const curve = lognormalFromTypicalSlow({ typical: short(typical), slow: short(slow), unitMinutes: 1 })
      if (Math.abs(curve.cv - cv) <= cv * 0.01) return curve
    }
    return lognormalFromTypicalSlow({ typical, slow, unitMinutes: 1 })
  }
  if (choice === 'lognormal' && longTail) return { type: 'lognormal', mean: longTail.mean, cv: longTail.cv }
  return curveWithMean(choice, mean)
}

/** "minutes", "hours", or days with their length, because a working day is not 24 hours. */
export function unitName(unitMinutes: number): string {
  if (unitMinutes === 1) return 'minutes'
  if (unitMinutes === 60) return 'hours'
  return `days of ${+(unitMinutes / 60).toFixed(2)} hours`
}

/** The units to offer. A curve keeps the day length it was entered with, even if the working day changes. */
export function unitOptions(dayMinutes: number, inUse: number): number[] {
  return [...new Set([1, 60, dayMinutes, inUse])].filter((m) => Number.isFinite(m) && m > 0)
}

/**
 * The handle-time curve a step uses: its own curve if it has one, otherwise the one the
 * older settings (average + "flat"/"bell" shape) describe. Null if neither is usable.
 */
export function stepHandleTimeCurve(params: Record<string, unknown>): CurveSpec | null {
  const own = params.handleTimeCurve
  if (own !== undefined) return own as CurveSpec
  const mean = params.meanHandleTime
  if (typeof mean !== 'number' || !(mean > 0)) return null
  if (params.handleTimeDist === 'bell') return { type: 'lognormal', mean, cv: BELL_HANDLE_TIME_CV }
  if (params.handleTimeDist === 'flat') return { type: 'exponential', mean }
  return null
}

/** Plain-language problems with a curve, or none. */
export function curveProblems(spec: unknown): string[] {
  return validateCurve(spec, 'curve').map((i) => i.message)
}

/** The curve's average, or NaN when the curve is not valid. */
export function safeCurveMean(spec: CurveSpec): number {
  return curveProblems(spec).length === 0 ? curveMean(spec) : NaN
}
