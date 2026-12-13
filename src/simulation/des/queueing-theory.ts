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

/**
 * M/G/1: random (Poisson) arrivals, any handle-time distribution, one worker.
 * Exact mean results from the Pollaczek–Khinchine formula. Only the mean and the
 * squared coefficient of variation (variance / mean²) of the handle time matter.
 *
 * Used to validate the engine with the skewed handle times real work has
 * (log-normal, triangular) and with fixed handle times (M/D/1, scv = 0).
 *
 * @param lambda arrivals per minute
 * @param meanService mean handle time (minutes)
 * @param scv squared coefficient of variation of the handle time (1 = exponential)
 */
export function mg1(lambda: number, meanService: number, scv: number): MmcMetrics {
  if (!(lambda > 0)) throw new Error(`mg1: lambda must be > 0 (got ${lambda})`)
  if (!(meanService > 0)) throw new Error(`mg1: meanService must be > 0 (got ${meanService})`)
  if (!(scv >= 0)) throw new Error(`mg1: scv must be >= 0 (got ${scv})`)
  const rho = lambda * meanService
  if (rho >= 1) throw new Error(`mg1: unstable system (utilisation ${rho.toFixed(3)} >= 1)`)
  const meanWait = (rho * meanService * (1 + scv)) / (2 * (1 - rho))
  const meanTimeInSystem = meanWait + meanService
  return {
    utilisation: rho,
    probWait: rho,
    meanWait,
    meanTimeInSystem,
    meanNumberInSystem: lambda * meanTimeInSystem,
  }
}
