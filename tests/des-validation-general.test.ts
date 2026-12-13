/**
 * SIM-17 validation: handle times that are not exponential, and staffing at the
 * size of a real shop.
 *
 * Real handle times are right-skewed ("usually 8, easy 5, hard 30"), so the engine
 * must be right for any handle-time distribution, not only the exponential one that
 * the M/M/c benchmarks use. The Pollaczek–Khinchine formula (M/G/1) gives the exact
 * mean wait for any distribution from its mean and variability alone.
 */
import { describe, it, expect } from 'vitest'
import { constant, exponential, lognormal, triangular, type Sampler } from '../src/simulation/des/distributions'
import { runStation } from '../src/simulation/des/station'
import { runNetwork, type NetworkModel } from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { mg1, mmc } from '../src/simulation/des/queueing-theory'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

/** Simulated mean must be within 3 confidence half-widths, or 5% relative, of theory. */
function expectClose(sim: { mean: number; ci95: number }, theory: number): void {
  const tolerance = Math.max(3 * sim.ci95, 0.05 * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

/** Squared coefficient of variation of a triangular(min, mode, max) handle time. */
function triangularScv(a: number, c: number, b: number): number {
  const mean = (a + b + c) / 3
  const variance = (a * a + b * b + c * c - a * b - a * c - b * c) / 18
  return variance / (mean * mean)
}

const REPS = 30

/** Runs one M/G/1 station for many replications. Time scales with the handle time. */
function simulateMg1(lambda: number, service: Sampler, meanService: number) {
  const duration = 60_000 * meanService
  const warmup = 6_000 * meanService
  return replicate((seed) => {
    const r = runStation({ interarrival: exponential(1 / lambda), service, servers: 1, duration, warmup, seed })
    return { meanWait: r.meanWait, meanTimeInSystem: r.meanTimeInSystem, utilisation: r.utilisation }
  }, REPS)
}

describe('M/G/1 theory (Pollaczek–Khinchine)', () => {
  it('equals M/M/1 when handle times are exponential (scv = 1)', () => {
    const pk = mg1(0.8, 1, 1)
    const mm = mmc(1, 0.8, 1)
    expect(pk.meanWait).toBeCloseTo(mm.meanWait, 10) // 4.0
    expect(pk.meanTimeInSystem).toBeCloseTo(mm.meanTimeInSystem, 10)
    expect(pk.meanNumberInSystem).toBeCloseTo(mm.meanNumberInSystem, 10)
  })

  it('textbook M/D/1: fixed handle times halve the M/M/1 wait', () => {
    // rho = 0.5, handle time 1: Wq = rho / (2 (1 - rho)) = 0.5
    expect(mg1(0.5, 1, 0).meanWait).toBeCloseTo(0.5, 10)
    expect(mg1(0.5, 1, 0).meanWait).toBeCloseTo(mmc(1, 0.5, 1).meanWait / 2, 10)
  })

  it('triangular variability matches the closed form', () => {
    // triangular(5, 8, 30): mean 14.33, variance 559/18
    expect(triangularScv(5, 8, 30)).toBeCloseTo(559 / 18 / (43 / 3) ** 2, 10)
  })

  it('rejects unstable or invalid inputs', () => {
    expect(() => mg1(1, 1, 1)).toThrow(/unstable/)
    expect(() => mg1(0, 1, 1)).toThrow()
    expect(() => mg1(0.5, 0, 1)).toThrow()
    expect(() => mg1(0.5, 1, -0.1)).toThrow()
  })
})

describe('station: non-exponential handle times match M/G/1 theory', () => {
  it('fixed handle times (M/D/1) at 80% busy', () => {
    const theory = mg1(0.8, 1, 0) // Wq = 2.0
    const sim = simulateMg1(0.8, constant(1), 1)
    expectClose(sim.meanWait, theory.meanWait)
    expectClose(sim.meanTimeInSystem, theory.meanTimeInSystem)
    expectClose(sim.utilisation, theory.utilisation)
  })

  it('log-normal handle times, moderate skew (cv 0.6), at 80% busy', () => {
    const theory = mg1(0.8, 1, 0.36) // Wq = 2.72
    const sim = simulateMg1(0.8, lognormal(1, 0.6), 1)
    expectClose(sim.meanWait, theory.meanWait)
    expectClose(sim.utilisation, theory.utilisation)
  })

  it('log-normal handle times, long tail (cv 1.2), at 70% busy', () => {
    const theory = mg1(0.7, 1, 1.44) // Wq = 2.85
    const sim = simulateMg1(0.7, lognormal(1, 1.2), 1)
    expectClose(sim.meanWait, theory.meanWait)
    expectClose(sim.utilisation, theory.utilisation)
  })

  it('triangular "usually 8, easy 5, hard 30" handle times at 85% busy', () => {
    const mean = 43 / 3
    const lambda = 0.85 / mean
    const theory = mg1(lambda, mean, triangularScv(5, 8, 30))
    const sim = simulateMg1(lambda, triangular(5, 8, 30), mean)
    expectClose(sim.meanWait, theory.meanWait)
    expectClose(sim.utilisation, theory.utilisation)
  })

  it('at the same workload, more variable handle times mean longer waits', () => {
    // Same mean handle time and utilisation; only the spread differs.
    const waits = [constant(1), lognormal(1, 0.6), exponential(1), lognormal(1, 1.2)].map(
      (s) => simulateMg1(0.7, s, 1).meanWait.mean,
    )
    for (let i = 1; i < waits.length; i++) expect(waits[i]).toBeGreaterThan(waits[i - 1])
  })
})

describe('network engine: non-exponential handle times match M/G/1 theory', () => {
  const single = (service: Sampler, lambda: number): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 'step', share: 100 }] }],
    steps: [{ id: 'step', servers: 1, service, routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  })

  const simulate = (model: NetworkModel, meanService: number) =>
    replicate((seed) => {
      const r = runNetwork(model, { duration: 60_000 * meanService, warmup: 6_000 * meanService, seed })
      return { wait: r.steps.step.meanWait, util: r.steps.step.utilisation, total: r.meanTimeInNetwork }
    }, REPS)

  it('one step with fixed handle times (M/D/1) at 80% busy', () => {
    const theory = mg1(0.8, 1, 0)
    const sim = simulate(single(constant(1), 0.8), 1)
    expectClose(sim.wait, theory.meanWait)
    expectClose(sim.util, theory.utilisation)
    expectClose(sim.total, theory.meanTimeInSystem)
  })

  it('one step with log-normal handle times (cv 0.8) at 75% busy', () => {
    const theory = mg1(0.75, 1, 0.64)
    const sim = simulate(single(lognormal(1, 0.8), 0.75), 1)
    expectClose(sim.wait, theory.meanWait)
    expectClose(sim.util, theory.utilisation)
    expectClose(sim.total, theory.meanTimeInSystem)
  })
})

