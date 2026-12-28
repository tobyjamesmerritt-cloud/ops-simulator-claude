/**
 * Times written as "typical (slow)", as in the Reference Scenario: half of cases take the
 * typical time or less, and the slowest 10% take the slow time or longer. Each pair is a
 * long-tailed (lognormal) curve. This turns a pair into the curve library's lognormal,
 * which takes an average and a spread (cv).
 *
 * SIM-55 will let users type any time this way; SIM-32 uses it for its default reply time.
 */
import type { CurveSpec } from '../simulation/des/curves'

/** z-score of the 90th percentile of the standard normal. */
export const Z90 = 1.2815515655446004

/**
 * The lognormal curve whose median is `typical` and whose 90th percentile is `slow`.
 * Needs 0 < typical < slow.
 */
export function lognormalFromTypicalSlow(typical: number, slow: number): Extract<CurveSpec, { type: 'lognormal' }> {
  if (!(Number.isFinite(typical) && Number.isFinite(slow) && typical > 0 && slow > typical)) {
    throw new Error(`typical (slow) needs 0 < typical < slow (got ${typical} (${slow}))`)
  }
  const sigma = Math.log(slow / typical) / Z90
  const variance = sigma * sigma
  return { type: 'lognormal', mean: typical * Math.exp(variance / 2), cv: Math.sqrt(Math.exp(variance) - 1) }
}
