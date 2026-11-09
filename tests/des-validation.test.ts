import { describe, it, expect } from 'vitest'
import { createRng } from '../src/simulation/des/rng'
import { constant, exponential, lognormal, triangular } from '../src/simulation/des/distributions'
import { EventQueue } from '../src/simulation/des/event-queue'
import { runStation } from '../src/simulation/des/station'
import { replicate, summarise } from '../src/simulation/des/replications'
import { erlangC, mmc } from '../src/simulation/des/queueing-theory'

/** Simulated mean must be within 3 confidence half-widths, or 5% relative, of theory. */
function expectClose(sim: { mean: number; ci95: number }, theory: number): void {
  const tolerance = Math.max(3 * sim.ci95, 0.05 * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

describe('rng', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = createRng(42), b = createRng(42), c = createRng(43)
    const sa = Array.from({ length: 5 }, () => a.next())
    const sb = Array.from({ length: 5 }, () => b.next())
    const sc = Array.from({ length: 5 }, () => c.next())
    expect(sa).toEqual(sb)
    expect(sa).not.toEqual(sc)
  })

  it('is roughly uniform on [0,1)', () => {
    const r = createRng(7)
    const xs = Array.from({ length: 100_000 }, () => r.next())
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...xs)).toBeLessThan(1)
    expect(summarise(xs).mean).toBeCloseTo(0.5, 2)
  })
})

describe('distributions', () => {
  const N = 200_000
  it('exponential has the requested mean', () => {
    const r = createRng(1), s = exponential(6)
    expect(summarise(Array.from({ length: N }, () => s(r))).mean).toBeCloseTo(6, 1)
  })
  it('lognormal has the requested mean and coefficient of variation', () => {
    const r = createRng(2), s = lognormal(10, 0.6)
    const sum = summarise(Array.from({ length: N }, () => s(r)))
    expect(sum.mean).toBeCloseTo(10, 0)
    expect(sum.sd / sum.mean).toBeCloseTo(0.6, 1)
    expect(sum.p50).toBeLessThan(sum.mean) // right-skewed
  })
  it('triangular stays in range and has mean (a+b+c)/3', () => {
    const r = createRng(3), s = triangular(5, 8, 30)
    const xs = Array.from({ length: N }, () => s(r))
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(5)
    expect(Math.max(...xs)).toBeLessThanOrEqual(30)
    expect(summarise(xs).mean).toBeCloseTo(43 / 3, 1)
  })
  it('rejects invalid parameters', () => {
    expect(() => exponential(0)).toThrow()
    expect(() => lognormal(10, 0)).toThrow()
    expect(() => triangular(5, 40, 30)).toThrow()
  })
})

describe('event queue', () => {
  it('pops in time order, ties first-in-first-out', () => {
    const q = new EventQueue<string>()
    q.schedule(5, 'c'); q.schedule(1, 'a'); q.schedule(5, 'd'); q.schedule(3, 'b')
    const out: string[] = []
    while (q.size) out.push(q.pop()!.payload)
    expect(out).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('station: queueing benchmarks', () => {
  const DURATION = 50_000 // minutes
  const WARMUP = 5_000
  const REPS = 30

  it('M/M/1 at 80% utilisation matches theory (wait, time in system, utilisation, Little)', () => {
    const lambda = 0.8, mu = 1
    const theory = mmc(1, lambda, mu)
    const sim = replicate((seed) => {
      const r = runStation({
        interarrival: exponential(1 / lambda), service: exponential(1 / mu),
        servers: 1, duration: DURATION, warmup: WARMUP, seed,
      })
      return { meanWait: r.meanWait, meanTimeInSystem: r.meanTimeInSystem, utilisation: r.utilisation, meanNumberInSystem: r.meanNumberInSystem }
    }, REPS)
    expectClose(sim.meanWait, theory.meanWait) // 4.0
    expectClose(sim.meanTimeInSystem, theory.meanTimeInSystem) // 5.0
    expectClose(sim.utilisation, theory.utilisation) // 0.8
    expectClose(sim.meanNumberInSystem, theory.meanNumberInSystem) // L = lambda * W = 4.0
  })

  it('M/M/3 at 83% utilisation matches Erlang C', () => {
    const lambda = 0.5, mu = 0.2, c = 3 // 30 arrivals/h, 5-minute handle time, 3 workers
    const theory = mmc(c, lambda, mu)
    const sim = replicate((seed) => {
      const r = runStation({
        interarrival: exponential(1 / lambda), service: exponential(1 / mu),
        servers: c, duration: DURATION, warmup: WARMUP, seed,
      })
      return { meanWait: r.meanWait, utilisation: r.utilisation }
    }, REPS)
    expectClose(sim.meanWait, theory.meanWait)
    expectClose(sim.utilisation, theory.utilisation)
  })

  it('Erlang C reference value', () => {
    // Textbook check: 2 servers, offered load 1 Erlang -> P(wait) = 1/3
    expect(erlangC(2, 1, 1)).toBeCloseTo(1 / 3, 6)
  })
})

describe('station: invariants', () => {
  it('conserves work: arrived = completed + waiting + in service', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = runStation({
        interarrival: exponential(2), service: lognormal(5, 0.8),
        servers: 2, duration: 2_000, seed,
      })
      expect(r.arrived).toBe(r.completed + r.waitingAtEnd + r.inServiceAtEnd)
    }
  })

  it('is deterministic for a given seed', () => {
    const cfg = { interarrival: exponential(2), service: lognormal(5, 0.8), servers: 2, duration: 5_000, seed: 99 }
    expect(runStation(cfg)).toEqual(runStation(cfg))
  })

  it('with no randomness and spare capacity, nobody waits', () => {
    const r = runStation({ interarrival: constant(10), service: constant(5), servers: 1, duration: 1_000, seed: 1 })
    expect(r.meanWait).toBe(0)
    // First arrival at t=10; 99 jobs of 5 minutes complete within 1,000 minutes.
    expect(r.utilisation).toBeCloseTo(0.495, 6)
  })

  it('an overloaded station builds a backlog', () => {
    const r = runStation({ interarrival: exponential(1), service: exponential(2), servers: 1, duration: 2_000, seed: 5 })
    expect(r.waitingAtEnd).toBeGreaterThan(500)
  })
})
