import { describe, it, expect } from 'vitest'
import { constant, exponential, type Sampler } from '../src/simulation/des/distributions'
import {
  meanChildCount, optionalChild, runNetwork, trafficRates, validateNetwork,
  type JoinRule, type NetworkModel, type NetworkResult, type SpawnConfig,
} from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { AUTO_CLAIMS_PER_MINUTE, DAY, EXPOSURE_SHARE, MEAN_EXPOSURE_TOUCH, REPAIR_WAIT_MEAN, referenceAutoPd } from './fixtures/reference-auto-pd'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

function expectClose(sim: { mean: number; ci95: number }, theory: number, rel = 0.05): void {
  const tolerance = Math.max(3 * sim.ci95, rel * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

/** One arrival at t = 1, then none for the rest of the run. */
function singleArrival(): Sampler {
  let first = true
  return () => {
    if (!first) return 1e12
    first = false
    return 1
  }
}

/** Checks arrived + spawned = exited + children exited + open, and the spawn sub-totals. */
function expectConserved(r: NetworkResult): void {
  const sp = r.spawn!
  const exited = Object.values(r.exited).reduce((a, b) => a + b, 0)
  const childExited = Object.values(sp.childrenExited).reduce((a, b) => a + b, 0)
  expect(r.arrived + sp.spawned).toBe(exited + childExited + r.workInProgressAtEnd)
  expect(sp.childrenOpenAtEnd).toBe(sp.spawned - childExited)
  expect(sp.parentsWaitingAtEnd).toBeLessThanOrEqual(r.workInProgressAtEnd)
}

/**
 * Exact-timing model. Parent at a (10 min), then spawns 2 children at b (1 worker,
 * 5 min each) and 1 child at c (1 worker, 30 min). Children finish at 16, 21 and 41.
 */
function exactModel(spawn: Partial<SpawnConfig> = {}, parentWait?: Sampler): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival: singleArrival(), routes: [{ to: 'a', share: 100 }] }],
    steps: [
      {
        id: 'a', servers: 1, service: constant(10),
        routes: [{
          to: 'done', share: 100, ...(parentWait ? { wait: parentWait } : {}),
          spawn: { children: [{ to: 'b', count: 2 }, { to: 'c' }], ...spawn },
        }],
      },
      { id: 'b', servers: 1, service: constant(5), routes: [{ to: 'child-done', share: 100 }] },
      { id: 'c', servers: 1, service: constant(30), routes: [{ to: 'child-done', share: 100 }] },
    ],
    exits: ['done', 'child-done'],
    defaultShrinkage: NO_SHRINKAGE,
  }
}

describe('spawn and join: validation', () => {
  it('accepts a valid spawn', () => {
    expect(validateNetwork(exactModel())).toEqual([])
    expect(validateNetwork(exactModel({ join: 'any' }))).toEqual([])
    expect(validateNetwork(exactModel({ join: { atLeast: 2 } }))).toEqual([])
  })

  it('rejects bad children, counts and join rules, with the setting named', () => {
    const bad = (spawn: SpawnConfig): string => {
      const m = exactModel()
      m.steps[0].routes[0].spawn = spawn
      return validateNetwork(m).map((i) => `${i.path}: ${i.message}`).join(' | ')
    }
    expect(bad({ children: [] })).toMatch(/spawn\.children: at least one child/)
    expect(bad({ children: [{ to: 'nowhere' }] })).toMatch(/children\[0\]: unknown target "nowhere"/)
    expect(bad({ children: [{ to: 'b', count: 1.5 }] })).toMatch(/children\[0\]\.count: count must be a whole number/)
    expect(bad({ children: [{ to: 'b', count: -1 }] })).toMatch(/whole number >= 0/)
    expect(bad({ children: [{ to: 'b', count: [{ count: 1, share: 40 }, { count: 0, share: 50 }] }] }))
      .toMatch(/count shares must total 100% \(got 90%\)/)
    expect(bad({ children: [{ to: 'b', count: [] }] })).toMatch(/non-empty list/)
    expect(bad({ children: [{ to: 'b' }], join: { atLeast: 0 } })).toMatch(/spawn\.join: join must be/)
    expect(bad({ children: [{ to: 'b' }], join: 'most' as unknown as JoinRule })).toMatch(/join must be/)
  })

  it('rejects a spawn on a source route', () => {
    const m = exactModel()
    m.sources[0].routes[0].spawn = { children: [{ to: 'b' }] }
    expect(validateNetwork(m).map((i) => i.message).join()).toMatch(/source route cannot spawn/)
    expect(() => runNetwork(m, { duration: 100, seed: 1 })).toThrow(/cannot spawn/)
  })

  it('optionalChild builds a one-or-none count and checks its chance', () => {
    expect(optionalChild({ to: 'b' }, 40)).toEqual({ to: 'b', count: [{ count: 1, share: 40 }, { count: 0, share: 60 }] })
    expect(meanChildCount(optionalChild({ to: 'b' }, 40))).toBeCloseTo(0.4, 12)
    expect(meanChildCount({ to: 'b' })).toBe(1)
    expect(() => optionalChild({ to: 'b' }, 101)).toThrow(/chance/)
  })
})

