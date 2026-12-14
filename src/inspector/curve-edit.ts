/**
 * SIM-41 (canvas side): helpers for picking a curve in the inspector. The curves
 * themselves live in the engine (src/simulation/des/curves.ts); this file only turns a
 * picker choice into a curve definition and back, keeping the average where it can.
 */
import { curveMean, validateCurve, type CurveSpec, type CurveType } from '../simulation/des/curves'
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
