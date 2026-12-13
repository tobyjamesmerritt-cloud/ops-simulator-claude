/**
 * SIM-17 validation: several workers with skewed handle times (M/G/c).
 *
 * Real work steps have many workers and right-skewed handle times, and that is the
 * case the staffing answer depends on most. M/G/c has no exact formula, so the
 * engine is checked against the Allen–Cunneen approximation with a wider tolerance
 * that covers the approximation's own error.
 *
 * How the tolerance was set: each case was first run for 120 replications at four
 * times the length used here (seeds 10001+). For the cases checked against the band
 * below, Allen–Cunneen was within 3.1% of the engine. The tests allow
 * 3 × the 95% confidence half-width + 8% of the approximation. A check that ignored
 * handle-time variability (plain Erlang C) is 40% or more off in the skewed cases, so
 * the band still catches that kind of mistake (see "the check has teeth").
 *
 * Known limit: with very variable work (log-normal cv 1.2) and many workers, the
 * approximation overstates the wait: by 6% (10 workers, 85% busy), 9% (50 workers,
 * 92% busy) and 20% (20 workers, 70% busy) in the long runs. Those cases are checked
 * for direction and size only, not against the band.
 *
 * All values are synthetic.
 */
import { describe, it, expect } from 'vitest'
import { constant, exponential, lognormal, triangular, type Sampler } from '../src/simulation/des/distributions'
import { runStation } from '../src/simulation/des/station'
import { replicate, type Summary } from '../src/simulation/des/replications'
import { mmc } from '../src/simulation/des/queueing-theory'
import { mgcAllenCunneen } from '../src/simulation/des/queueing-approximations'

const REPS = 30
/** Share of the approximation allowed for its own error (worst seen in the banded cases: 3.1%). */
const APPROXIMATION_BAND = 0.08

function expectNearApproximation(sim: Summary, approx: number): void {
  const tolerance = 3 * sim.ci95 + APPROXIMATION_BAND * approx
  expect(Math.abs(sim.mean - approx)).toBeLessThanOrEqual(tolerance)
}

function triangularScv(a: number, c: number, b: number): number {
  const mean = (a + b + c) / 3
  const variance = (a * a + b * b + c * c - a * b - a * c - b * c) / 18
  return variance / (mean * mean)
}

interface Case {
  servers: number
  utilisation: number
  meanService: number
  scvService: number
  service: Sampler
}

/** Runs an M/G/c station: 5,000 mean handle times long, the first 500 ignored. */
function simulate(c: Case) {
  const lambda = (c.utilisation * c.servers) / c.meanService
  return replicate((seed) => {
    const r = runStation({
      interarrival: exponential(1 / lambda),
      service: c.service,
      servers: c.servers,
      duration: 5_000 * c.meanService,
      warmup: 500 * c.meanService,
      seed,
    })
    return {
      meanWait: r.meanWait,
      utilisation: r.utilisation,
      // Conservation: arrived = completed + waiting + in service. Zero in every run.
      unaccounted: r.arrived - r.completed - r.waitingAtEnd - r.inServiceAtEnd,
    }
  }, REPS)
}

function approximation(c: Case) {
  const lambda = (c.utilisation * c.servers) / c.meanService
  return mgcAllenCunneen(c.servers, lambda, c.meanService, c.scvService)
}

describe('M/G/c theory (Allen–Cunneen)', () => {
  it('equals M/M/c (Erlang C) when handle times vary like the exponential (scv = 1)', () => {
    const ac = mgcAllenCunneen(3, 2.5, 1, 1)
    const mm = mmc(3, 2.5, 1)
    expect(ac.meanWait).toBeCloseTo(mm.meanWait, 12)
    expect(ac.probWait).toBeCloseTo(mm.probWait, 12)
    expect(ac.meanTimeInSystem).toBeCloseTo(mm.meanTimeInSystem, 12)
    expect(ac.meanNumberInSystem).toBeCloseTo(mm.meanNumberInSystem, 12)
  })

  it('with one worker it is exactly Pollaczek–Khinchine (M/G/1)', () => {
    // Wq = lambda E[S^2] / (2 (1 - rho)), E[S^2] = mean^2 (1 + scv)
    const lambda = 0.08, mean = 10, scv = 1.44
    const rho = lambda * mean
    const pk = (lambda * mean * mean * (1 + scv)) / (2 * (1 - rho))
    expect(mgcAllenCunneen(1, lambda, mean, scv).meanWait).toBeCloseTo(pk, 10)
  })

  it('fixed handle times halve the M/M/c wait; fully regular work never waits', () => {
    expect(mgcAllenCunneen(5, 0.425, 10, 0).meanWait).toBeCloseTo(mmc(5, 0.425, 0.1).meanWait / 2, 12)
    expect(mgcAllenCunneen(5, 0.425, 10, 0, 0).meanWait).toBe(0)
  })

  it('rejects unstable and invalid inputs', () => {
    expect(() => mgcAllenCunneen(2, 0.2, 10, 1)).toThrow(/unstable/)
    expect(() => mgcAllenCunneen(0, 0.1, 10, 1)).toThrow()
    expect(() => mgcAllenCunneen(2.5, 0.1, 10, 1)).toThrow()
    expect(() => mgcAllenCunneen(2, 0, 10, 1)).toThrow()
    expect(() => mgcAllenCunneen(2, 0.1, 0, 1)).toThrow()
    expect(() => mgcAllenCunneen(2, 0.1, 10, -1)).toThrow()
  })
})

