/**
 * Starting inventory (PRD §3 "starting state"): work already open at time 0, by step
 * and age, either in a step's queue or in an external wait.
 */
import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import { createRng } from '../src/simulation/des/rng'
import { summarise } from '../src/simulation/des/replications'
import { mmc } from '../src/simulation/des/queueing-theory'
import { runNetwork, validateNetwork, type NetworkModel, type NetworkResult, type QueueOrder, type StartingInventory } from '../src/simulation/des/network'
import { DAY, MEAN_TOUCH, referenceAutoPd } from './fixtures/reference-auto-pd'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

/** No new work during the run: one arrival far beyond any run length used here. */
const NEVER = constant(1e12)

function single(opts: {
  inventory?: StartingInventory[]
  interarrival?: ReturnType<typeof constant>
  servers?: number
  service?: number
  queueOrder?: QueueOrder
}): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival: opts.interarrival ?? NEVER, routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', servers: opts.servers ?? 1, service: constant(opts.service ?? 10), queueOrder: opts.queueOrder, routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
    ...(opts.inventory ? { startingInventory: opts.inventory } : {}),
  }
}

/** arrived + placed = exited + open, for the network and for every step. */
function expectConserved(r: NetworkResult): void {
  const exited = Object.values(r.exited).reduce((a, b) => a + b, 0)
  expect(r.arrived + (r.startingInventory?.placed ?? 0)).toBe(exited + r.workInProgressAtEnd)
  for (const s of Object.values(r.steps)) {
    expect(s.arrived + s.startingQueue).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd)
  }
}

describe('starting inventory: validation', () => {
  it('names the bad setting', () => {
    const m = single({
      inventory: [
        { at: 'nowhere', count: 1 },
        { at: 's', count: -1 },
        { at: 's', count: 2.5 },
        { at: 'done', count: 1 },
        { at: 's', count: 1, age: 5 as never, waitRemaining: 'x' as never },
      ],
    })
    const issues = validateNetwork(m)
    const text = issues.map((i) => `${i.path}: ${i.message}`).join(' | ')
    expect(text).toMatch(/startingInventory\[0\]\.at: unknown step "nowhere"/)
    expect(text).toMatch(/startingInventory\[1\]\.count: count must be a whole number/)
    expect(text).toMatch(/startingInventory\[2\]\.count/)
    expect(text).toMatch(/startingInventory\[3\]\.at: unknown step "done"/)
    expect(text).toMatch(/startingInventory\[4\]\.age: age must be a sampler/)
    expect(text).toMatch(/startingInventory\[4\]\.waitRemaining: waitRemaining must be a sampler/)
    expect(() => runNetwork(m, { duration: 10, seed: 1 })).toThrow(/invalid network/)
  })

  it('rejects a negative age or remaining wait at run time instead of using it', () => {
    expect(() => runNetwork(single({ inventory: [{ at: 's', count: 1, age: () => -1 }] }), { duration: 10, seed: 1 }))
      .toThrow(/age must be a finite number >= 0/)
    expect(() => runNetwork(single({ inventory: [{ at: 's', count: 1, waitRemaining: () => NaN }] }), { duration: 10, seed: 1 }))
      .toThrow(/waitRemaining must be a finite number >= 0/)
  })
})