describe('staffing at shop scale', () => {
  it('M/M/50 at 92% busy matches Erlang C (50 workers, 10-minute handle time)', () => {
    const c = 50, handle = 10
    const lambda = (0.92 * c) / handle // 4.6 arrivals a minute
    const theory = mmc(c, lambda, 1 / handle)
    const sim = replicate((seed) => {
      const r = runStation({
        interarrival: exponential(1 / lambda), service: exponential(handle),
        servers: c, duration: 40_000, warmup: 4_000, seed,
      })
      return { meanWait: r.meanWait, utilisation: r.utilisation }
    }, REPS)
    expectClose(sim.meanWait, theory.meanWait)
    expectClose(sim.utilisation, theory.utilisation)
  })

  it("Little's Law holds for the queue alone: waiting = arrival rate x wait", () => {
    // Per run (sample path), not only on average: L_q = L - busy workers = throughput x W_q.
    for (let seed = 1; seed <= 5; seed++) {
      const servers = 3
      const r = runStation({
        interarrival: exponential(1), service: lognormal(2.5, 0.9),
        servers, duration: 200_000, warmup: 20_000, seed,
      })
      const waitingTimeAverage = r.meanNumberInSystem - servers * r.utilisation
      expect(waitingTimeAverage).toBeGreaterThan(0)
      expect(Math.abs(r.throughput * r.meanWait - waitingTimeAverage) / waitingTimeAverage).toBeLessThan(0.02)
    }
  })
})

describe('replications', () => {
  it('are reproducible: same base seed, identical ranges; another base seed differs', () => {
    const run = (seed: number) => {
      const r = runStation({ interarrival: exponential(1.25), service: lognormal(1, 0.6), servers: 1, duration: 5_000, seed })
      return { meanWait: r.meanWait, utilisation: r.utilisation }
    }
    const a = replicate(run, 10, 100)
    const b = replicate(run, 10, 100)
    const c = replicate(run, 10, 200)
    expect(a).toEqual(b)
    expect(a.meanWait.mean).not.toBe(c.meanWait.mean)
  })

  it('report ranges in order (P10 <= P50 <= P90) with a spread across seeds', () => {
    const r = simulateMg1(0.8, lognormal(1, 0.6), 1)
    expect(r.meanWait.p10).toBeLessThanOrEqual(r.meanWait.p50)
    expect(r.meanWait.p50).toBeLessThanOrEqual(r.meanWait.p90)
    expect(r.meanWait.sd).toBeGreaterThan(0)
  })
})
