/**
 * SIM-65 and SIM-137 (REQ-046): a step sends work elsewhere when it is closed, or once it has
 * waited too long. Exact cases, the hand calculation of the reference hours, and conservation.
 */
import { describe, it, expect } from 'vitest'
import { constant, exponential, triangular } from '../src/simulation/des/distributions'
import { MON_TO_FRI, WEEKDAYS } from '../src/simulation/des/calendar'
import {
  runNetwork, trafficRates, validateNetwork, type NetworkModel, type NetworkResult, type OpenWindow, type SendAway, type StepConfig,
} from '../src/simulation/des/network'
import { runReplications } from '../src/simulation/des/run-summary'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const HOUR = 60
const DAY = 1440
const WEEK = 7 * DAY
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0)
const total = (x: Record<string, number>): number => sum(Object.values(x))
const office: OpenWindow[] = [{ name: 'Open', start: '09:00', end: '17:00', days: MON_TO_FRI }]
const toOutside: SendAway['routes'] = [{ to: 'outside', share: 100 }]

/** One item an hour, on the hour from 01:00, to one worker, with somebody outside to fall back on. */
function shop(sendAway?: SendAway, step: Partial<StepConfig> = {}, more: Partial<NetworkModel> = {}): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival: constant(HOUR), routes: [{ to: 'work', share: 100 }] }],
    steps: [
      { id: 'work', servers: 1, service: constant(10), routes: [{ to: 'done', share: 100 }], sendAway, ...step },
      { id: 'outside', unlimited: true, service: constant(30), routes: [{ to: 'sent', share: 100 }] },
    ],
    exits: ['done', 'sent', 'gone'],
    defaultShrinkage: NO_SHRINKAGE,
    ...more,
  }
}

function expectConserved(r: NetworkResult): void {
  for (const s of Object.values(r.steps)) {
    expect(s.arrived + s.startingQueue).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd + (s.leftAfterWait ?? 0))
  }
  expect(r.arrived + (r.startingInventory?.placed ?? 0)).toBe(total(r.exited) + r.workInProgressAtEnd)
}