describe('starting inventory: exact timing (fixed times)', () => {
  it('items in the queue at time 0 are worked in turn; ages count only in their own end-to-end time', () => {
    const r = runNetwork(single({ inventory: [{ at: 's', count: 3, age: constant(100) }] }), { duration: 100, seed: 1 })
    expect(r.steps.s.startingQueue).toBe(3)
    expect(r.steps.s.arrived).toBe(0)
    expect(r.steps.s.completed).toBe(3)
    expect(r.exited.done).toBe(3)
    expect(r.arrived).toBe(0)
    // Exits at 10, 20, 30.
    expect(r.startingInventory).toEqual({ placed: 3, exited: 3, openAtEnd: 0, meanTimeToExit: 20, meanTimeInNetwork: 120 })
    // New-work figures are not mixed with starting inventory.
    expect(r.meanTimeInNetwork).toBe(0)
    expect(r.steps.s.meanWait).toBe(10) // waits 0, 10, 20, measured from time 0
    expectConserved(r)
  })

  it('free workers start on starting inventory at time 0', () => {
    const r = runNetwork(single({ servers: 2, inventory: [{ at: 's', count: 3 }] }), { duration: 15, seed: 1 })
    // Two start at 0 and finish at 10; the third starts at 10 and is in service at 15.
    expect(r.steps.s.completed).toBe(2)
    expect(r.steps.s.inServiceAtEnd).toBe(1)
    expect(r.startingInventory?.openAtEnd).toBe(1)
    expect(r.workInProgressAtEnd).toBe(1)
    expectConserved(r)
  })

  it('items in an external wait arrive at the step when the wait ends', () => {
    const m = single({ inventory: [{ at: 's', count: 2, waitRemaining: constant(50) }] })
    const early = runNetwork(m, { duration: 40, seed: 1 })
    expect(early.waitingExternallyAtEnd).toBe(2)
    expect(early.workInProgressAtEnd).toBe(2)
    expect(early.steps.s.arrived).toBe(0)
    expectConserved(early)

    const late = runNetwork(m, { duration: 100, seed: 1 })
    expect(late.steps.s.arrived).toBe(2)
    expect(late.steps.s.arrivedAfterWait).toBe(2)
    expect(late.steps.s.startingQueue).toBe(0)
    expect(late.startingInventory?.meanTimeToExit).toBe(65) // 60 and 70
    expectConserved(late)
  })

  it('work on a closed roster waits for the first shift', () => {
    const m: NetworkModel = {
      ...single({ inventory: [{ at: 's', count: 2 }] }),
      steps: [{
        id: 's', service: constant(10), routes: [{ to: 'done', share: 100 }],
        shifts: [{ name: 'Day', start: '09:00', end: '17:00', days: ['mon'], headcount: 1 }],
      }],
    }
    const r = runNetwork(m, { duration: DAY, seed: 1 })
    expect(r.startingInventory?.meanTimeToExit).toBe(9 * 60 + 15) // 09:10 and 09:20
  })

  it('age sets queue order: an old item coming back from a wait goes ahead of newer work', () => {
    // New work every minute from t=1; one worker, 10 minutes each. The starting item is
    // 1,000 minutes old and rejoins the queue at t=5, behind four newer items.
    const inventory: StartingInventory[] = [{ at: 's', count: 1, age: constant(1000), waitRemaining: constant(5) }]
    const run = (queueOrder: QueueOrder) =>
      runNetwork(single({ interarrival: constant(1), inventory, queueOrder }), { duration: 200, seed: 1 }).startingInventory
    // Oldest first: served next, 11-21.
    expect(run('oldest-first')?.meanTimeToExit).toBe(21)
    expect(run('oldest-first')?.meanTimeInNetwork).toBe(1021)
    // First come, first served at the step: behind the items that joined at 2, 3 and 4.
    expect(run('oldest-at-step')?.meanTimeToExit).toBeGreaterThanOrEqual(51)
  })
})

