/**
 * Approximate results for queues with several workers and handle times that are
 * not exponential (M/G/c). There is no exact closed form for these, so the engine
 * is checked against a well-known approximation with a documented accuracy.
 *
 * Pure maths: no engine, UI or browser dependencies.
 */
import { erlangC } from './queueing-theory'

export interface MgcApproximation {
  utilisation: number
  /** Probability an arrival has to wait. Erlang C, used as the M/G/c estimate. */
  probWait: number
  /** Mean wait in queue, same time unit as meanService. */
  meanWait: number
  meanTimeInSystem: number
  /** Little's Law: lambda × mean time in system. */
  meanNumberInSystem: number
}

/**
 * Allen–Cunneen approximation for a G/G/c queue:
 *
 *   Wq ≈ Wq(M/M/c) × (scvArrival + scvService) / 2
 *
 * where scv is the squared coefficient of variation (variance / mean²). With random
 * (Poisson) arrivals scvArrival = 1. It is exact for M/M/c (scvService = 1) and for
 * M/G/1 (it reduces to Pollaczek–Khinchine), and becomes more accurate as the load
 * rises. It is least accurate at light load with very variable handle times.
 *
 * @param servers      number of workers (c)
 * @param lambda       arrival rate per time unit
 * @param meanService  mean handle time, same time unit
 * @param scvService   squared coefficient of variation of the handle time (0 = fixed)
 * @param scvArrival   squared coefficient of variation of the time between arrivals (1 = random)
 */
export function mgcAllenCunneen(
  servers: number,
  lambda: number,
  meanService: number,
  scvService: number,
  scvArrival = 1,
): MgcApproximation {
  if (!Number.isInteger(servers) || servers < 1) throw new Error('mgcAllenCunneen: servers must be a positive integer')
  if (!(lambda > 0)) throw new Error('mgcAllenCunneen: lambda must be > 0')
  if (!(meanService > 0)) throw new Error('mgcAllenCunneen: meanService must be > 0')
  if (!(scvService >= 0) || !(scvArrival >= 0)) throw new Error('mgcAllenCunneen: scv values must be >= 0')
  const mu = 1 / meanService
  const utilisation = lambda / (servers * mu)
  if (utilisation >= 1) {
    throw new Error(`mgcAllenCunneen: unstable system (utilisation ${utilisation.toFixed(3)} >= 1)`)
  }
  const probWait = erlangC(servers, lambda, mu)
  const mmcWait = probWait / (servers * mu - lambda)
  const meanWait = mmcWait * ((scvArrival + scvService) / 2)
  const meanTimeInSystem = meanWait + meanService
  return {
    utilisation,
    probWait,
    meanWait,
    meanTimeInSystem,
    meanNumberInSystem: lambda * meanTimeInSystem,
  }
}
