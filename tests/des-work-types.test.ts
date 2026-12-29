/** SIM-52 (REQ-038, REQ-028): work types, each with its own times, waits and routes. */
import { describe, it, expect } from 'vitest'
import type { Weekday } from '../src/simulation/des/calendar'
import { constant, exponential, lognormal, type Sampler } from '../src/simulation/des/distributions'
import {
  nigoRoutes, runNetwork, trafficRates, trafficRatesByType, validateNetwork,
  type NetworkModel, type NetworkResult, type NetworkRunConfig,
} from '../src/simulation/des/network'
import { runReplications } from '../src/simulation/des/run-summary'
import { DEFAULT_SHRINKAGE, NO_SHRINKAGE } from '../src/simulation/des/shrinkage'
import { offeredLoads } from '../src/simulation/des/staffing'
import { DAY, referenceAutoPd } from './fixtures/reference-auto-pd'

const WEEK: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']
const sum = (xs: Record<string, number>): number => Object.values(xs).reduce((a, b) => a + b, 0)

/** Every feature at once: chasing, children, starting work, status contacts and shrinkage. */
const everything = (): NetworkModel => (
  referenceAutoPd({
    nigoChase: true, exposures: true, failureDemandBy: 'fnol', shrinkage: DEFAULT_SHRINKAGE,
    startingInventory: [{ at: 'handling', count: 200, age: exponential(5 * DAY) }, { at: 'triage', count: 50, waitRemaining: exponential(3 * DAY) }],
  })
)
const RUN: NetworkRunConfig = { duration: 30 * DAY, warmup: 5 * DAY, seed: 7, bucketMinutes: DAY }

/** Splits a model's sources and starting inventory over the given types. */
function typed(model: NetworkModel, types: string[], shares: number[]): NetworkModel {
  return {
    ...model,
    workTypes: types,
    sources: model.sources.map((s) => ({ ...s, mix: types.map((type, i) => ({ type, share: shares[i] })) })),
    startingInventory: model.startingInventory?.map((inv, i) => ({ ...inv, type: types[i % types.length] })),
  }
}

const withoutTypes = (r: NetworkResult): NetworkResult => {
  const { workTypes: _types, ...rest } = r
  return rest
}

/** Checks each type's books, and that the types add up to the whole run. */
function expectConservedByType(r: NetworkResult): void {
  const types = Object.values(r.workTypes!)
  for (const t of types) {
    expect(t.arrived + t.placedAtStart + t.spawned).toBe(sum(t.exited) + sum(t.childrenExited) + t.workInProgressAtEnd)
    for (const s of Object.values(t.steps)) expect(s.arrived + s.startingQueue).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd)
  }
  const total = (f: (t: (typeof types)[number]) => number): number => types.reduce((n, t) => n + f(t), 0)
  expect(total((t) => t.arrived)).toBe(r.arrived)
  expect(total((t) => sum(t.exited))).toBe(sum(r.exited))
  expect(total((t) => t.workInProgressAtEnd)).toBe(r.workInProgressAtEnd)
  expect(total((t) => t.waitingExternallyAtEnd)).toBe(r.waitingExternallyAtEnd)
  for (const [id, s] of Object.entries(r.steps)) {
    expect(total((t) => t.steps[id].arrived)).toBe(s.arrived - s.failureDemandArrived)
    expect(total((t) => t.steps[id].completed)).toBe(s.completed - s.failureDemandHandled)
  }
}

describe('work types: a model that does not use them is unchanged', () => {
  const plain = runNetwork(everything(), RUN)

  it('one work type gives identical results to none', () => {
    const one = runNetwork(typed(everything(), ['only'], [100]), RUN)
    expect(withoutTypes(one)).toEqual(plain)
    // The mix and the inventory's type can be left out when there is only one.
    expect(runNetwork({ ...everything(), workTypes: ['only'] }, RUN)).toEqual(one)
  })

  it('several types that all use the shared values also change nothing', () => {
    const r = runNetwork(typed(everything(), ['x', 'y', 'z'], [50, 30, 20]), RUN)
    expect(withoutTypes(r)).toEqual(plain)
    expectConservedByType(r)
  })

  it('no work type results without work types', () => {
    expect('workTypes' in plain).toBe(false)
  })
})

