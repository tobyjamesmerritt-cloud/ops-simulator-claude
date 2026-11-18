import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import { nigoRoutes, runNetwork, validateNetwork, type NetworkModel, type QueueOrder } from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { mmc } from '../src/simulation/des/queueing-theory'
import {
  AUTO_CLAIMS_PER_MINUTE, CUSTOMER_DOCUMENT_WAIT_MEAN, DAY, referenceAutoPd,
} from './fixtures/reference-auto-pd'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

function expectClose(sim: { mean: number; ci95: number }, theory: number, rel = 0.05): void {
  const tolerance = Math.max(3 * sim.ci95, rel * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

const DURATION = 50_000
const WARMUP = 5_000
const REPS = 30

describe('nigoRoutes: wait-for-customer vs immediate callback split', () => {
  const wait = constant(100)

  it('defaults to 100% wait for the customer', () => {
    const routes = nigoRoutes({ to: 'fnol', share: 15, wait })
    expect(routes).toEqual([{ to: 'fnol', share: 15, rework: true, wait }])
  })

  it('splits the NIGO share and keeps the total', () => {
    const routes = nigoRoutes({ to: 'fnol', share: 15, waitShare: 70, wait })
    expect(routes).toEqual([
      { to: 'fnol', share: 10.5, rework: true, wait },
      { to: 'fnol', share: 4.5, rework: true },
    ])
  })

  it('0% wait is a plain immediate callback and needs no wait sampler', () => {
    expect(nigoRoutes({ to: 'fnol', share: 15, waitShare: 0 })).toEqual([{ to: 'fnol', share: 15, rework: true }])
  })

  it('rejects bad inputs', () => {
    expect(() => nigoRoutes({ to: 'fnol', share: 15 })).toThrow(/wait is required/)
    expect(() => nigoRoutes({ to: 'fnol', share: 120, wait })).toThrow(/share must be in/)
    expect(() => nigoRoutes({ to: 'fnol', share: 15, waitShare: -1, wait })).toThrow(/waitShare must be in/)
  })
})

describe('network: validation of waits and queue order', () => {
  const base = (): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(2), routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', servers: 1, service: exponential(1), routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  })

  it('rejects a wait on a source route or on a route to an exit', () => {
    const m = base()
    m.sources[0].routes[0].wait = constant(5)
    m.steps[0].routes[0].wait = constant(5)
    const msgs = validateNetwork(m).map((i) => i.message).join(' | ')
    expect(msgs).toMatch(/source route cannot have an external wait/)
    expect(msgs).toMatch(/external wait must go to a step/)
  })

  it('rejects an unknown queue order (e.g. from a hand-edited file)', () => {
    const m = base()
    m.steps[0].queueOrder = 'newest-first' as QueueOrder
    expect(validateNetwork(m).map((i) => i.message).join()).toMatch(/unknown queue order "newest-first"/)
  })
})

describe('network: external waits (benchmarks and invariants)', () => {
  // M/M/1 with 40% rework that first waits D minutes outside the step (an infinite-server
  // delay). The network stays product-form (BCMP), so the step is still M/M/1 at the
  // effective rate, and the end-to-end time adds D for every rework loop.
  const lambda = 0.3, p = 0.4, mu = 1, D = 20
  const model = (waitShare: number): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 's', share: 100 }] }],
    steps: [{
      id: 's', servers: 1, service: exponential(1 / mu), queueOrder: 'oldest-at-step',
      routes: [{ to: 'done', share: 60 }, ...nigoRoutes({ to: 's', share: 40, waitShare, wait: exponential(D) })],
    }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  })

  it('matches Jackson theory plus the delay, and Little\'s Law for items waiting outside', () => {
    const eff = mmc(1, lambda / (1 - p), mu)
    const loops = p / (1 - p)
    const sim = replicate((seed) => {
      const r = runNetwork(model(100), { duration: DURATION, warmup: WARMUP, seed })
      return {
        util: r.steps.s.utilisation, wait: r.steps.s.meanWait, W: r.meanTimeInNetwork,
        outside: r.waitingExternallyAtEnd, rework: r.meanReworkPerItem,
      }
    }, REPS)
    expectClose(sim.util, eff.utilisation)
    expectClose(sim.wait, eff.meanWait)
    expectClose(sim.rework, loops)
    expectClose(sim.W, (1 + loops) * eff.meanTimeInSystem + loops * D) // 3.33 + 13.33
    expectClose(sim.outside, lambda * loops * D) // 4 items outside on average
  })

  it('splits NIGO between waiting and callback in the configured proportion', () => {
    const sim = replicate((seed) => {
      const r = runNetwork(model(70), { duration: DURATION, warmup: WARMUP, seed })
      return { waitedShare: r.steps.s.arrivedAfterWait / r.steps.s.reworkArrived }
    }, 10)
    expectClose(sim.waitedShare, 0.7)
  })

  it('conserves work: arrived = exited + in steps + waiting outside', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = runNetwork(model(100), { duration: 3_000, seed })
      const out = Object.values(r.exited).reduce((a, b) => a + b, 0)
      const inSteps = Object.values(r.steps).reduce((a, s) => a + s.waitingAtEnd + s.inServiceAtEnd, 0)
      expect(r.arrived).toBe(out + r.workInProgressAtEnd)
      expect(r.workInProgressAtEnd).toBe(inSteps + r.waitingExternallyAtEnd)
      for (const s of Object.values(r.steps)) expect(s.arrived).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd)
    }
  })

  it('is deterministic for a given seed', () => {
    expect(runNetwork(model(70), { duration: 5_000, seed: 11 })).toEqual(runNetwork(model(70), { duration: 5_000, seed: 11 }))
  })
})

