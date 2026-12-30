/** SIM-56: who every wait is waiting on (REQ-042). Party names here are made up, as in any model. */
import { describe, it, expect } from 'vitest'
import { constant, exponential, lognormal } from '../src/simulation/des/distributions'
import { MINUTES_PER_DAY as DAY, MINUTES_PER_WEEK as WEEK, MON_TO_FRI } from '../src/simulation/des/calendar'
import { runNetwork, validateNetwork, type NetworkModel, type TimeSplit } from '../src/simulation/des/network'
import { mmc } from '../src/simulation/des/queueing-theory'
import { replicate } from '../src/simulation/des/replications'
import { runReplications } from '../src/simulation/des/run-summary'
import { DEFAULT_SHRINKAGE, NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const done = [{ to: 'done', share: 100 }]
/** The first item after the given minutes, and no more. */
const once = (minutes: number) => { let sent = false; return () => (sent ? Infinity : ((sent = true), minutes)) }
const wait = (t: TimeSplit, kind: string, party?: string, reason?: string): number =>
  t.waits.find((w) => w.kind === kind && w.party === party && w.reason === reason)!.minutes
const total = (t: TimeSplit): number => t.touch + t.waits.reduce((n, w) => n + w.minutes, 0)

describe('one item, by hand', () => {
  it('charges every minute to the work or to whoever it is waiting on', () => {
    // Arrives 16:30 Monday and is started at once (100 min). Stopped at 17:15, with 55 to go,
    // and done at 09:55 on Tuesday. Then 3 days for papers and a day at the garage.
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: once(16.5 * 60), routes: [{ to: 'desk', share: 100 }] }],
      steps: [
        { id: 'desk', shifts: [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 1 }], service: constant(100), routes: [{ to: 'garage', share: 100, wait: constant(3 * DAY), waitingOn: { party: 'client', reason: 'papers' } }] },
        { id: 'garage', unlimited: true, doneBy: { party: 'supplier', reason: 'repair' }, service: constant(DAY), routes: done },
      ],
      exits: ['done'], ownParty: 'us', defaultShrinkage: NO_SHRINKAGE,
    }
    const { timeSplit: t, meanTimeInNetwork } = runNetwork(m, { duration: WEEK, seed: 1 })
    expect(t).toEqual({
      finished: 1, touch: 100,
      waits: [
        { kind: 'queue', party: 'us', minutes: DAY - (17.25 - 9) * 60 },
        { kind: 'outside', party: 'supplier', reason: 'repair', minutes: DAY },
        { kind: 'outside', party: 'client', reason: 'papers', minutes: 3 * DAY },
      ],
    })
    expect(total(t)).toBe(meanTimeInNetwork)
  })

  it('a chase loop counts each round as the client, the contact as work and its queue as ours', () => {
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: once(1), routes: [{ to: 'a', share: 100 }] }],
      steps: [{ id: 'a', servers: 1, service: constant(10), routes: [{
        to: 'b', share: 100, wait: constant(500), waitingOn: { party: 'client' },
        chase: { by: 'a', contact: constant(5), responsePercent: 0, attempts: 3, giveUpTo: 'done' },
      }] }, { id: 'b', servers: 1, service: constant(1), routes: done }],
      exits: ['done'], defaultShrinkage: NO_SHRINKAGE,
    }
    const { timeSplit: t } = runNetwork(m, { duration: 2000, seed: 1 })
    expect(t.touch).toBe(20)
    expect(wait(t, 'outside', 'client')).toBe(1500)
    expect(wait(t, 'queue')).toBe(0)
  })

  it('time held before a full step is waiting on us, and so is a queue at child work', () => {
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: constant(100), routes: [{ to: 'a', share: 100 }] }],
      steps: [
        { id: 'a', servers: 1, service: constant(10), intakeLimit: { count: 1, per: 'day', whenFull: 'hold' }, routes: [{ to: 'done', share: 100, spawn: { children: [{ to: 'c' }] } }] },
        { id: 'c', servers: 1, service: constant(30), routes: done },
      ],
      exits: ['done'], defaultShrinkage: NO_SHRINKAGE,
    }
    // Two finish: the first at once, the second (made at 200) held until midnight.
    const { timeSplit: t } = runNetwork(m, { duration: DAY + 100, seed: 1 })
    expect(t.finished).toBe(2)
    // 10 minutes at a and 30 on the child.
    expect(t.touch).toBe(40)
    expect(wait(t, 'queue')).toBe((DAY - 200) / 2)
  })

  it('waiting for child work follows the child that ends the wait, for every join rule', () => {
    const m = (join: 'all' | 'any' | { atLeast: number }): NetworkModel => ({
      sources: [{ id: 'in', interarrival: once(1), routes: [{ to: 'a', share: 100 }] }],
      steps: [
        { id: 'a', servers: 1, service: constant(10), routes: [{ to: 'done', share: 100, spawn: { join, children: [
          { to: 'x', wait: constant(100), waitingOn: { party: 'client' } },
          { to: 'x', wait: constant(300), waitingOn: { party: 'supplier' } },
          { to: 'x', wait: constant(500) },
        ] } }] },
        { id: 'x', servers: 1, service: constant(20), routes: [{ to: 'done', share: 100 }] },
      ],
      exits: ['done'], ownParty: 'us', defaultShrinkage: NO_SHRINKAGE,
    })
    const split = (join: Parameters<typeof m>[0]) => {
      const r = runNetwork(m(join), { duration: 1000, seed: 1 })
      expect(total(r.timeSplit)).toBe(r.meanTimeInNetwork)
      expect(r.timeSplit.touch).toBe(30)
      return ['client', 'supplier', undefined].map((party) => wait(r.timeSplit, 'outside', party))
    }
    expect(split('any')).toEqual([100, 0, 0])
    expect(split({ atLeast: 2 })).toEqual([0, 300, 0])
    expect(split('all')).toEqual([0, 0, 500])
  })

  it('work held before a full outside step waits on whoever does it, also after it was diverted there', () => {
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: constant(100), routes: [{ to: 'a', share: 100 }] }],
      steps: [
        { id: 'a', servers: 1, service: constant(10), intakeLimit: { count: 1, per: 'week', whenFull: 'divert', divertTo: 'garage' }, routes: done },
        { id: 'garage', unlimited: true, doneBy: { party: 'supplier' }, service: constant(30), intakeLimit: { count: 1, per: 'day', whenFull: 'hold' }, routes: done },
      ],
      exits: ['done'], ownParty: 'us', defaultShrinkage: NO_SHRINKAGE,
    }
    // Made at 100 (a), 200 (garage) and 300 (held at the garage until midnight).
    const r = runNetwork(m, { duration: DAY + 40, seed: 1 })
    expect(r.timeSplit.finished).toBe(3)
    expect(wait(r.timeSplit, 'queue', 'us')).toBe(0)
    expect(wait(r.timeSplit, 'outside', 'supplier')).toBeCloseTo((30 + DAY - 300 + 30) / 3)
    expect(total(r.timeSplit)).toBeCloseTo(r.meanTimeInNetwork)
  })
})