describe('spawn and join: exact timing', () => {
  const run = (m: NetworkModel): NetworkResult => runNetwork(m, { duration: 1000, seed: 1 })

  it('join all: the parent carries on when the last child is done', () => {
    const r = run(exactModel())
    expect(r.exited.done).toBe(1)
    expect(r.meanTimeInNetwork).toBe(40) // arrived at 1, last child done at 41
    expect(r.spawn).toMatchObject({
      spawned: 3, childrenExited: { done: 0, 'child-done': 3 }, childrenOpenAtEnd: 0,
      joined: 1, parentsWaitingAtEnd: 0, meanJoinWait: 30, finishedAfterJoin: 0,
    })
    expect(r.spawn!.meanChildTime).toBe((5 + 10 + 30) / 3)
    // Children are counted at their own steps, not in the parent's exits.
    expect(r.steps.b.completed).toBe(2)
    expect(r.workInProgressAtEnd).toBe(0)
    expectConserved(r)
  })

  it('join any: the first child releases the parent; the others still finish', () => {
    const r = run(exactModel({ join: 'any' }))
    expect(r.meanTimeInNetwork).toBe(15)
    expect(r.spawn).toMatchObject({ joined: 1, meanJoinWait: 5, finishedAfterJoin: 2, childrenOpenAtEnd: 0 })
    expectConserved(r)
  })

  it('join at least N: waits for the Nth child; N above the number of children means all', () => {
    expect(run(exactModel({ join: { atLeast: 2 } })).meanTimeInNetwork).toBe(20)
    expect(run(exactModel({ join: { atLeast: 5 } })).meanTimeInNetwork).toBe(40)
  })

  it('the route wait happens after the join', () => {
    const m = exactModel({}, constant(100))
    m.steps[0].routes[0].to = 'z'
    m.steps.push({ id: 'z', servers: 1, service: constant(0), routes: [{ to: 'done', share: 100 }] })
    expect(run(m).meanTimeInNetwork).toBe(140) // join at 41, back from the wait at 141
  })

  it('a child done by others (exit with a wait) uses no staff', () => {
    const m = exactModel({ children: [{ to: 'b' }, { to: 'child-done', wait: constant(50) }] })
    const r = run(m)
    expect(r.meanTimeInNetwork).toBe(60) // children start at 11; vendor done at 61
    expect(r.steps.c.arrived).toBe(0)
    expect(r.spawn!.spawned).toBe(2)
  })

  it('no children drawn: the parent carries on at once', () => {
    const r = run(exactModel({ children: [{ to: 'b', count: 0 }, optionalChild({ to: 'c' }, 0)] }))
    expect(r.meanTimeInNetwork).toBe(10)
    expect(r.spawn).toMatchObject({ spawned: 0, joined: 0 })
    expect(r.spawn!.meanJoinWait).toBeNaN()
  })

  it('children can spawn children: the parent waits for the whole tree', () => {
    const m = exactModel({ children: [{ to: 'b' }] })
    m.steps[1].routes = [{ to: 'child-done', share: 100, spawn: { children: [{ to: 'c' }] } }]
    const r = run(m)
    // a 1-11, child at b 11-16, grandchild at c 16-46, child and parent done at 46.
    expect(r.meanTimeInNetwork).toBe(45)
    expect(r.spawn).toMatchObject({ spawned: 2, joined: 2, childrenExited: { 'child-done': 2 } })
  })

  it('a child from an earlier join never counts towards a later one', () => {
    // a: spawn b and c, join any -> a2: spawn b, join all -> done.
    // a 1-11; b 11-16 releases the parent; a2 16-26; new b 26-31. The old c child
    // finishes at 29 while the parent waits at the second join; it must not release it.
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: singleArrival(), routes: [{ to: 'a', share: 100 }] }],
      steps: [
        { id: 'a', servers: 1, service: constant(10), routes: [{ to: 'a2', share: 100, spawn: { children: [{ to: 'b' }, { to: 'c' }], join: 'any' } }] },
        { id: 'a2', servers: 1, service: constant(10), routes: [{ to: 'done', share: 100, spawn: { children: [{ to: 'b' }] } }] },
        { id: 'b', servers: 1, service: constant(5), routes: [{ to: 'child-done', share: 100 }] },
        { id: 'c', servers: 1, service: constant(18), routes: [{ to: 'child-done', share: 100 }] },
      ],
      exits: ['done', 'child-done'],
      defaultShrinkage: NO_SHRINKAGE,
    }
    const r = run(m)
    expect(r.meanTimeInNetwork).toBe(30)
    expect(r.spawn).toMatchObject({ spawned: 3, joined: 2, finishedAfterJoin: 1 })
  })

  it('parents waiting at the end are open work', () => {
    const r = runNetwork(exactModel(), { duration: 30, seed: 1 })
    expect(r.spawn).toMatchObject({ parentsWaitingAtEnd: 1, childrenOpenAtEnd: 1 })
    expect(r.workInProgressAtEnd).toBe(2) // parent + the c child in service
    expectConserved(r)
  })
})