/** One arrival, at minute 1000 of a run that stops before the next one. */
const once = constant(1000)
const ONCE: NetworkRunConfig = { duration: 1999, seed: 1 }

describe('work types: times, waits and routes', () => {
  const model = (): NetworkModel => ({
    workTypes: ['plain', 'special'],
    sources: [
      { id: 'p', interarrival: once, mix: [{ type: 'plain', share: 100 }], routes: [{ to: 'a', share: 100 }] },
      { id: 's', interarrival: once, mix: [{ type: 'special', share: 100 }], routes: [{ to: 'a', share: 100 }] },
    ],
    steps: [
      { id: 'a', servers: 2, service: constant(10), routes: [{ to: 'b', share: 100, wait: constant(100) }] },
      { id: 'b', servers: 2, service: constant(5), routes: [{ to: 'done', share: 100 }] },
    ],
    exits: ['done', 'other'],
    defaultShrinkage: NO_SHRINKAGE,
  })
  const times = (m: NetworkModel) => {
    const t = runNetwork(m, ONCE).workTypes!
    return [t.plain.meanTimeInNetwork, t.special.meanTimeInNetwork]
  }

  it('shared values apply to every type', () => {
    expect(times(model())).toEqual([115, 115])
  })

  it('a type can have its own handle time', () => {
    const m = model()
    m.steps[0].byType = { special: { service: constant(30) } }
    expect(times(m)).toEqual([115, 135])
  })

  it('a type can have its own wait on a shared route, or be the only one that waits', () => {
    const m = model()
    m.steps[0].routes[0].waitByType = { special: constant(400) }
    expect(times(m)).toEqual([115, 415])
    delete m.steps[0].routes[0].wait
    expect(times(m)).toEqual([15, 415])
  })

  it('a type can have its own routes', () => {
    const m = model()
    m.steps[0].byType = { special: { routes: [{ to: 'other', share: 100 }] } }
    const t = runNetwork(m, ONCE).workTypes!
    expect(t.plain.exited).toEqual({ done: 1, other: 0 })
    expect(t.special.exited).toEqual({ done: 0, other: 1 })
    expect(t.special.meanTimeInNetwork).toBe(10)
    expect(t.special.steps.b.arrived).toBe(0)
    expect(t.special.steps.b.meanWait).toBeNaN()
  })

  it('every round of a chase loop uses the type\'s own wait', () => {
    const m = model()
    m.steps[0].routes[0].waitByType = { special: constant(200) }
    m.steps[0].routes[0].chase = { by: 'b', contact: constant(1), responsePercent: 0, attempts: 3, giveUpTo: 'other' }
    // 10 minutes of work, three waits and two chase contacts of a minute.
    expect(times(m)).toEqual([312, 612])
  })

  it('children take their parent\'s type', () => {
    const m = model()
    m.steps[0].routes = [{ to: 'done', share: 100, spawn: { children: [{ to: 'b' }] } }]
    m.steps[1].byType = { special: { service: constant(50) } }
    expect(times(m)).toEqual([15, 60])
    expect(runNetwork(m, ONCE).workTypes!.special).toMatchObject({ spawned: 1, childrenExited: { done: 1 } })
  })

  it('starting inventory keeps the type it is given', () => {
    const m: NetworkModel = { ...model(), startingInventory: [{ at: 'b', count: 3, type: 'special' }] }
    const t = runNetwork(m, ONCE).workTypes!
    expect([t.plain.placedAtStart, t.special.placedAtStart, t.special.steps.b.startingQueue]).toEqual([0, 3, 3])
  })

  it('an id that is also a built-in object name is safe', () => {
    const m = model()
    m.workTypes = ['constructor', 'special']
    m.sources[0].mix = [{ type: 'constructor', share: 100 }]
    m.steps[0].byType = { special: { service: constant(30) } }
    m.steps[0].routes[0].waitByType = { special: constant(400) }
    expect(runNetwork(m, ONCE).workTypes!.constructor).toMatchObject({ meanTimeInNetwork: 115 })
  })
})

