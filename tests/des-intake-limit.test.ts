/**
 * SIM-117 (REQ-049): a limit on the new work a step takes in a day or week, and the three
 * things that can happen to the rest: taken anyway, held before the step, or diverted.
 */
import { describe, it, expect } from 'vitest'
import { constant as deterministic, exponential } from '../src/simulation/des/distributions'
import { runNetwork, validateNetwork, type IntakeLimit, type NetworkModel, type NetworkResult, type StepConfig } from '../src/simulation/des/network'
import { runReplications } from '../src/simulation/des/run-summary'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'
import { MON_TO_FRI, type ShiftTemplate } from '../src/simulation/des/calendar'

const DAY = 1440
const HOUR = 60
const office = (headcount: number): ShiftTemplate[] => [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount }]

/** One item an hour, on the hour from 01:00, into a step that takes no time to speak of. */
function shop(limit?: IntakeLimit, step: Partial<StepConfig> = {}): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival: deterministic(HOUR), routes: [{ to: 'work', share: 100 }] }],
    steps: [
      { id: 'work', servers: 5, service: deterministic(1), routes: [{ to: 'done', share: 100 }], intakeLimit: limit, ...step },
      { id: 'outside', unlimited: true, service: deterministic(3 * DAY), routes: [{ to: 'done', share: 100 }] },
    ],
    exits: ['done', 'gone'],
    defaultShrinkage: NO_SHRINKAGE,
  }
}

const total = (x: Record<string, number>): number => Object.values(x).reduce((a, b) => a + b, 0)

/** Nothing is lost: at the limit, and over the whole network. */
function expectConserved(r: NetworkResult): void {
  for (const s of Object.values(r.steps)) expect(s.newTaken + s.heldAtEnd + s.diverted).toBe(s.newOffered)
  expect(total(r.exited) + r.workInProgressAtEnd).toBe(r.arrived)
}

