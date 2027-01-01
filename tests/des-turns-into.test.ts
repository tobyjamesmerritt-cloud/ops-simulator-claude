/** SIM-136 (REQ-038, REQ-048): a finished item ends and a new one, of a type drawn from its own mix, takes its place. */
import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import {
  runNetwork, trafficRates, trafficRatesByType, validateNetwork,
  type NetworkModel, type NetworkResult, type NetworkRunConfig, type Route, type WorkTypeShare,
} from '../src/simulation/des/network'
import { mmc } from '../src/simulation/des/queueing-theory'
import { replicate } from '../src/simulation/des/replications'
import { DEFAULT_SHRINKAGE, NO_SHRINKAGE } from '../src/simulation/des/shrinkage'
import { DAY, referenceAutoPd } from './fixtures/reference-auto-pd'

const RUN: NetworkRunConfig = { duration: 30 * DAY, warmup: 5 * DAY, seed: 7, bucketMinutes: DAY }
const sum = (xs: Record<string, number>): number => Object.values(xs).reduce((a, b) => a + b, 0)

const TYPES = ['first', 'second', 'third']

/** Every feature at once. Work comes in as "first" and turns into the given mix on its way to triage. */
function everything(into: WorkTypeShare[] | undefined): NetworkModel {
  const model = referenceAutoPd({
    nigoChase: true, exposures: true, failureDemandBy: 'fnol', shrinkage: DEFAULT_SHRINKAGE,
    startingInventory: [
      { at: 'handling', count: 200, age: exponential(5 * DAY) }, { at: 'fnol', count: 40, age: exponential(DAY) },
      { at: 'triage', count: 50, waitRemaining: exponential(3 * DAY) },
    ],
  })
  const turn = (r: Route): Route => (r.to === 'triage' && into ? { ...r, turnsInto: into } : r)
  return {
    ...model,
    workTypes: TYPES,
    sources: model.sources.map((s) => ({ ...s, mix: [{ type: 'first', share: 100 }] })),
    startingInventory: model.startingInventory?.map((inv) => ({ ...inv, type: 'first' })),
    steps: model.steps.map((s) => ({ ...s, queueOrder: 'oldest-at-step' as const, routes: s.routes.map(turn) })),
  }
}

function expectConserved(r: NetworkResult): void {
  const types = Object.values(r.workTypes!)
  for (const t of types) {
    expect(t.arrived + t.placedAtStart + t.spawned + t.created!).toBe(sum(t.exited) + sum(t.childrenExited) + t.turnedInto! + t.workInProgressAtEnd)
    for (const s of Object.values(t.steps)) expect(s.arrived + s.startingQueue).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd)
    const { touch, waits } = t.timeSplit
    if (t.timeSplit.finished > 0) expect(touch + waits.reduce((n, w) => n + w.minutes, 0)).toBeCloseTo(t.meanTimeInNetwork, 5)
  }
  const total = (f: (t: (typeof types)[number]) => number): number => types.reduce((n, t) => n + f(t), 0)
  expect(total((t) => t.created!)).toBe(total((t) => t.turnedInto!))
  expect(total((t) => sum(t.exited))).toBe(sum(r.exited))
  expect(total((t) => t.workInProgressAtEnd)).toBe(r.workInProgressAtEnd)
  // SIM-147: each item that left is counted at the one step that worked on it last.
  expect(Object.values(r.steps).reduce((n, s) => n + s.closed, 0)).toBe(sum(r.exited))
}

describe('turning into a new item: the books balance', () => {
  const r = runNetwork(everything([{ type: 'second', share: 70 }, { type: 'third', share: 30 }]), RUN)
  const { first, second, third } = r.workTypes!

  it('one item ends for each one created, by type, with every building block on', () => {
    expectConserved(r)
    expect(first.turnedInto).toBe(second.created! + third.created!)
    expect(first.turnedInto).toBeGreaterThan(1000)
    expect([first.created, second.arrived, third.arrived, second.turnedInto]).toEqual([0, 0, 0, 0])
    expect(r.startingInventory!.placed).toBe(r.startingInventory!.exited + r.startingInventory!.openAtEnd)
  })

  it('new items take their type from the shares', () => {
    expect((100 * second.created!) / first.turnedInto!).toBeGreaterThan(66)
    expect((100 * second.created!) / first.turnedInto!).toBeLessThan(74)
  })

  it('only the new types reach the steps after it, apart from work that was there at the start', () => {
    expect(first.steps.payment.arrived).toBeLessThanOrEqual(250)
    expect([second.steps.fnol.arrived, third.steps.fnol.arrived]).toEqual([0, 0])
    expect(second.steps.payment.arrived).toBeGreaterThan(0)
  })

  it('the same seed gives the same results', () => {
    expect(runNetwork(everything([{ type: 'second', share: 70 }, { type: 'third', share: 30 }]), RUN)).toEqual(r)
  })
})