describe('spawn and join: random runs', () => {
  const lambda = 0.5
  const counts = [{ count: 1, share: 50 }, { count: 2, share: 30 }, { count: 3, share: 20 }] // mean 1.7
  const model = (): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 'a', share: 100 }] }],
    steps: [
      { id: 'a', servers: 1, service: exponential(1.2), routes: [{ to: 'done', share: 90, spawn: { children: [{ to: 'b', count: counts }] } }, { to: 'a', share: 10, rework: true }] },
      { id: 'b', servers: 3, service: exponential(2), routes: [{ to: 'child-done', share: 100 }] },
    ],
    exits: ['done', 'child-done'],
    defaultShrinkage: NO_SHRINKAGE,
  })
  const DURATION = 50_000
  const WARMUP = 5_000

  it('work is conserved, with warm-up and open work at the end', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const r = runNetwork(model(), { duration: DURATION, warmup: WARMUP, seed })
      expectConserved(r)
      expect(r.spawn!.spawned).toBeGreaterThan(0)
    }
  })

  it('children per parent and child-step load match the traffic equations', () => {
    const rates = trafficRates(model(), { in: 1 / lambda })
    // a sees 0.5 / 0.9 visits a minute; 90% of visits spawn 1.7 children on average.
    expect(rates.b).toBeCloseTo(lambda * 1.7, 12)
    const sim = replicate((seed) => {
      const r = runNetwork(model(), { duration: DURATION, warmup: WARMUP, seed })
      return { perParent: r.spawn!.spawned / (r.spawn!.joined + r.spawn!.parentsWaitingAtEnd), util: r.steps.b.utilisation }
    }, 20, 7)
    expectClose(sim.perParent, 1.7, 0.02)
    expectClose(sim.util, (rates.b * 2) / 3, 0.03)
  })

  it('join waits match theory for children done by others', () => {
    // Three children each wait Exp(mean 60) with no staff. Join all waits for the
    // maximum: 60 * (1 + 1/2 + 1/3) = 110. Join any waits for the minimum: 60 / 3 = 20.
    const m = (join: JoinRule): NetworkModel => ({
      sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 'a', share: 100 }] }],
      steps: [{ id: 'a', servers: 50, service: constant(1), routes: [{ to: 'done', share: 100, spawn: { children: [{ to: 'vendor', count: 3, wait: exponential(60) }], join } }] }],
      exits: ['done', 'vendor'],
      defaultShrinkage: NO_SHRINKAGE,
    })
    for (const [join, theory] of [['all', 110], ['any', 20], [{ atLeast: 2 }, 60 * (1 / 3 + 1 / 2)]] as const) {
      const sim = replicate((seed) => ({ w: runNetwork(m(join), { duration: 100_000, warmup: 1_000, seed }).spawn!.meanJoinWait }), 10)
      expectClose(sim.w, theory, 0.03)
    }
  })

  it('same seed gives identical results; a different seed differs', () => {
    const a = runNetwork(model(), { duration: 20_000, seed: 42, bucketMinutes: 1440 })
    const b = runNetwork(model(), { duration: 20_000, seed: 42, bucketMinutes: 1440 })
    const c = runNetwork(model(), { duration: 20_000, seed: 43, bucketMinutes: 1440 })
    expect(a).toEqual(b)
    expect(c.spawn!.spawned).not.toBe(a.spawn!.spawned)
  })

  it('the timeline adds up to the totals and counts waiting parents as open', () => {
    const r = runNetwork(model(), { duration: 20_000, seed: 3, bucketMinutes: 1440 })
    const ch = r.timeline!.children!
    const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)
    expect(sum(ch.spawned)).toBe(r.spawn!.spawned)
    expect(sum(ch.exited)).toBe(r.spawn!.spawned - r.spawn!.childrenOpenAtEnd)
    expect(ch.waitingForChildrenAtEnd[ch.waitingForChildrenAtEnd.length - 1]).toBe(r.spawn!.parentsWaitingAtEnd)
    expect(r.timeline!.openAtEnd[r.timeline!.openAtEnd.length - 1]).toBe(r.workInProgressAtEnd)
  })

  it('models without a spawn report no spawn results', () => {
    const m = model()
    m.steps[0].routes[0] = { to: 'done', share: 90 }
    const r = runNetwork(m, { duration: 5_000, seed: 1, bucketMinutes: 1440 })
    expect(r.spawn).toBeUndefined()
    expect(r.timeline!.children).toBeUndefined()
  })
})