describe('starting inventory: random models', () => {
  const tandem = (inventory?: StartingInventory[]): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(2), routes: [{ to: 'a', share: 100 }] }],
    steps: [
      { id: 'a', servers: 1, service: exponential(1.5), routes: [{ to: 'b', share: 90 }, { to: 'a', share: 10, rework: true, wait: exponential(30) }] },
      { id: 'b', servers: 2, service: exponential(3), routes: [{ to: 'done', share: 100 }] },
    ],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
    ...(inventory ? { startingInventory: inventory } : {}),
  })
  const inventory: StartingInventory[] = [
    { at: 'a', count: 40, age: exponential(500) },
    { at: 'b', count: 25, age: exponential(200) },
    { at: 'a', count: 15, age: exponential(800), waitRemaining: exponential(60) },
  ]

  it('conserves work and repeats exactly with the same seed', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const cfg = { duration: 2_000, warmup: 100, seed, bucketMinutes: 500 }
      const r = runNetwork(tandem(inventory), cfg)
      expectConserved(r)
      expect(r.startingInventory?.placed).toBe(80)
      expect(r.timeline?.openAtEnd[r.timeline.openAtEnd.length - 1]).toBe(r.workInProgressAtEnd)
      expect(runNetwork(tandem(inventory), cfg)).toEqual(r)
    }
  })

  it('leaves models without starting inventory unchanged (empty list or zero counts)', () => {
    const cfg = { duration: 5_000, seed: 7, bucketMinutes: 1_000 }
    const base = runNetwork(tandem(), cfg)
    expect(base.startingInventory).toBeUndefined()
    const { startingInventory: _a, ...empty } = runNetwork(tandem([]), cfg)
    const { startingInventory: zeroInv, ...zero } = runNetwork(tandem([{ at: 'a', count: 0, age: exponential(5) }]), cfg)
    expect(empty).toEqual(base)
    expect(zero).toEqual(base)
    expect(zeroInv).toEqual({ placed: 0, exited: 0, openAtEnd: 0, meanTimeToExit: 0, meanTimeInNetwork: 0 })
  })

  it('ages do not shift the arrival and handle-time draws', () => {
    const cfg = { duration: 3_000, seed: 3 }
    const young = runNetwork(tandem([{ at: 'b', count: 20, age: constant(1) }]), cfg)
    const old = runNetwork(tandem([{ at: 'b', count: 20, age: exponential(10_000) }]), cfg)
    expect(old.arrived).toBe(young.arrived)
    expect(old.exited).toEqual(young.exited)
    expect(old.steps).toEqual(young.steps)
  })
})

describe('starting inventory: removes start-up bias (queueing theory)', () => {
  // M/M/1 at 90% busy: L = 9 in the long run. A short run that starts empty reads far
  // too low. Starting each run from a random count drawn from the long-run (geometric)
  // distribution makes even a 50-minute run unbiased, with no warm-up.
  const lambda = 0.9
  const theory = mmc(1, lambda, 1)
  const model = (count: number): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', servers: 1, service: exponential(1), routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
    startingInventory: [{ at: 's', count }],
  })
  const REPS = 2_000
  const meanL = (countFor: (seed: number) => number) =>
    summarise(Array.from({ length: REPS }, (_, i) => runNetwork(model(countFor(i + 1)), { duration: 50, seed: i + 1 }).steps.s.meanNumberInSystem))

  it('an empty start reads low; a long-run start matches L', () => {
    const empty = meanL(() => 0)
    expect(empty.mean).toBeLessThan(0.5 * theory.meanNumberInSystem)
    const pick = createRng(99)
    // P(N = n) = (1 - ρ) ρ^n
    const geometric = (): number => Math.floor(Math.log(1 - pick.next()) / Math.log(lambda))
    const steady = meanL(() => geometric())
    expect(Math.abs(steady.mean - theory.meanNumberInSystem)).toBeLessThanOrEqual(Math.max(3 * steady.ci95, 0.05 * theory.meanNumberInSystem))
  })
})

describe('reference Auto PD (synthetic): a handling backlog at the start', () => {
  // 3,000 claims waiting for handling at time 0, 50 handlers around the clock.
  // While the backlog lasts, handling is 100% busy and finishes 50 × 1440 / 300 = 240 a day.
  const DAYS = 30
  const capacityPerDay = (50 * DAY) / MEAN_TOUCH.handling

  it('handlers stay fully busy, finish at capacity, and old claims go first', () => {
    const results = Array.from({ length: 10 }, (_, i) => runNetwork(
      referenceAutoPd({ startingInventory: [{ at: 'handling', count: 3_000, age: exponential(20 * DAY) }] }),
      { duration: DAYS * DAY, seed: i + 1 },
    ))
    for (const r of results) {
      expectConserved(r)
      expect(r.steps.handling.utilisation).toBeGreaterThan(0.999)
      expect(r.steps.handling.waitingAtEnd).toBeGreaterThan(0) // backlog not cleared
      // Oldest claim first: the whole starting backlog is done before most new work.
      expect(r.startingInventory?.exited).toBe(3_000)
      expect(r.steps.handling.meanWait).toBeGreaterThan(5 * DAY)
    }
    const completed = summarise(results.map((r) => r.steps.handling.completed))
    expect(Math.abs(completed.mean - capacityPerDay * DAYS)).toBeLessThanOrEqual(0.02 * capacityPerDay * DAYS)
  })
})