/** Two types, labels shared between a route and an outside step, an unlabelled wait, shifts and rework. */
const shop = (): NetworkModel => ({
  workTypes: ['quick', 'slow'],
  sources: [{ id: 'in', interarrival: exponential(60), routes: [{ to: 'a', share: 100 }], mix: [{ type: 'quick', share: 70 }, { type: 'slow', share: 30 }] }],
  steps: [
    { id: 'a', shifts: [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 8 }], service: lognormal(40, 1), routes: [
      { to: 'b', share: 60, wait: exponential(DAY), waitByType: { slow: exponential(5 * DAY) }, waitingOn: { party: 'client', reason: 'papers' } },
      { to: 'out', share: 30 },
      { to: 'a', share: 10, rework: true, wait: exponential(DAY) },
    ] },
    { id: 'out', unlimited: true, doneBy: { party: 'client', reason: 'papers' }, service: exponential(DAY), routes: [{ to: 'b', share: 100, wait: constant(60), waitingOn: { party: 'us', reason: 'approval' } }] },
    { id: 'b', servers: 2, service: exponential(20), routes: done },
  ],
  exits: ['done'], ownParty: 'us', defaultShrinkage: DEFAULT_SHRINKAGE,
})

describe('many items', () => {
  it('touch time and waiting by party add up to the lead time, overall and for each work type', () => {
    for (const seed of [1, 2, 3]) {
      const r = runNetwork(shop(), { duration: 8 * WEEK, warmup: WEEK, seed })
      expect(total(r.timeSplit)).toBeCloseTo(r.meanTimeInNetwork, 6)
      const types = Object.values(r.workTypes!)
      for (const t of types) expect(total(t.timeSplit)).toBeCloseTo(t.meanTimeInNetwork, 6)
      expect(types.reduce((n, t) => n + t.timeSplit.finished, 0)).toBe(r.timeSplit.finished)
      expect(wait(r.workTypes!.slow.timeSplit, 'outside', 'client', 'papers')).toBeGreaterThan(2 * wait(r.workTypes!.quick.timeSplit, 'outside', 'client', 'papers'))
      // One entry for each label, and one for the rework wait that has none.
      expect(r.timeSplit.waits.map((w) => [w.kind, w.party, w.reason])).toEqual([
        ['queue', 'us', undefined], ['outside', 'client', 'papers'], ['outside', undefined, undefined], ['outside', 'us', 'approval'],
      ])
    }
  })

  it('labels change nothing else in the results', () => {
    const plain = shop()
    delete plain.ownParty
    for (const s of plain.steps) { delete s.doneBy; for (const r of s.routes) delete r.waitingOn }
    const cfg = { duration: 4 * WEEK, seed: 5, bucketMinutes: DAY }
    const strip = (r: ReturnType<typeof runNetwork>) => JSON.parse(JSON.stringify(r, (k, v) => (k === 'timeSplit' ? undefined : v)))
    expect(strip(runNetwork(plain, cfg))).toEqual(strip(runNetwork(shop(), cfg)))
  })

  it('gives each party its share of the waiting as a range, overall and by work type', () => {
    const s = runReplications(shop(), { duration: 4 * WEEK, replications: 8 })
    expect(Object.keys(s.timeSplitByType!)).toEqual(['quick', 'slow'])
    for (const t of [s.timeSplit, ...Object.values(s.timeSplitByType!)]) {
      expect(t.parties.map((p) => p.party)).toEqual(['us', 'client', undefined])
      expect(t.parties.reduce((n, p) => n + p.share.mean, 0)).toBeCloseTo(1, 9)
      expect(t.parties[0].waits.map((w) => [w.kind, w.reason])).toEqual([['queue', undefined], ['outside', 'approval']])
      expect(t.parties[0].minutes.mean).toBeCloseTo(t.parties[0].waits.reduce((n, w) => n + w.minutes.mean, 0), 6)
      expect(t.parties[1].share.n).toBe(8)
      expect(t.parties[1].share.p10).toBeLessThan(t.parties[1].share.p90)
    }
    expect(s.timeSplit.touch.mean + s.timeSplit.waiting.mean).toBeCloseTo(s.meanTimeInNetwork.mean, 6)
  })

  it('keeps our queues apart from outside waits without a label when we have no name', () => {
    const m = shop()
    delete m.ownParty
    const { parties } = runReplications(m, { duration: 2 * WEEK, replications: 2 }).timeSplit
    expect(parties.map((p) => [p.party, p.waits[0].kind])).toEqual([[undefined, 'queue'], ['client', 'outside'], [undefined, 'outside'], ['us', 'outside']])
  })

  it('has no figures when nothing finished', () => {
    const r = runNetwork(shop(), { duration: 1, seed: 1 })
    expect(r.timeSplit.finished).toBe(0)
    expect(r.timeSplit.touch).toBeNaN()
    expect(runReplications(shop(), { duration: 1, replications: 2 }).timeSplit.parties[0].share.n).toBe(0)
  })

  it('validation: queueing matches M/M/1 and the outside delay its own mean', () => {
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 'a', share: 100 }] }],
      steps: [
        { id: 'a', servers: 1, service: exponential(8), routes: [{ to: 'b', share: 100, wait: exponential(300), waitingOn: { party: 'client' } }] },
        { id: 'b', servers: 1, service: exponential(8), routes: done },
      ],
      exits: ['done'], ownParty: 'us', defaultShrinkage: NO_SHRINKAGE,
    }
    const sim = replicate((seed) => {
      const { timeSplit: t } = runNetwork(m, { duration: 100_000, warmup: 10_000, seed })
      return { touch: t.touch, us: wait(t, 'queue', 'us'), client: wait(t, 'outside', 'client') }
    }, 30)
    const close = (x: { mean: number; ci95: number }, theory: number) => expect(Math.abs(x.mean - theory)).toBeLessThanOrEqual(Math.max(3 * x.ci95, 0.05 * theory))
    close(sim.touch, 16)
    close(sim.us, 2 * mmc(1, 0.1, 1 / 8).meanWait)
    close(sim.client, 300)
  })
})

