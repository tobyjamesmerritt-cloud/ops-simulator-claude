/**
 * Closed-form results for M/M/c queues (Erlang C). Used to validate the engine
 * and, later, as a fast first estimate for staffing searches.
 */

/** Probability an arrival has to wait (Erlang C). lambda, mu per same time unit. */
export function erlangC(servers: number, lambda: number, mu: number): number {
  const a = lambda / mu // offered load
  const rho = a / servers
  if (rho >= 1) return 1
  // Iterative Erlang B, then convert to C (numerically stable).
  let b = 1
  for (let k = 1; k <= servers; k++) b = (a * b) / (k + a * b)
  return b / (1 - rho * (1 - b))
}

export interface MmcMetrics {
  utilisation: number
  probWait: number
  meanWait: number
  meanTimeInSystem: number
  meanNumberInSystem: number
}

export function mmc(servers: number, lambda: number, mu: number): MmcMetrics {
  const rho = lambda / (servers * mu)
  if (rho >= 1) throw new Error(`mmc: unstable system (utilisation ${rho.toFixed(3)} >= 1)`)
  const pw = erlangC(servers, lambda, mu)
  const meanWait = pw / (servers * mu - lambda)
  const meanTimeInSystem = meanWait + 1 / mu
  return {
    utilisation: rho,
    probWait: pw,
    meanWait,
    meanTimeInSystem,
    meanNumberInSystem: lambda * meanTimeInSystem,
  }
}