describe('turning into a new item: nothing else about the run changes', () => {
  // The queue order by age at the step and no status contacts: nothing looks at the item's own age.
  // Work nobody answers for goes round again, so all of it passes the route that turns it.
  const calm = (into?: WorkTypeShare[]): NetworkModel => {
    const m = everything(into)
    const again = (r: Route): Route => (r.chase ? { ...r, chase: { ...r.chase, giveUpTo: 'fnol' } } : r)
    return { ...m, failureDemand: undefined, steps: m.steps.map((s) => ({ ...s, routes: s.routes.map(again) })) }
  }
  const plain = runNetwork(calm(), RUN)
  const turned = runNetwork(calm([{ type: 'second', share: 100 }]), RUN)

  it('steps, exits and the timeline are identical when the new type behaves like the old one', () => {
    for (const key of ['arrived', 'exited', 'steps', 'spawn', 'timeline', 'chase', 'workInProgressAtEnd', 'startingInventory'] as const) {
      expect(turned[key], key).toEqual(plain[key])
    }
  })

  it('time from the start of the chain is what one item would have taken', () => {
    const { first, second } = turned.workTypes!
    expect(second.timeSplit.finished).toBe(plain.timeSplit.finished)
    expect(second.meanTimeFromStart).toBeCloseTo(plain.meanTimeInNetwork, 6)
    expect(second.meanTimeInNetwork).toBeLessThan(second.meanTimeFromStart!)
    expect(first.meanTimeFromStart).toBe(first.meanTimeInNetwork)
  })

  it('a model without it has none of the new results', () => {
    for (const t of Object.values(plain.workTypes!)) {
      for (const key of ['created', 'turnedInto', 'meanTimeFromStart']) expect(t).not.toHaveProperty(key)
    }
  })
})

/** Work of type a at `one`; `share` percent turns into b, which goes to `two`. */
const chain = (over: Partial<Route> = {}, share = 60): NetworkModel => ({
  workTypes: ['a', 'b'],
  sources: [{ id: 'in', interarrival: constant(10), mix: [{ type: 'a', share: 100 }], routes: [{ to: 'one', share: 100 }] }],
  steps: [
    { id: 'one', servers: 1, service: constant(2), routes: [{ to: 'two', share, turnsInto: [{ type: 'b', share: 100 }], ...over }, { to: 'done', share: 100 - share }] },
    { id: 'two', servers: 1, service: constant(3), routes: [{ to: 'done', share: 100 }] },
  ],
  exits: ['done'],
  defaultShrinkage: NO_SHRINKAGE,
})

