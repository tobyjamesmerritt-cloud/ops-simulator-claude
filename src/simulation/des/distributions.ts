import type { Rng } from './rng'

/** A source of random durations (minutes). */
export type Sampler = (rng: Rng) => number

/** Exponential with the given mean. Used for random (Poisson) arrivals. */
export function exponential(mean: number): Sampler {
  if (!(mean > 0)) throw new Error(`exponential: mean must be > 0 (got ${mean})`)
  return (rng) => -mean * Math.log(1 - rng.next())
}

/** Fixed duration. Useful for tests and deterministic checks. */
export function constant(value: number): Sampler {
  if (!(value >= 0)) throw new Error(`constant: value must be >= 0 (got ${value})`)
  return () => value
}

function standardNormal(rng: Rng): number {
  // Box–Muller; 1 - u avoids log(0).
  const u1 = 1 - rng.next()
  const u2 = rng.next()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

/**
 * Log-normal parameterised by mean and coefficient of variation (sd / mean).
 * Right-skewed: most items near the typical time, a long tail of hard ones.
 */
export function lognormal(mean: number, cv: number): Sampler {
  if (!(mean > 0)) throw new Error(`lognormal: mean must be > 0 (got ${mean})`)
  if (!(cv > 0)) throw new Error(`lognormal: cv must be > 0 (got ${cv})`)
  const sigma2 = Math.log(1 + cv * cv)
  const sigma = Math.sqrt(sigma2)
  const mu = Math.log(mean) - sigma2 / 2
  return (rng) => Math.exp(mu + sigma * standardNormal(rng))
}

/** Triangular between min and max with the given most-likely value. */
export function triangular(min: number, mode: number, max: number): Sampler {
  if (!(min <= mode && mode <= max && min < max)) {
    throw new Error(`triangular: require min <= mode <= max and min < max (got ${min}, ${mode}, ${max})`)
  }
  const f = (mode - min) / (max - min)
  return (rng) => {
    const u = rng.next()
    return u < f
      ? min + Math.sqrt(u * (max - min) * (mode - min))
      : max - Math.sqrt((1 - u) * (max - min) * (max - mode))
  }
}