describe('intake limit (REQ-049)', () => {
  // The run stops just short of 5 days, so each day has the arrivals of 00:00 to 23:00 (day 1 starts at 01:00).
  const cfg = { duration: 5 * DAY - 1, seed: 1, bucketMinutes: DAY }
  const arrivals = 5 * 24 - 1

  it('takes the extra anyway and counts it as over the limit', () => {
    const r = runNetwork(shop({ count: 10, per: 'day', whenFull: 'accept' }), cfg)
    expect(r.arrived).toBe(arrivals)
    expect(r.steps.work).toMatchObject({ newOffered: arrivals, newTaken: arrivals, overLimit: arrivals - 50, held: 0, diverted: 0, arrived: arrivals })
    expectConserved(r)
    // The label is all that differs: the work itself runs as it does without a limit.
    const free = runNetwork(shop(), cfg)
    expect({ ...r.steps.work, newOffered: 0, newTaken: 0, overLimit: 0 }).toEqual(free.steps.work)
    expect(r.timeline).toEqual(free.timeline)
  })

  it('holds the extra, lets the oldest in first each day, and says where it waits', () => {
    const r = runNetwork(shop({ count: 10, per: 'day', whenFull: 'hold' }), cfg)
    expect(r.steps.work).toMatchObject({ newOffered: arrivals, newTaken: 50, arrived: 50, heldAtEnd: arrivals - 50, overLimit: 0 })
    expect(r.heldFrom).toEqual({ work: { in: arrivals - 50 } })
    // Day 1 takes the items of 01:00 to 10:00; each later midnight lets in the next 10.
    expect(r.timeline!.steps.work.heldAtEnd).toEqual([13, 27, 41, 55, 69])
    expect(r.timeline!.openAtEnd[4]).toBe(r.workInProgressAtEnd)
    // The items let in arrived at 11:00 to 20:00 on day 1, then the 10 after each time.
    let sum = 0
    for (let k = 0; k < 40; k++) sum += (1 + Math.floor(k / 10)) * DAY - (11 + k) * HOUR
    expect(r.steps.work.meanHeldTime).toBeCloseTo(sum / 40, 9)
    expect(r.steps.work.meanWait).toBeLessThan(5)
    expectConserved(r)
  })

  it('takes work that comes back after being diverted, and charges for it once', () => {
    const m = shop({ count: 10, per: 'day', whenFull: 'divert', divertTo: 'outside', costPerItem: 50 })
    m.steps[1] = { ...m.steps[1], service: deterministic(HOUR), routes: [{ to: 'work', share: 100 }] }
    const r = runNetwork(m, cfg)
    expect(r.steps.work).toMatchObject({ newOffered: arrivals, newTaken: 50, diverted: arrivals - 50, divertedCost: 50 * (arrivals - 50) })
    expect(r.steps.work.arrived).toBeGreaterThan(50)
    expectConserved(r)
  })

  it('never takes more than the limit with random arrivals, whenever the shift and the run start', () => {
    // 28 days from any weekday hold 20 working days; a run that starts mid-shift or ends in one adds at most 1.
    for (const [start, end] of [['14:00', '22:00'], ['18:00', '02:00'], ['22:00', '06:00']]) {
      const [h] = start.split(':').map(Number)
      for (const startDate of ['2027-01-05', '2027-01-06']) {
        for (const whenFull of ['divert', 'accept'] as const) {
          const m = shop({ count: 10, per: 'day', dayStart: h * HOUR, whenFull, ...(whenFull === 'divert' ? { divertTo: 'outside' } : {}) },
            { servers: undefined, shifts: [{ name: 'Late', start, end, days: MON_TO_FRI, headcount: 5 }] })
          m.sources[0] = { ...m.sources[0], interarrival: exponential(20) }
          const r = runNetwork(m, { duration: 28 * DAY, seed: 3, startDate })
          const within = r.steps.work.newTaken - r.steps.work.overLimit
          expect(within).toBeGreaterThanOrEqual(200)
          expect(within).toBeLessThanOrEqual(210)
        }
      }
    }
  })

  it('diverts the extra to an unlimited step, at a cost per item', () => {
    const r = runNetwork(shop({ count: 10, per: 'day', whenFull: 'divert', divertTo: 'outside', costPerItem: 50 }), cfg)
    expect(r.steps.work).toMatchObject({ newOffered: arrivals, newTaken: 50, arrived: 50, diverted: arrivals - 50, divertedCost: 50 * (arrivals - 50) })
    // Everyone outside starts at once, however many there are.
    expect(r.steps.outside).toMatchObject({ arrived: arrivals - 50, meanWait: 0, waitingAtEnd: 0, utilisation: 1 })
    expectConserved(r)
  })

  it('can divert straight to an exit', () => {
    const r = runNetwork(shop({ count: 10, per: 'day', whenFull: 'divert', divertTo: 'gone' }), cfg)
    expect(r.exited.gone).toBe(arrivals - 50)
    expect(r.steps.work.divertedCost).toBe(0)
    expectConserved(r)
  })

  it('a limit that is never reached changes nothing', () => {
    const plain = runNetwork(shop(), cfg)
    for (const whenFull of ['accept', 'hold'] as const) {
      const r = runNetwork(shop({ count: 1000, per: 'day', whenFull }), cfg)
      expect(r.exited).toEqual(plain.exited)
      expect(r.meanTimeInNetwork).toBe(plain.meanTimeInNetwork)
      expect(r.steps.work.meanWait).toBe(plain.steps.work.meanWait)
    }
  })

  it('a weekly limit starts again on Monday, whatever day the run starts', () => {
    // From Thursday, December 31, 2026: Monday is day 5.
    const r = runNetwork(shop({ count: 20, per: 'week', whenFull: 'hold' }), { ...cfg, duration: 8 * DAY - 1, startDate: '2026-12-31' })
    expect(r.timeline!.steps.work.arrived).toEqual([20, 0, 0, 0, 20, 0, 0, 0])
  })

  it('work arriving outside working hours counts toward the next working day', () => {
    // Friday from 00:00. Hourly arrivals up to 16:00 are Friday's; 17:00 on Friday to Monday 16:00 are Monday's.
    const r = runNetwork(shop({ count: 30, per: 'day', whenFull: 'accept' }, { servers: undefined, shifts: office(5) }), {
      ...cfg, duration: 3 * DAY + 17 * HOUR - 1, startDate: '2027-01-01',
    })
    expect(r.arrived).toBe(16 + 72)
    expect(r.steps.work.overLimit).toBe(72 - 30)
  })

  it('held work is let in when people start, not at midnight', () => {
    const r = runNetwork(shop({ count: 10, per: 'day', whenFull: 'hold' }, { servers: undefined, shifts: office(5) }), {
      ...cfg, duration: 2 * DAY - 1, bucketMinutes: HOUR,
    })
    const { arrived } = r.timeline!.steps.work
    // Monday's 10 places go to the items of 01:00 to 10:00; Tuesday's open at 09:00.
    expect(arrived.map((n, hour) => (n > 0 ? hour : -1)).filter((h) => h > 10)).toEqual([33])
    expect(arrived[33]).toBe(10)
  })

  it('a night shift is one day when the day starts with the shift', () => {
    const night: ShiftTemplate[] = [{ name: 'Night', start: '22:00', end: '06:00', days: MON_TO_FRI, headcount: 5 }]
    const run = (dayStart?: number): number => runNetwork(
      shop({ count: 4, per: 'day', whenFull: 'hold', dayStart }, { servers: undefined, shifts: night }), { duration: 7 * DAY - 1, seed: 1 },
    ).steps.work.newTaken
    // Five shifts. Counting from midnight cuts each in two, Monday evening to Saturday morning.
    expect(run(22 * HOUR)).toBe(5 * 4)
    expect(run()).toBe(6 * 4)
  })

  it('work that comes back is not new, so it is never stopped', () => {
    const m = shop({ count: 10, per: 'day', whenFull: 'hold' })
    m.steps[0].routes = [{ to: 'work', share: 40, rework: true }, { to: 'work', share: 20, wait: deterministic(DAY) }, { to: 'done', share: 40 }]
    const r = runNetwork(m, cfg)
    expect(r.steps.work.newTaken).toBe(50)
    expect(r.steps.work.arrived).toBeGreaterThan(80)
    expect(r.steps.work.arrived).toBe(50 + r.steps.work.reworkArrived + r.steps.work.arrivedAfterWait)
    expectConserved(r)
  })

  it('work already open at the step uses up none of the limit', () => {
    const m = shop({ count: 10, per: 'day', whenFull: 'hold' })
    m.startingInventory = [{ at: 'work', count: 30 }, { at: 'work', count: 5, waitRemaining: deterministic(HOUR) }]
    const r = runNetwork(m, cfg)
    expect(r.steps.work.newTaken).toBe(50)
    expect(r.steps.work.completed).toBe(50 + 35)
  })

  it('stays conserved by type with random work, children, contacts and two limits in a row', () => {
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: exponential(12), mix: [{ type: 'a', share: 70 }, { type: 'b', share: 30 }], routes: [{ to: 'first', share: 100 }] }],
      steps: [
        { id: 'first', servers: 3, service: exponential(15), routes: [{ to: 'second', share: 100, spawn: { children: [{ to: 'second' }] } }], intakeLimit: { count: 100, per: 'day', whenFull: 'divert', divertTo: 'outside', costPerItem: 7 } },
        { id: 'second', shifts: office(9), service: exponential(20), routes: [{ to: 'first', share: 10, rework: true }, { to: 'done', share: 90 }], intakeLimit: { count: 120, per: 'day', whenFull: 'hold' } },
        { id: 'outside', unlimited: true, service: exponential(DAY), routes: [{ to: 'second', share: 100 }] },
      ],
      exits: ['done'],
      workTypes: ['a', 'b'],
      failureDemand: { perItemPerMinute: 1 / 5000, handledBy: 'first', contact: deterministic(3) },
    }
    const r = runNetwork(m, { duration: 21 * DAY, seed: 4, bucketMinutes: DAY })
    for (const s of Object.values(r.steps)) expect(s.newTaken + s.heldAtEnd + s.diverted).toBe(s.newOffered)
    expect(r.steps.first.diverted).toBeGreaterThan(0)
    expect(r.steps.second.heldAtEnd).toBeGreaterThan(0)
    expect(r.steps.first.divertedCost).toBe(7 * r.steps.first.diverted)
    expect(total(r.heldFrom!.second)).toBe(r.steps.second.heldAtEnd)
    expect(Object.keys(r.heldFrom!.second).every((id) => id === 'first' || id === 'outside')).toBe(true)
    expect(r.arrived + r.spawn!.spawned).toBe(total(r.exited) + total(r.spawn!.childrenExited) + r.workInProgressAtEnd)
    let open = 0
    for (const t of Object.values(r.workTypes!)) {
      expect(t.arrived + t.spawned).toBe(total(t.exited) + total(t.childrenExited) + t.workInProgressAtEnd)
      open += t.workInProgressAtEnd
    }
    expect(open).toBe(r.workInProgressAtEnd)
    expect(r.timeline!.openAtEnd[20]).toBe(r.workInProgressAtEnd)
    expect(runNetwork(m, { duration: 21 * DAY, seed: 4, bucketMinutes: DAY })).toEqual(r)
  })

  it('reports every figure as a range, with held work by day and by where it waits', () => {
    const m = shop({ count: 10, per: 'day', whenFull: 'hold' })
    m.sources[0].interarrival = exponential(HOUR)
    const s = runReplications(m, { duration: 5 * DAY, replications: 10 })
    expect(s.steps.work.heldByDay).toHaveLength(5)
    expect(s.steps.work.heldFrom!.in).toEqual(s.steps.work.heldAtEnd)
    expect(s.steps.work.heldAtEnd.p90).toBeGreaterThan(s.steps.work.heldAtEnd.p10)
    expect(s.steps.outside.heldByDay).toBeUndefined()
    expect(s.steps.outside.overload.runsFallingBehind).toBe(0)
  })
})