describe('turning into a new item: details', () => {
  it('the new item waits outside, and its time starts when the old one ends', () => {
    const { a, b } = runNetwork(chain({ wait: constant(20) }, 100), { duration: 10_000, seed: 1 }).workTypes!
    expect([a.meanTimeInNetwork, b.meanTimeInNetwork, b.meanTimeFromStart]).toEqual([2, 23, 25])
  })

  it('a child that turns into another still lets its parent carry on, and all its time is the parent\'s', () => {
    const m = chain({ to: 'shut' }, 100)
    const model: NetworkModel = {
      ...m,
      sources: [{ ...m.sources[0], routes: [{ to: 'open', share: 100 }] }],
      steps: [
        { id: 'open', servers: 1, service: constant(1), routes: [{ to: 'done', share: 100, spawn: { children: [{ to: 'one' }] } }] },
        { ...m.steps[0], routes: [{ to: 'two', share: 100, turnsInto: [{ type: 'b', share: 100 }] }] },
        { ...m.steps[1], routes: [{ to: 'shut', share: 100 }] },
      ],
      exits: ['done', 'shut'],
    }
    const r = runNetwork(model, { duration: 10_000, seed: 1 })
    expectConserved(r)
    expect(r.meanTimeInNetwork).toBeCloseTo(6)
    expect(r.timeSplit.touch).toBeCloseTo(6)
    expect(r.spawn!.meanChildTime).toBeCloseTo(5)
    expect(r.spawn!.finishedAfterJoin).toBe(0)
  })

  it('status contacts stop for the item that ended and start for the new one', () => {
    const model: NetworkModel = {
      ...chain({ wait: constant(5000) }, 100),
      failureDemand: { perItemPerMinute: 0.001, handledBy: 'two', contact: constant(0.01) },
    }
    const r = runNetwork(model, { duration: 200_000, warmup: 10_000, seed: 3 })
    // About 5 for each item in its 5,000 minutes. Double that would mean the old item goes on.
    expect(r.failureDemand.meanContactsPerItem).toBeGreaterThan(4.8)
    expect(r.failureDemand.meanContactsPerItem).toBeLessThan(5.2)
    expect(r.failureDemand.contacts).toBeLessThan(5.2 * r.arrived)
  })

  it('rework and status contacts per item count from the start of the chain', () => {
    const m = chain({}, 50)
    const model: NetworkModel = {
      ...m,
      steps: [{ ...m.steps[0], routes: [m.steps[0].routes[0], { to: 'one', share: 50, rework: true, wait: constant(1000) }] }, m.steps[1]],
      failureDemand: { perItemPerMinute: 0.001, handledBy: 'two', contact: constant(0.01) },
    }
    const r = runNetwork(model, { duration: 200_000, warmup: 20_000, seed: 3 })
    // One round of 1,000 minutes on average before the item turns.
    expect(Math.abs(r.meanReworkPerItem - 1)).toBeLessThan(0.05)
    expect(Math.abs(r.failureDemand.meanContactsPerItem - 1)).toBeLessThan(0.05)
  })

  it('a child still open after its parent moved on and turned is an update for the new item', () => {
    // The parent goes on after the quick child. Contacts start only after 60 minutes without an update.
    const open = (turns: boolean): NetworkModel => ({
      workTypes: ['a', 'b'],
      sources: [{ id: 'in', interarrival: constant(100_000), mix: [{ type: 'a', share: 100 }], routes: [{ to: 'open', share: 100 }] }],
      steps: [
        { id: 'open', servers: 1, service: constant(1), routes: [{ to: 'turn', share: 100, spawn: { join: 'any', children: [{ to: 'shut' }, { to: 'slow', wait: constant(50) }] } }] },
        { id: 'turn', servers: 1, service: constant(1), routes: [{ to: 'late', share: 100, wait: constant(100), ...(turns && { turnsInto: [{ type: 'b', share: 100 }] }) }] },
        { id: 'slow', servers: 1, service: constant(1), routes: [{ to: 'shut', share: 100 }] },
        { id: 'late', servers: 1, service: constant(1), routes: [{ to: 'shut', share: 100 }] },
      ],
      exits: ['shut'],
      defaultShrinkage: NO_SHRINKAGE,
      failureDemand: { perItemPerMinute: 0.000_001, escalateAfterMinutes: 60, escalationFactor: 1_000_000, handledBy: 'open', contact: constant(0.001) },
    })
    for (const turns of [false, true]) expect(runNetwork(open(turns), { duration: 101_000, seed: 1 }).failureDemand.contacts, String(turns)).toBe(0)
  })

  it('a new item is new to a limit on new work', () => {
    const m = chain({ to: 'one' }, 100)
    const model: NetworkModel = {
      ...m,
      steps: [{ ...m.steps[0], intakeLimit: { count: 1000, per: 'day', whenFull: 'accept' }, byType: { b: { routes: [{ to: 'done', share: 100 }] } } }],
    }
    const r = runNetwork(model, { duration: 1005, seed: 1 })
    expect(r.steps.one.newOffered).toBe(r.arrived + r.workTypes!.b.created!)
  })
})

