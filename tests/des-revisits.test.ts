import { describe, it, expect } from 'vitest'
import { constant, exponential, triangular } from '../src/simulation/des/distributions'
import { runNetwork, trafficRates, validateNetwork, type NetworkModel, type NetworkResult } from '../src/simulation/des/network'
import { revisitExpectations, revisitRoutes, revisitShare } from '../src/simulation/des/revisits'
import { replicate } from '../src/simulation/des/replications'
import { mmc } from '../src/simulation/des/queueing-theory'
import { AUTO_CLAIMS_PER_MINUTE, DAY } from './fixtures/reference-auto-pd'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'
import {
  DIARY_INTERVAL_DAYS, DIARY_TOUCH_MEAN, DIARY_TOUCHES, referenceAutoPdLifecycle,
} from './fixtures/reference-auto-pd-lifecycle'

function expectClose(sim: { mean: number; ci95: number }, theory: number, rel = 0.05): void {
  const tolerance = Math.max(3 * sim.ci95, rel * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

describe('revisitRoutes: building the loop', () => {
  const wait = constant(100)

  it('turns a mean number of touches into a revisit share', () => {
    expect(revisitShare(1)).toBe(0)
    expect(revisitShare(2)).toBe(50)
    expect(revisitShare(8)).toBe(87.5)
  })

  it('scales the onward routes and adds a return route with the wait', () => {
    const routes = revisitRoutes({
      stepId: 'case', meanVisits: 4, revisitWait: wait,
      onward: [{ to: 'pay', share: 90 }, { to: 'referral', share: 10 }],
    })
    expect(routes).toEqual([
      { to: 'pay', share: 22.5 },
      { to: 'referral', share: 2.5 },
      { to: 'case', share: 75, wait },
    ])
    expect(routes.reduce((s, r) => s + r.share, 0)).toBeCloseTo(100, 12)
  })

  it('one touch on average means no loop', () => {
    const onward = [{ to: 'pay', share: 100 }]
    expect(revisitRoutes({ stepId: 'case', meanVisits: 1, revisitWait: wait, onward })).toEqual(onward)
  })

  it('rejects bad inputs', () => {
    const onward = [{ to: 'pay', share: 100 }]
    expect(() => revisitRoutes({ stepId: 'case', meanVisits: 0.5, revisitWait: wait, onward })).toThrow(/>= 1/)
    expect(() => revisitRoutes({ stepId: 'case', meanVisits: Infinity, revisitWait: wait, onward })).toThrow(/>= 1/)
    expect(() => revisitRoutes({ stepId: 'case', meanVisits: 3, revisitWait: wait, onward: [] })).toThrow(/onward route/)
    expect(() => revisitRoutes({ stepId: 'case', meanVisits: 3, revisitWait: wait, onward: [{ to: 'pay', share: 90 }] }))
      .toThrow(/total 100%/)
    expect(() => revisitRoutes({ stepId: 'case', meanVisits: 3, revisitWait: wait, onward: [{ to: 'case', share: 100 }] }))
      .toThrow(/same step/)
  })

  it('produces a model the engine accepts', () => {
    const model: NetworkModel = {
      sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 'case', share: 100 }] }],
      steps: [{
        id: 'case', servers: 1, service: exponential(1),
        routes: revisitRoutes({ stepId: 'case', meanVisits: 5, revisitWait: wait, onward: [{ to: 'done', share: 100 }] }),
      }],
      exits: ['done'],
      defaultShrinkage: NO_SHRINKAGE,
    }
    expect(validateNetwork(model)).toEqual([])
  })

  it('expectations: touch time, wait time and the touch-count distribution', () => {
    const e = revisitExpectations(8, 40, 11 * DAY)
    expect(e.touchMinutesPerItem).toBe(320)
    expect(e.waitMinutesPerItem).toBe(7 * 11 * DAY)
    expect(e.probAtMostVisits(0)).toBe(0)
    expect(e.probAtMostVisits(1)).toBeCloseTo(1 / 8, 12)
    // Geometric: about 45% of items have 5 touches or fewer when the mean is 8.
    expect(e.probAtMostVisits(5)).toBeCloseTo(1 - (7 / 8) ** 5, 12)
  })
})