describe('spawn and join: reference Auto PD with exposures (synthetic)', () => {
  it('each claim waits for its exposures, then goes to payment', () => {
    const model = referenceAutoPd({ exposures: true })
    const rates = trafficRates(model, { channels: 1 / AUTO_CLAIMS_PER_MINUTE })
    const claimsToHandling = rates.payment
    expect(rates.handling).toBeCloseTo(claimsToHandling, 12)
    expect(rates['ab-handling']).toBeCloseTo(claimsToHandling * EXPOSURE_SHARE.ab / 100, 12)
    expect(rates['bi-handling']).toBeCloseTo(claimsToHandling * EXPOSURE_SHARE.bi / 100, 12)

    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 150 * DAY, warmup: 60 * DAY, seed })
      expectConserved(r)
      return {
        perClaim: r.spawn!.spawned / (r.spawn!.joined + r.spawn!.parentsWaitingAtEnd),
        abUtil: r.steps['ab-handling'].utilisation,
        joinWaitDays: r.spawn!.meanJoinWait / DAY,
        e2eDays: r.meanTimeInNetwork / DAY,
      }
    }, 5)
    const expectedPerClaim = (EXPOSURE_SHARE.pd + EXPOSURE_SHARE.rental + EXPOSURE_SHARE.ab + EXPOSURE_SHARE.bi) / 100
    expectClose(sim.perClaim, expectedPerClaim, 0.02)
    expectClose(sim.abUtil, (rates['ab-handling'] * MEAN_EXPOSURE_TOUCH.ab) / 22, 0.05)
    // 40% of claims wait for a rental that lasts the repair (mean 17 days), so the mean
    // join wait is at least 40% of that.
    expect(sim.joinWaitDays.mean).toBeGreaterThan((0.4 * REPAIR_WAIT_MEAN) / DAY)
  })

  it('is off by default, so earlier results do not change', () => {
    const a = runNetwork(referenceAutoPd(), { duration: 10 * DAY, seed: 5 })
    const b = runNetwork(referenceAutoPd({ exposures: false }), { duration: 10 * DAY, seed: 5 })
    expect(a).toEqual(b)
    expect(a.spawn).toBeUndefined()
  })
})