describe('turning into a new item: what is refused', () => {
  const messages = (m: NetworkModel): string[] => validateNetwork(m).map((i) => `${i.path}: ${i.message}`)

  it('accepts a good model', () => expect(messages(chain())).toEqual([]))

  it('shares that do not total 100, and types that do not exist', () => {
    expect(messages(chain({ turnsInto: [{ type: 'b', share: 90 }] }))).toEqual(['steps[0].routes[0].turnsInto: shares must total 100% (got 90%)'])
    expect(messages(chain({ turnsInto: [{ type: 'x', share: 100 }] }))).toEqual(['steps[0].routes[0].turnsInto[0]: unknown work type "x"'])
    expect(messages(chain({ turnsInto: 'b' as never }))).toEqual(['steps[0].routes[0].turnsInto: must be a list of work type shares'])
  })

  it('rework, a wait by type on the same route, and a source that does it', () => {
    expect(messages(chain({ waitByType: { a: constant(1) } }))[0]).toMatch(/cannot be combined with waitByType/)
    expect(messages(chain({ rework: true }))[0]).toMatch(/a rework route brings the same work back/)
    const m = chain()
    m.sources[0].routes = [{ to: 'one', share: 100, turnsInto: [{ type: 'b', share: 100 }] }]
    expect(messages(m)[0]).toMatch(/a source route cannot turn work into other work/)
  })

  it('work that keeps turning into other work and never leaves', () => {
    const m = chain({}, 100)
    m.steps[1].routes = [{ to: 'one', share: 100, turnsInto: [{ type: 'a', share: 100 }] }]
    expect(messages(m).filter((x) => /can never reach an exit/.test(x))).toHaveLength(2)
  })

  it('finds a dead end that only the new type meets', () => {
    const m = chain({}, 100)
    m.steps[1].byType = { b: { routes: [{ to: 'two', share: 100 }] } }
    expect(messages(m)).toEqual(['steps[0]: work of type "a" at "one" can never reach an exit', 'steps[1]: work of type "b" at "two" can never reach an exit'])
  })
})

describe('turning into a new item matches queueing theory', () => {
  // Calls at 0.8 a minute. 40% turn into work for the second step; 25% of that comes round again.
  const model: NetworkModel = {
    workTypes: ['a', 'b', 'c'],
    sources: [{ id: 'in', interarrival: exponential(1 / 0.8), mix: [{ type: 'a', share: 100 }], routes: [{ to: 'one', share: 100 }] }],
    steps: [
      { id: 'one', servers: 1, service: exponential(1), routes: [{ to: 'two', share: 40, turnsInto: [{ type: 'b', share: 50 }, { type: 'c', share: 50 }] }, { to: 'done', share: 60 }] },
      { id: 'two', servers: 2, service: exponential(3), routes: [{ to: 'two', share: 25 }, { to: 'done', share: 75 }] },
    ],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  }
  const second = (0.8 * 0.4) / 0.75

  it('expected visits by type (traffic equations)', () => {
    const by = trafficRatesByType(model, { in: 1 / 0.8 })
    expect(by.map((x) => x.type)).toEqual(['a', 'b', 'c'])
    expect(by[0].rates.one).toBeCloseTo(0.8)
    expect(by[0].rates.two).toBe(0)
    expect(by[1].rates.two).toBeCloseTo(second / 2)
    expect(by[2].rates.two).toBeCloseTo(second / 2)
    expect(trafficRates(model, { in: 1 / 0.8 }).two).toBeCloseTo(second)
  })

  it('work that multiplies without end has no expected visits', () => {
    const m = chain({}, 100)
    m.steps[1].routes = [{ to: 'one', share: 50, spawn: { children: [{ to: 'one', count: 3 }] } }, { to: 'done', share: 50 }]
    expect(() => trafficRates(m, { in: 10 })).toThrow(/did not converge/)
  })

  it('waits at both steps and time from the start (Jackson)', () => {
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 40_000, warmup: 4_000, seed })
      const { a, b } = r.workTypes!
      return { one: r.steps.one.meanWait, two: r.steps.two.meanWait, a: a.meanTimeInNetwork, b: b.meanTimeInNetwork, fromStart: b.meanTimeFromStart! }
    }, 30)
    const q1 = mmc(1, 0.8, 1), q2 = mmc(2, second, 1 / 3)
    const theory = {
      one: q1.meanWait, two: q2.meanWait, a: q1.meanTimeInSystem, b: q2.meanTimeInSystem / 0.75,
      fromStart: q1.meanTimeInSystem + q2.meanTimeInSystem / 0.75,
    }
    for (const [key, value] of Object.entries(theory)) {
      const { mean, ci95 } = sim[key as keyof typeof theory]
      expect(Math.abs(mean - value), key).toBeLessThanOrEqual(Math.max(3 * ci95, 0.05 * value))
    }
  })
})