describe('network: oldest-claim queue order', () => {
  it('does not change mean waits or utilisation in a tandem M/M/3 -> M/M/1 (order is work-conserving)', () => {
    const lambda = 0.5
    const build = (queueOrder: QueueOrder): NetworkModel => ({
      sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 'a', share: 100 }] }],
      steps: [
        { id: 'a', servers: 3, service: exponential(4.8), queueOrder, routes: [{ to: 'b', share: 100 }] },
        { id: 'b', servers: 1, service: exponential(1.5), queueOrder, routes: [{ to: 'done', share: 100 }] },
      ],
      exits: ['done'],
      defaultShrinkage: NO_SHRINKAGE,
    })
    const ta = mmc(3, lambda, 1 / 4.8)
    const tb = mmc(1, lambda, 1 / 1.5)
    for (const order of ['oldest-first', 'oldest-at-step'] as const) {
      const sim = replicate((seed) => {
        const r = runNetwork(build(order), { duration: DURATION, warmup: WARMUP, seed })
        return { waitA: r.steps.a.meanWait, waitB: r.steps.b.meanWait, utilB: r.steps.b.utilisation }
      }, REPS)
      expectClose(sim.waitA, ta.meanWait)
      expectClose(sim.waitB, tb.meanWait)
      expectClose(sim.utilB, tb.utilisation)
    }
  })

  it('lets claims returning from a customer wait go ahead of newer claims', () => {
    const build = (queueOrder: QueueOrder): NetworkModel => ({
      sources: [{ id: 'in', interarrival: exponential(1 / 0.6), routes: [{ to: 's', share: 100 }] }],
      steps: [{
        id: 's', servers: 1, service: exponential(1), queueOrder,
        routes: [{ to: 'done', share: 70 }, ...nigoRoutes({ to: 's', share: 30, wait: exponential(30) })],
      }],
      exits: ['done'],
      defaultShrinkage: NO_SHRINKAGE,
    })
    const run = (q: QueueOrder) => runNetwork(build(q), { duration: DURATION, warmup: WARMUP, seed: 5 }).steps.s
    const byClaim = run('oldest-first')
    const byStep = run('oldest-at-step')
    expect(byClaim.meanWaitRework).toBeLessThan(0.5 * byStep.meanWaitRework)
    expect(byClaim.meanWaitFirstPass).toBeGreaterThan(byStep.meanWaitFirstPass)
  })
})

describe('reference Auto PD v1 with PO defaults (60% auto-assign, NIGO waits for the customer)', () => {
  const model = referenceAutoPd()
  const run = (seed: number, m = model) => runNetwork(m, { duration: 150 * DAY, warmup: 30 * DAY, seed })

  it('sends 40% of triaged, non-SIU claims through assignment', () => {
    const sim = replicate((seed) => {
      const r = run(seed)
      return { viaAssignment: r.steps.assignment.arrived / (r.steps.triage.completed * 0.95) }
    }, 10)
    expectClose(sim.viaAssignment, 0.4)
  })

  it('every NIGO claim waits for documents, adding about 9 days per loop to end-to-end time', () => {
    const loops = 0.15 / 0.85
    const sim = replicate((seed) => {
      const waiting = run(seed)
      const callback = run(seed, referenceAutoPd({ nigoWaitShare: 0 }))
      return {
        allWaited: waiting.steps.fnol.arrivedAfterWait / waiting.steps.fnol.reworkArrived,
        rework: waiting.meanReworkPerItem,
        addedDays: (waiting.meanTimeInNetwork - callback.meanTimeInNetwork) / DAY,
        outside: waiting.waitingExternallyAtEnd,
      }
    }, 10)
    expect(sim.allWaited.mean).toBe(1)
    expectClose(sim.rework, loops)
    expectClose(sim.addedDays, (loops * CUSTOMER_DOCUMENT_WAIT_MEAN) / DAY, 0.1) // ≈ 1.6 days
    // Little's Law: claims waiting for documents ≈ NIGO rate × mean wait ≈ 239.
    expectClose(sim.outside, (AUTO_CLAIMS_PER_MINUTE / 0.85) * 0.15 * CUSTOMER_DOCUMENT_WAIT_MEAN, 0.1)
  })
})
