/** Run a model many times with different seeds and summarise the spread. */

export interface Summary {
  n: number
  mean: number
  sd: number
  /** Half-width of an approximate 95% confidence interval for the mean. */
  ci95: number
  p10: number
  p50: number
  p90: number
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 1) return sorted[0]
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

export function summarise(values: number[]): Summary {
  const n = values.length
  if (n === 0) throw new Error('summarise: no values')
  const mean = values.reduce((s, v) => s + v, 0) / n
  const sd = n > 1 ? Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0
  const sorted = [...values].sort((a, b) => a - b)
  return {
    n,
    mean,
    sd,
    ci95: n > 1 ? (1.96 * sd) / Math.sqrt(n) : 0,
    p10: quantile(sorted, 0.1),
    p50: quantile(sorted, 0.5),
    p90: quantile(sorted, 0.9),
  }
}

/** Runs `run(seed)` for seeds baseSeed, baseSeed+1, … and summarises each numeric field. */
export function replicate<R extends Record<string, number>>(
  run: (seed: number) => R,
  replications: number,
  baseSeed = 1,
): { [K in keyof R]: Summary } {
  if (!Number.isInteger(replications) || replications < 1) throw new Error('replications must be >= 1')
  const results: R[] = []
  for (let i = 0; i < replications; i++) results.push(run(baseSeed + i))
  const out = {} as { [K in keyof R]: Summary }
  for (const key of Object.keys(results[0]) as (keyof R)[]) {
    out[key] = summarise(results.map((r) => r[key]))
  }
  return out
}