describe('revisit loop: queueing benchmarks', () => {
  // One step with c workers and exponential touches; revisits wait outside the queue
  // (infinite-server delay). By Jackson/BCMP the step behaves as M/M/c at the total
  // touch rate λ·N, whatever the wait distribution.
  const lambda = 1 / 4
  const N = 5
  const touch = 2.5
  const servers = 4 // offered load λ·N·touch = 3.125 → 78% busy
  const meanWait = 60
  const build = (waitSampler = triangular(20, 50, 110)): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 'case', share: 100 }] }],
    steps: [{
      id: 'case', servers, service: exponential(touch),
      routes: revisitRoutes({ stepId: 'case', meanVisits: N, revisitWait: waitSampler, onward: [{ to: 'done', share: 100 }] }),
    }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  })

  it('traffic equations give N touches per item', () => {
    expect(trafficRates(build(), { in: 1 / lambda }).case).toBeCloseTo(lambda * N, 12)
  })

  it('touches per item, utilisation, queue wait and end-to-end time match theory', () => {
    const theory = mmc(servers, lambda * N, 1 / touch)
    const sim = replicate((seed) => {
      const r = runNetwork(build(), { duration: 60_000, warmup: 5_000, seed })
      return {
        touchesPerItem: r.steps.case.arrived / r.arrived,
        utilisation: r.steps.case.utilisation,
        wait: r.steps.case.meanWait,
        endToEnd: r.meanTimeInNetwork,
        revisitsAsRework: r.meanReworkPerItem,
      }
    }, 20)
    expectClose(sim.touchesPerItem, N, 0.02)
    expectClose(sim.utilisation, theory.utilisation)
    expectClose(sim.wait, theory.meanWait)
    // Little / renewal: N × (queue wait + touch) + (N − 1) × revisit wait.
    expectClose(sim.endToEnd, N * (theory.meanWait + touch) + (N - 1) * meanWait)
    // A revisit is planned work, not rework.
    expect(sim.revisitsAsRework.mean).toBe(0)
  })

  it('the wait shape does not change the step (insensitivity), only the timing', () => {
    const theory = mmc(servers, lambda * N, 1 / touch)
    const sim = replicate((seed) => {
      const r = runNetwork(build(constant(meanWait)), { duration: 60_000, warmup: 5_000, seed })
      return { utilisation: r.steps.case.utilisation, wait: r.steps.case.meanWait }
    }, 20)
    expectClose(sim.utilisation, theory.utilisation)
    expectClose(sim.wait, theory.meanWait)
  })

  it('conserves work and is deterministic per seed', () => {
    const cfg = { duration: 20_000, seed: 7 }
    const a = runNetwork(build(), cfg)
    const b = runNetwork(build(), cfg)
    expect(a).toEqual(b)
    expect(a.arrived).toBe(a.exited.done + a.workInProgressAtEnd)
    expect(a.waitingExternallyAtEnd).toBeGreaterThan(0)
  })
})

describe('reference Auto PD: handling as diary touches (v0.2, synthetic)', () => {
  // About 80,000 claims a year; 95% reach handling (5% leave at triage for SIU).
  // 8 touches × 40 min average on 50 handlers, a diary follow-up every 11 days.
  // Long-tailed cases take more than a year to reach steady state from an empty
  // start, hence the 500-day warm-up (see the cold-start test below).
  const toHandling = AUTO_CLAIMS_PER_MINUTE * 0.95
  const gaps = (DIARY_TOUCHES - 1) * DIARY_INTERVAL_DAYS * DAY
  const cache = new Map<string, NetworkResult>()
  const run = (seed: number, duration = 900, warmup = 500): NetworkResult => {
    const key = `${seed}/${duration}/${warmup}`
    if (!cache.has(key)) {
      cache.set(key, runNetwork(referenceAutoPdLifecycle({ nigoWaitShare: 0 }), {
        duration: duration * DAY, warmup: warmup * DAY, seed,
      }))
    }
    return cache.get(key)!
  }

  it('handling workload and utilisation match the touch-time total', () => {
    const sim = replicate((seed) => ({ utilisation: run(seed).steps.handling.utilisation }), 3)
    const busy = (toHandling * DIARY_TOUCHES * DIARY_TOUCH_MEAN) / 50
    expect(busy).toBeGreaterThan(0.9)
    expectClose(sim.utilisation, busy)
  }, 60_000)

  it('claims stay open for weeks and almost all open claims are waiting on a diary date', () => {
    const sim = replicate((seed) => {
      const r = run(seed)
      return { endToEnd: r.meanTimeInNetwork, open: r.workInProgressAtEnd, external: r.waitingExternallyAtEnd / r.workInProgressAtEnd }
    }, 3)
    // SIU referrals leave at triage within hours; handled claims spend ~7 gaps waiting.
    // Queueing at every step adds well under a day.
    expectClose(sim.endToEnd, 0.95 * gaps)
    expect(sim.external.mean).toBeGreaterThan(0.95)
    // Open inventory by Little's Law ≈ claims reaching handling per day × days open.
    expectClose(sim.open, toHandling * DAY * (gaps / DAY))
  }, 60_000)

  it('a short run from an empty start under-reads end-to-end time', () => {
    // Exits in days 200–400 miss the long tail of cases created before day 0.
    expect(run(1, 400, 200).meanTimeInNetwork).toBeLessThan(0.92 * 0.95 * gaps)
  }, 60_000)
})