describe('checks on labels', () => {
  const messages = (change: (m: NetworkModel) => void): string[] => {
    const m = shop()
    change(m)
    return validateNetwork(m).map((i) => `${i.path}: ${i.message}`)
  }
  it('explains each mistake', () => {
    expect(messages(() => {})).toEqual([])
    expect(messages((m) => { m.steps[0].routes[1].waitingOn = { party: 'x' } })).toEqual(['steps[0].routes[1].waitingOn: only applies to a route with an external wait'])
    expect(messages((m) => { m.steps[0].routes[0].waitingOn = { party: '' } })).toEqual(['steps[0].routes[0].waitingOn.party: party must not be empty'])
    expect(messages((m) => { m.steps[1].doneBy = { party: 'x', reason: '' } })).toEqual(['steps[1].doneBy.reason: reason must not be empty (or leave it out)'])
    expect(messages((m) => { m.steps[2].doneBy = { party: 'x' } })).toEqual(['steps[2].doneBy: only applies to an unlimited step'])
    expect(messages((m) => { m.steps[1].doneBy = null as never })).toEqual(['steps[1].doneBy: must be an object with a party and maybe a reason'])
    expect(messages((m) => { m.steps[2].routes = [{ to: 'done', share: 100, spawn: { children: [{ to: 'done', waitingOn: { party: 'x' } }] } }] })).toEqual(['steps[2].routes[0].spawn.children[0].waitingOn: only applies to a child with an external wait'])
    expect(messages((m) => { m.ownParty = 5 as never })).toEqual(['ownParty: must not be empty (or leave it out)'])
    expect(messages((m) => { m.ownParty = '' })).toEqual(['ownParty: must not be empty (or leave it out)'])
  })
})