describe('engine vs M/G/c (several workers, skewed handle times)', () => {
  const cases: Record<string, Case> = {
    '3 workers, 80% busy, very variable log-normal (cv 1.2)': {
      servers: 3, utilisation: 0.8, meanService: 10, scvService: 1.44, service: lognormal(10, 1.2),
    },
    '5 workers, 85% busy, fixed handle time': {
      servers: 5, utilisation: 0.85, meanService: 10, scvService: 0, service: constant(10),
    },
    '10 workers, 90% busy, triangular 5 / 8 / 30': {
      servers: 10, utilisation: 0.9, meanService: 43 / 3, scvService: triangularScv(5, 8, 30), service: triangular(5, 8, 30),
    },
  }

  for (const [name, c] of Object.entries(cases)) {
    it(`${name}: wait matches Allen–Cunneen, utilisation and work conserved`, () => {
      const sim = simulate(c)
      const ac = approximation(c)
      expectNearApproximation(sim.meanWait, ac.meanWait)
      expect(Math.abs(sim.utilisation.mean - ac.utilisation)).toBeLessThanOrEqual(Math.max(3 * sim.utilisation.ci95, 0.01))
      expect(sim.unaccounted.mean).toBe(0)
      expect(sim.unaccounted.sd).toBe(0)
    })
  }

  it('shop scale: 50 workers, 92% busy, log-normal handle time (mean 40, cv 0.6)', () => {
    const c: Case = { servers: 50, utilisation: 0.92, meanService: 40, scvService: 0.36, service: lognormal(40, 0.6) }
    const sim = simulate(c)
    const ac = approximation(c)
    expectNearApproximation(sim.meanWait, ac.meanWait)
    expect(Math.abs(sim.utilisation.mean - 0.92)).toBeLessThanOrEqual(0.01)
  }, 30_000)
})

describe('handle-time variability with several workers', () => {
  it('more variable handle times give longer waits at the same workload (10 workers, 85% busy)', () => {
    const base = { servers: 10, utilisation: 0.85, meanService: 10 }
    const waits = [
      simulate({ ...base, scvService: 0, service: constant(10) }),
      simulate({ ...base, scvService: 0.36, service: lognormal(10, 0.6) }),
      simulate({ ...base, scvService: 1, service: exponential(10) }),
    ].map((s) => s.meanWait)
    for (let i = 1; i < waits.length; i++) {
      // Each step up in variability is clearly longer, not just within noise.
      expect(waits[i].mean - waits[i - 1].mean).toBeGreaterThan(3 * Math.max(waits[i].ci95, waits[i - 1].ci95))
    }
    // The exponential case is the M/M/c benchmark itself.
    expectNearApproximation(waits[2], mmc(10, 0.85, 0.1).meanWait)
  })

  it('the check has teeth: ignoring variability (plain Erlang C) falls outside the band', () => {
    const c: Case = { servers: 10, utilisation: 0.9, meanService: 43 / 3, scvService: triangularScv(5, 8, 30), service: triangular(5, 8, 30) }
    const sim = simulate(c)
    const lambda = (c.utilisation * c.servers) / c.meanService
    const erlang = mmc(c.servers, lambda, 1 / c.meanService).meanWait
    const tolerance = 3 * sim.meanWait.ci95 + APPROXIMATION_BAND * erlang
    expect(Math.abs(sim.meanWait.mean - erlang)).toBeGreaterThan(tolerance)
  })

  // Known limit: very variable work (cv 1.2) with many workers. The long runs read
  // 4.06 min against 4.31 (10 workers, 85% busy) and 0.158 against 0.190 (20 workers,
  // 70% busy). Here the approximation errs towards more staff, not fewer.
  const veryVariable: Record<string, Case> = {
    '10 workers, 85% busy': { servers: 10, utilisation: 0.85, meanService: 10, scvService: 1.44, service: lognormal(10, 1.2) },
    '20 workers, 70% busy': { servers: 20, utilisation: 0.7, meanService: 10, scvService: 1.44, service: lognormal(10, 1.2) },
  }
  for (const [name, c] of Object.entries(veryVariable)) {
    it(`known limit, very variable work, ${name}: Allen–Cunneen overstates the wait, by less than 30%`, () => {
      const sim = simulate(c)
      const ac = approximation(c)
      expect(sim.meanWait.mean).toBeLessThan(ac.meanWait)
      expect(sim.meanWait.mean).toBeGreaterThan(0.7 * ac.meanWait)
    })
  }

  it('is reproducible per seed', () => {
    const c: Case = { servers: 3, utilisation: 0.8, meanService: 10, scvService: 1.44, service: lognormal(10, 1.2) }
    expect(simulate(c).meanWait.mean).toBe(simulate(c).meanWait.mean)
  })
})