describe('work sent away while the step is closed (REQ-046)', () => {
  it('takes work from the minute it opens until the minute it closes', () => {
    const r = runNetwork(shop({ openHours: office, routes: toOutside, costPerItem: 40 }), { duration: WEEK - 1, seed: 1 })
    // Open at 09:00 and no longer at 17:00: 8 arrivals on each of 5 days. The first of the week is at 01:00.
    expect(r.steps.work).toMatchObject({ arrived: 40, completed: 40, sentWhenClosed: 7 * 24 - 1 - 40, leftAfterWait: 0, meanWait: 0 })
    expect(r.steps.work.sentAwayCost).toBe(127 * 40)
    expect(r.steps.outside.arrived).toBe(127)
    expect(r.exited).toMatchObject({ done: 40, sent: 127 })
    expectConserved(r)
  })

  it('every hour is open or closed, exactly once, with overlapping and overnight hours', () => {
    const openHours: OpenWindow[] = [
      { name: 'Night', start: '22:00', end: '06:00', days: ['sun'] },
      { name: 'A', start: '08:00', end: '12:00', days: ['tue'] },
      { name: 'B', start: '10:00', end: '14:00', days: ['tue'] },
    ]
    const r = runNetwork(shop({ openHours, routes: toOutside }), { duration: WEEK - 1, seed: 1 })
    // Monday 01:00 to 05:00, Tuesday 08:00 to 13:00, Sunday 22:00 and 23:00.
    expect(r.steps.work.arrived).toBe(5 + 6 + 2)
    expect(r.steps.work.arrived + r.steps.work.sentWhenClosed!).toBe(r.arrived)
  })

  it('follows the start date, and hours around the clock never send anything away', () => {
    const saturday = runNetwork(shop({ openHours: office, routes: toOutside }), { duration: 2 * DAY - 1, seed: 1, startDate: '2027-01-02' })
    expect(saturday.steps.work.arrived).toBe(0)
    const always: OpenWindow[] = [{ name: 'All', start: '00:00', end: '24:00', days: WEEKDAYS }]
    const open = runNetwork(shop({ openHours: always, routes: toOutside }), { duration: WEEK, seed: 1 })
    expect(open.steps.work.sentWhenClosed).toBe(0)
  })

  it('about 8% goes elsewhere with the reference hours', () => {
    // By hand: weekends 2.8% + 1.9%, and 3% of the weekday arrivals come after 21:00.
    const weekly = [22.6, 20.8, 18.9, 17.0, 16.0, 2.8, 1.9]
    const spread = (share: number, hours: number): number[] => Array(hours).fill(share / hours) as number[]
    const hourly = [...spread(0, 7), ...spread(10, 2), ...spread(30, 3), ...spread(43, 5), ...spread(14, 4), ...spread(3, 3)]
    const byHand = (2.8 + 1.9 + 95.3 * 0.03) / 100
    expect(byHand).toBeCloseTo(0.0756, 4)
    const r = runNetwork(
      shop(
        { openHours: [{ name: 'Own', start: '07:00', end: '21:00', days: MON_TO_FRI }], routes: toOutside },
        { servers: 20 },
        { sources: [{ id: 'in', pattern: { perDay: 500, weekly, hourly }, routes: [{ to: 'work', share: 100 }] }] },
      ),
      { duration: 20 * WEEK, seed: 3 },
    )
    const share = r.steps.work.sentWhenClosed! / r.arrived
    // Four standard errors of a share from this many arrivals.
    expect(Math.abs(share - byHand)).toBeLessThan(4 * Math.sqrt((byHand * (1 - byHand)) / r.arrived))
    expectConserved(r)
  })

  it('does not count against a limit on new work', () => {
    const r = runNetwork(
      shop({ openHours: office, routes: toOutside }, { intakeLimit: { count: 3, per: 'day', whenFull: 'divert', divertTo: 'gone' } }),
      { duration: DAY - 1, seed: 1 },
    )
    expect(r.steps.work).toMatchObject({ newOffered: 8, newTaken: 3, diverted: 5, sentWhenClosed: 15 })
  })

  it('can come back later, as work that was waiting outside', () => {
    const r = runNetwork(
      shop({ openHours: office, routes: [{ to: 'work', share: 100, wait: constant(8 * HOUR), waitingOn: { party: 'caller' } }] }),
      { duration: DAY - 1, seed: 1 },
    )
    // Arrivals at 01:00 to 08:00 come back at 09:00 to 16:00, and those from 17:00 are still away.
    expect(r.steps.work).toMatchObject({ arrived: 16, sentWhenClosed: 8 + 7, arrivedAfterWait: 8 })
    expect(r.waitingExternallyAtEnd).toBe(7)
    expect(r.timeSplit.waits.find((w) => w.party === 'caller')!.minutes).toBeCloseTo((8 * 8 * HOUR) / 16, 6)
  })
})