describe('work types: conservation, determinism and load', () => {
  /** Types that differ in time, wait and route on a model that uses every feature. */
  const mixed = (): NetworkModel => {
    const m = typed(everything(), ['x', 'y', 'z'], [55, 25, 20])
    const step = (id: string) => m.steps.find((s) => s.id === id)!
    step('handling').byType = { y: { service: lognormal(500, 0.9) }, z: { service: constant(60) } }
    step('fnol').byType = {
      z: { routes: [{ to: 'triage', share: 70 }, ...nigoRoutes({ to: 'fnol', share: 30, wait: exponential(2 * DAY) })] },
    }
    step('fnol').routes = step('fnol').routes.map((r) => (r.wait ? { ...r, waitByType: { y: exponential(20 * DAY) } } : r))
    return m
  }

  it('work is conserved for each type, at every step', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const r = runNetwork(mixed(), { ...RUN, seed })
      expectConservedByType(r)
      for (const t of Object.values(r.workTypes!)) expect(Math.min(t.arrived, t.spawned, t.workInProgressAtEnd, t.waitingExternallyAtEnd)).toBeGreaterThan(0)
    }
  })

  it('work stopped at the end of a shift stays with its type', () => {
    const m = mixed()
    m.steps = m.steps.map(({ servers, ...s }) => ({ ...s, queueOrder: 'rework-first' as const, shifts: [{ name: 'day', days: WEEK, start: '09:00', end: '17:00', headcount: servers! * 3 }] }))
    const r = runNetwork(m, RUN)
    expect(Object.values(r.steps).reduce((n, s) => n + s.cutOffs, 0)).toBeGreaterThan(0)
    expectConservedByType(r)
  })

  it('same seed, same results; asking for a timeline changes no count', () => {
    expect(runNetwork(mixed(), RUN)).toEqual(runNetwork(mixed(), RUN))
    const { bucketMinutes: _b, ...noTimeline } = RUN
    expect(runNetwork(mixed(), noTimeline).workTypes).toEqual(runNetwork(mixed(), RUN).workTypes)
  })

  it('replications still summarise a model with types', () => {
    const s = runReplications(mixed(), { duration: 5 * DAY, replications: 3 })
    expect(s.steps.handling.arrived.n).toBe(3)
  })

  it('traffic rates and offered load follow each type\'s own routes and times', () => {
    const m: NetworkModel = {
      workTypes: ['x', 'y'],
      sources: [{ id: 'in', interarrival: constant(2), mix: [{ type: 'x', share: 60 }, { type: 'y', share: 40 }], routes: [{ to: 'a', share: 100 }] }],
      steps: [
        { id: 'a', servers: 1, service: constant(1), byType: { y: { service: constant(10), routes: [{ to: 'done', share: 100 }] } }, routes: [{ to: 'b', share: 100 }] },
        { id: 'b', servers: 1, service: constant(3), routes: [{ to: 'done', share: 100 }] },
      ],
      exits: ['done'],
    }
    const [x, y] = trafficRatesByType(m, { in: 2 })
    expect(x).toMatchObject({ type: 'x', rates: { a: 0.3, b: 0.3 } })
    expect(y).toMatchObject({ type: 'y', rates: { a: 0.2, b: 0 } })
    expect(trafficRates(m, { in: 2 }).a).toBeCloseTo(0.5, 12)
    expect(offeredLoads(m).a).toBeCloseTo(0.3 * 1 + 0.2 * 10, 9)
    expect(offeredLoads(m).b).toBeCloseTo(0.9, 9)
  })
})