describe('intake limit checks', () => {
  const problems = (limit: IntakeLimit, step: Partial<StepConfig> = {}): string[] => validateNetwork(shop(limit, step)).map((i) => i.path)

  it('refuses values that make no sense', () => {
    expect(problems({ count: 1.5, per: 'day', whenFull: 'hold' })).toEqual(['steps[0].intakeLimit.count'])
    expect(problems({ count: 0, per: 'day', whenFull: 'hold' })).toEqual(['steps[0].intakeLimit.count'])
    expect(problems({ count: 1, per: 'month' as 'day', whenFull: 'hold' })).toEqual(['steps[0].intakeLimit.per'])
    expect(problems({ count: 1, per: 'day', whenFull: 'x' as 'hold' })).toEqual(['steps[0].intakeLimit.whenFull'])
    expect(problems({ count: 1, per: 'day', whenFull: 'hold', dayStart: 1440 })).toEqual(['steps[0].intakeLimit.dayStart'])
    expect(problems({ count: 1, per: 'day', whenFull: 'hold', divertTo: 'gone' })).toEqual(['steps[0].intakeLimit.divertTo'])
    expect(problems({ count: 1, per: 'day', whenFull: 'divert' })).toEqual(['steps[0].intakeLimit.divertTo'])
    expect(problems({ count: 1, per: 'day', whenFull: 'divert', divertTo: 'in' })).toEqual(['steps[0].intakeLimit.divertTo'])
    expect(problems({ count: 1, per: 'day', whenFull: 'divert', divertTo: 'gone', costPerItem: -1 })).toEqual(['steps[0].intakeLimit.costPerItem'])
  })

  it('refuses full steps that divert to each other, which would never end', () => {
    expect(problems({ count: 1, per: 'day', whenFull: 'divert', divertTo: 'work' })).toEqual(['steps[0].intakeLimit.divertTo'])
    const m = shop({ count: 1, per: 'day', whenFull: 'divert', divertTo: 'outside' })
    m.steps[1].intakeLimit = { count: 1, per: 'day', whenFull: 'divert', divertTo: 'work' }
    expect(validateNetwork(m)).toHaveLength(2)
  })

  it('checks that diverted work can finish too', () => {
    const m = shop({ count: 1, per: 'day', whenFull: 'divert', divertTo: 'outside' })
    m.steps[1].routes = [{ to: 'outside', share: 100 }]
    expect(validateNetwork(m).map((i) => i.message)).toEqual(['work at "outside" can never reach an exit'])
  })

  it('an unlimited step has no people to set', () => {
    expect(problems({ count: 1, per: 'day', whenFull: 'hold' }, { unlimited: true })).toEqual(['steps[0]'])
  })
})