describe('work that has waited too long (REQ-046)', () => {
  /** Pairs of items at the same moment, for one worker who needs 10 minutes each. */
  const pairs = (afterWait: number, team = false): NetworkModel => {
    const m = shop({ afterWait: constant(afterWait), routes: toOutside, costPerItem: 5 }, team ? { servers: undefined, team: 't' } : {})
    m.sources.push({ id: 'in2', interarrival: constant(HOUR), routes: [{ to: 'work', share: 100 }] })
    if (team) {
      m.teams = [{ id: 't', servers: 1 }]
      m.steps.push({ id: 'other', team: 't', service: constant(1), routes: [{ to: 'done', share: 100 }] })
    }
    return m
  }
  const cfg = { duration: 10 * HOUR + 59, seed: 1 }

  it('leaves the queue at that moment, and its wait counts as waiting', () => {
    const r = runNetwork(pairs(4), cfg)
    expect(r.steps.work).toMatchObject({ arrived: 20, completed: 10, leftAfterWait: 10, meanWaitBeforeLeaving: 4, meanWait: 0, sentAwayCost: 50 })
    expect(r.steps.outside.arrived).toBe(10)
    // Half of the items had 4 minutes in the queue and then 30 outside.
    expect(r.timeSplit.waits.map((w) => w.minutes)).toEqual([2, 15])
    expectConserved(r)
  })

  it('is taken by a worker who comes free at that very moment', () => {
    for (const team of [false, true]) {
      expect(runNetwork(pairs(10, team), cfg).steps.work).toMatchObject({ completed: 20, leftAfterWait: 0, meanWait: 5 })
      expect(runNetwork(pairs(9.999, team), cfg).steps.work).toMatchObject({ completed: 10, leftAfterWait: 10 })
    }
  })

  it('a wait of 0 sends away exactly what cannot start at once', () => {
    for (const team of [false, true]) {
      expect(runNetwork(pairs(0, team), cfg).steps.work).toMatchObject({ completed: 10, leftAfterWait: 10, meanWaitBeforeLeaving: 0, waitingAtEnd: 0 })
    }
  })

  it('a wait that never ends changes nothing', () => {
    const never = runNetwork(pairs(Infinity), cfg)
    const plain = pairs(1)
    delete plain.steps[0].sendAway
    const without = runNetwork(plain, cfg)
    expect(never.steps.work).toMatchObject(without.steps.work)
    expect(never.exited).toEqual(without.exited)
  })

  it('works with closing time: what is left in the queue leaves later', () => {
    const r = runNetwork(
      shop(
        { openHours: office, afterWait: constant(20), routes: toOutside },
        { servers: undefined, shifts: [{ name: 'Day', start: '09:00', end: '16:00', days: MON_TO_FRI, headcount: 1 }] },
      ),
      { duration: DAY - 1, seed: 1 },
    )
    // The step is open until 17:00, but the last worker goes home at 16:00.
    expect(r.steps.work).toMatchObject({ arrived: 8, completed: 7, leftAfterWait: 1, sentWhenClosed: 15 })
    expectConserved(r)
  })

  it('never takes work back from someone who started it, also when a shift end stopped it', () => {
    const r = runNetwork(
      shop(
        { afterWait: constant(5), routes: toOutside },
        { servers: undefined, service: constant(55), shiftEndCutoffMinutes: 0, shifts: [{ name: 'Day', start: '09:00', end: '16:30', days: MON_TO_FRI, headcount: 1 }] },
      ),
      { duration: 2 * DAY - 1, seed: 1 },
    )
    expect(r.steps.work.cutOffs).toBe(2)
    // Day 1: 7 done and the eighth stopped. Day 2: that one first, so the item of 09:00 leaves, then 6 more.
    expect(r.steps.work.completed).toBe(14)
    expectConserved(r)
  })

  it('applies to starting inventory in the queue', () => {
    const r = runNetwork(
      shop({ afterWait: constant(25), routes: toOutside }, {}, { startingInventory: [{ at: 'work', count: 6 }] }),
      { duration: 50, seed: 1 },
    )
    expect(r.steps.work).toMatchObject({ startingQueue: 6, completed: 3, leftAfterWait: 3 })
    expectConserved(r)
  })

  it('takes items from anywhere in every kind of queue', () => {
    for (const queueOrder of ['oldest-first', 'oldest-at-step', 'rework-first'] as const) {
      const m = shop({ afterWait: triangular(0, 20, 200), routes: toOutside }, { queueOrder, servers: 3, service: exponential(10) })
      m.sources = [{ id: 'in', interarrival: exponential(2.5), routes: [{ to: 'work', share: 100 }] }]
      m.steps[0].routes = [{ to: 'done', share: 80 }, { to: 'work', share: 20, rework: true }]
      const r = runNetwork(m, { duration: 20 * DAY, seed: 4 })
      expect(r.steps.work.leftAfterWait).toBeGreaterThan(1000)
      expect(r.steps.work.meanWaitBeforeLeaving).toBeLessThan(200)
      expect(r.steps.work.meanWait).toBeLessThan(200)
      expectConserved(r)
    }
  })

  it('stays out of the way of status contacts, which are handled or still open', () => {
    const m = shop(
      { openHours: office, afterWait: constant(30), routes: toOutside },
      { servers: undefined, shifts: [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 1 }] },
      { failureDemand: { perItemPerMinute: 0.01, handledBy: 'work', contact: constant(5) } },
    )
    const r = runNetwork(m, { duration: WEEK, seed: 2 })
    expect(r.failureDemand.contacts).toBeGreaterThan(20)
    expect(r.failureDemand.contacts).toBe(r.failureDemand.handled + r.failureDemand.openAtEnd)
    expectConserved(r)
  })
})