describe('work types: validation', () => {
  const base = (): NetworkModel => ({
    workTypes: ['x', 'y'],
    sources: [{ id: 'in', interarrival: constant(1), mix: [{ type: 'x', share: 60 }, { type: 'y', share: 40 }], routes: [{ to: 'a', share: 100 }] }],
    steps: [{ id: 'a', servers: 1, service: constant(1), routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
  })
  const issues = (change: (m: NetworkModel) => void): string => {
    const m = base()
    change(m)
    return validateNetwork(m).map((i) => `${i.path}: ${i.message}`).join(' | ')
  }

  it('accepts a valid model', () => {
    expect(issues(() => {})).toBe('')
  })

  it('the mix must total exactly 100% and name each known type once', () => {
    expect(issues((m) => { m.sources[0].mix![1].share = 30 })).toBe('sources[0].mix: shares must total 100% (got 90%)')
    expect(issues((m) => { m.sources[0].mix = [{ type: 'x', share: 110 }, { type: 'y', share: -10 }] })).toMatch(/mix\[1\]: share must be >= 0/)
    expect(issues((m) => { m.sources[0].mix![1].type = 'x' })).toMatch(/mix\[1\]: work type "x" is listed twice/)
    expect(issues((m) => { m.sources[0].mix![1].type = 'q' })).toMatch(/mix\[1\]: unknown work type "q"/)
    expect(issues((m) => { m.sources[0].mix = [] })).toMatch(/total 100% \(got 0%\)/)
    expect(issues((m) => { delete m.sources[0].mix })).toMatch(/mix: a mix is required/)
  })

  it('type ids must be present, unique and known wherever they are used', () => {
    expect(issues((m) => { m.workTypes = []; delete m.sources[0].mix })).toMatch(/workTypes: at least one/)
    expect(issues((m) => { m.workTypes!.push('x') })).toMatch(/workTypes\[2\]: duplicate work type "x"/)
    expect(issues((m) => { m.workTypes!.push('') })).toMatch(/workTypes\[2\]: id must not be empty/)
    expect(issues((m) => { delete m.workTypes })).toMatch(/unknown work type "x"/)
    expect(issues((m) => { m.steps[0].byType = { q: {} } })).toMatch(/steps\[0\]\.byType\.q: unknown work type/)
    expect(issues((m) => { m.startingInventory = [{ at: 'a', count: 1 }] })).toMatch(/startingInventory\[0\]\.type: a type is required/)
    expect(issues((m) => { m.startingInventory = [{ at: 'a', count: 1, type: 'q' }] })).toMatch(/unknown work type "q"/)
  })

  it('a type\'s own values are checked like the shared ones', () => {
    expect(issues((m) => { m.steps[0].byType = { y: { routes: [{ to: 'done', share: 90 }] } } })).toMatch(/steps\[0\]\.byType\.y\.routes: shares must total 100% \(got 90%\)/)
    expect(issues((m) => { m.steps[0].byType = { y: { service: 5 as unknown as Sampler } } })).toMatch(/byType\.y\.service: service must be a sampler/)
    expect(issues((m) => { m.steps[0].byType = { y: { routes: [{ to: 'a', share: 100 }] } } })).toBe('steps[0]: work of type "y" at "a" can never reach an exit')
    expect(issues((m) => { m.steps[0].byType = { y: null as unknown as object } })).toMatch(/byType\.y: must be an object/)
    expect(issues((m) => { m.steps[0].routes[0].waitByType = { y: constant(1) } })).toMatch(/external wait must go to a step/)
    expect(issues((m) => { m.sources[0].routes[0].waitByType = { y: constant(1) } })).toMatch(/source route cannot have an external wait/)
    expect(issues((m) => { m.steps[0].byType = { y: { routes: [{ to: 'a', share: 50, waitByType: { y: constant(1) } }, { to: 'done', share: 50 }] } } })).toMatch(/use wait/)
  })

  it('work must be able to finish, but only at the steps its type can get to', () => {
    // Only y goes on to b, where the shared route goes round for ever and y has its own way out.
    const split = (m: NetworkModel): void => {
      m.steps[0].byType = { y: { routes: [{ to: 'b', share: 100 }] } }
      m.steps.push({ id: 'b', servers: 1, service: constant(1), routes: [{ to: 'b', share: 100 }], byType: { y: { routes: [{ to: 'done', share: 100 }] } } })
    }
    expect(issues(split)).toBe('')
    expect(issues((m) => { split(m); m.startingInventory = [{ at: 'b', count: 1, type: 'x' }] })).toBe('steps[1]: work of type "x" at "b" can never reach an exit')
    // A step nothing gets to is still checked, as it is without work types.
    expect(issues((m) => { split(m); delete m.steps[0].byType; delete m.steps[1].byType })).toMatch(/steps\[1\]: work of type "x" at "b" can never/)
  })
})