describe('work types, results and checks', () => {
  const typed = (): NetworkModel => {
    const m = shop({ openHours: office, afterWait: triangular(0, 10, 60), routes: toOutside, costPerItem: 10 }, { servers: 2, service: exponential(20) })
    m.workTypes = ['a', 'b', 'c']
    m.sources = [{ id: 'in', interarrival: exponential(12), mix: [{ type: 'a', share: 50 }, { type: 'b', share: 30 }, { type: 'c', share: 20 }], routes: [{ to: 'work', share: 100 }] }]
    m.steps[0].byType = {
      b: { sendAway: { afterWait: constant(3), routes: [{ to: 'gone', share: 60 }, { to: 'work', share: 40, rework: true, wait: constant(45) }] } },
      c: { sendAway: null },
    }
    return m
  }

  it('each type has its own choice, or none, and everything is counted once', () => {
    const r = runNetwork(typed(), { duration: 10 * WEEK, seed: 5, bucketMinutes: DAY })
    const by = Object.fromEntries(['a', 'b', 'c'].map((t) => [t, r.workTypes![t].steps.work]))
    expect(by.a.sentWhenClosed).toBeGreaterThan(0)
    expect(by.a.leftAfterWait).toBeGreaterThan(0)
    expect(by.b.sentWhenClosed).toBe(0)
    expect(by.b.leftAfterWait).toBeGreaterThan(0)
    expect(by.c).toMatchObject({ sentWhenClosed: 0, leftAfterWait: 0 })
    const work = r.steps.work
    expect(sum(Object.values(by).map((x) => x.leftAfterWait!))).toBe(work.leftAfterWait)
    expect(sum(Object.values(by).map((x) => x.sentWhenClosed!))).toBe(work.sentWhenClosed)
    expect(work.sentAwayCost).toBe(10 * (by.a.sentWhenClosed! + by.a.leftAfterWait!))
    for (const x of Object.values(by)) expect(x.arrived).toBe(x.completed + x.waitingAtEnd + x.inServiceAtEnd + x.leftAfterWait!)
    for (const t of Object.values(r.workTypes!)) expect(t.arrived).toBe(total(t.exited) + t.workInProgressAtEnd)
    expect(sum(r.timeline!.steps.work.leftAfterWait!)).toBe(work.leftAfterWait)
    expect(r.timeline!.steps.outside.leftAfterWait).toBeUndefined()
    expectConserved(r)
    expect(runNetwork(typed(), { duration: 10 * WEEK, seed: 5, bucketMinutes: DAY })).toEqual(r)
  })

  it('a step without it reports nothing new', () => {
    const r = runNetwork(shop(), { duration: DAY, seed: 1 })
    expect('leftAfterWait' in r.steps.work || 'sentWhenClosed' in r.steps.work).toBe(false)
  })

  it('reports ranges, and a step whose extra work leaves is not falling behind', () => {
    const m = shop({ afterWait: constant(15), routes: toOutside }, { service: exponential(10) })
    m.sources = [{ id: 'in', interarrival: exponential(5), routes: [{ to: 'work', share: 100 }] }]
    const s = runReplications(m, { duration: 5 * DAY, replications: 10, baseSeed: 1 })
    expect(s.steps.work.leftAfterWait!.p50).toBeGreaterThan(500)
    expect(s.steps.work.overload.runsFallingBehind).toBe(0)
    delete m.steps[0].sendAway
    expect(runReplications(m, { duration: 5 * DAY, replications: 10, baseSeed: 1 }).steps.work.overload.runsFallingBehind).toBe(10)
  })

  it('judges a step only on work that arrived: starting work that leaves hides no shortage', () => {
    const m = shop({ afterWait: constant(2000), routes: toOutside }, { service: constant(60) }, { startingInventory: [{ at: 'work', count: 1000 }] })
    m.sources = [{ id: 'in', interarrival: constant(30), routes: [{ to: 'work', share: 100 }] }]
    const s = runReplications(m, { duration: 5 * DAY, replications: 2, baseSeed: 1 }).steps.work
    expect(s.leftAfterWait!.p50).toBeGreaterThan(900)
    expect(s.overload.runsFallingBehind).toBe(2)
    expect(s.overload.arrivedPerDay.p50).toBeGreaterThan(24)
  })

  it('a few items in the queue of a step that callers leave do not make it behind', () => {
    const m = shop({ afterWait: exponential(60), routes: toOutside }, { service: constant(60) })
    m.sources = [{ id: 'in', interarrival: constant(30), routes: [{ to: 'work', share: 100 }] }]
    expect(runReplications(m, { duration: 20 * DAY, replications: 10, baseSeed: 1 }).steps.work.overload.runsFallingBehind).toBe(0)
  })

  it('leaves the traffic rates as if the step took everything', () => {
    const inter = { in: 12 }
    const m = typed()
    const rates = trafficRates(m, inter)
    expect(rates.work).toBeCloseTo(1 / 12, 9)
    expect(rates.outside).toBe(0)
  })

  it('refuses what cannot work, and says where', () => {
    const paths = (a: unknown, step: Partial<StepConfig> = {}, more: Partial<NetworkModel> = {}): string[] =>
      validateNetwork(shop(a as SendAway, step, more)).map((i) => `${i.path}: ${i.message}`)
    expect(paths({ openHours: office, routes: toOutside })).toEqual([])
    expect(paths({ routes: toOutside })[0]).toContain('give openHours, afterWait or both')
    expect(paths({ openHours: [], routes: toOutside })[0]).toContain('steps[0].sendAway.openHours')
    expect(paths({ openHours: [{ ...office[0], end: '09:00' }], routes: toOutside })[0]).toContain('must differ')
    expect(paths({ afterWait: 5, routes: toOutside })[0]).toContain('must be a sampler')
    expect(paths({ afterWait: constant(5), routes: [{ to: 'outside', share: 90 }] })[0]).toContain('must total 100%')
    expect(paths({ afterWait: constant(5), routes: [{ to: 'nowhere', share: 100 }] })[0]).toContain('unknown target')
    expect(paths({ afterWait: constant(5), routes: toOutside, costPerItem: -1 })[0]).toContain('costPerItem')
    expect(paths({ afterWait: constant(5) })[0]).toContain('must be an object with routes')
    expect(paths({ afterWait: constant(5), routes: [{ to: 'done', share: 100, turnsInto: [{ type: 'x', share: 100 }] }] }).some((p) => p.includes('not available'))).toBe(true)
    expect(paths({ afterWait: constant(5), routes: toOutside }, { servers: undefined, unlimited: true })[0]).toContain('without a limit on workers')
    expect(paths({ afterWait: constant(5), routes: [{ to: 'work', share: 100 }] })[0]).toContain('straight back')
    expect(paths({ openHours: [null], routes: toOutside })[0]).toContain('must be a list of windows')
    // What only shows during a run stops it with a message, where it would otherwise never end.
    const back = (wait: () => number): NetworkModel => shop({ openHours: office, routes: [{ to: 'work', share: 100, wait }] })
    expect(() => runNetwork(back(() => 0), { duration: DAY, seed: 1 })).toThrow('must be more than 0')
    const round = shop({ openHours: office, routes: toOutside })
    round.steps[1] = { id: 'outside', unlimited: true, service: constant(0), routes: [{ to: 'work', share: 100 }] }
    expect(() => runNetwork(round, { duration: DAY, seed: 1 })).toThrow('round and round')
    expect(() => runNetwork(shop({ afterWait: () => -1, routes: toOutside }, { service: constant(90) }), { duration: DAY, seed: 1 })).toThrow('afterWait must be 0 or more')
  })

  it('refuses a circle of steps that would pass work round in no time', () => {
    const m = shop({ openHours: office, routes: [{ to: 'second', share: 100 }] })
    const second: StepConfig = { id: 'second', servers: 1, service: constant(1), routes: [{ to: 'done', share: 100 }] }
    m.steps.push(second)
    expect(validateNetwork(m)).toEqual([])
    second.intakeLimit = { count: 1, per: 'day', whenFull: 'divert', divertTo: 'work' }
    expect(validateNetwork(m).map((i) => i.path)).toEqual(['steps[0].sendAway'])
    delete second.intakeLimit
    second.sendAway = { openHours: office, routes: [{ to: 'work', share: 100 }] }
    expect(validateNetwork(m).map((i) => i.path)).toEqual(['steps[0].sendAway', 'steps[2].sendAway'])
    second.sendAway.routes[0].wait = constant(HOUR)
    expect(validateNetwork(m)).toEqual([])
    // Two desks that cover for each other: one of them is always open.
    delete second.sendAway.routes[0].wait
    m.steps[0].sendAway!.openHours = [{ name: 'Day', start: '08:00', end: '20:00', days: WEEKDAYS }]
    second.sendAway.openHours = [{ name: 'Night', start: '20:00', end: '08:00', days: WEEKDAYS }]
    expect(validateNetwork(m)).toEqual([])
    const r = runNetwork(m, { duration: WEEK - 1, seed: 1 })
    expect(r.exited.done).toBe(r.arrived)
  })
})
