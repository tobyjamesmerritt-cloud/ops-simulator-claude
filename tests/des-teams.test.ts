/** SIM-53: a team of workers shared by several steps (REQ-012). */
import { describe, it, expect } from 'vitest'
import { constant, exponential, lognormal } from '../src/simulation/des/distributions'
import { MINUTES_PER_DAY as DAY, MINUTES_PER_WEEK as WEEK, MON_TO_FRI, type ShiftTemplate } from '../src/simulation/des/calendar'
import {
  runNetwork, shrinkageWarnings, validateNetwork, type NetworkModel, type SourceConfig, type StepConfig, type TeamConfig,
} from '../src/simulation/des/network'
import { detectOverload, runReplications } from '../src/simulation/des/run-summary'
import { DEFAULT_SHRINKAGE, NO_SHRINKAGE } from '../src/simulation/des/shrinkage'
import { validateStaffingSearch } from '../src/simulation/des/staffing'

const done = [{ to: 'done', share: 100 }]
const dayShift = (headcount: number): ShiftTemplate[] => [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount }]

/** One item at each of the given times (minutes). */
const at = (id: string, to: string, ...times: number[]): SourceConfig => {
  let i = 0
  return { id, interarrival: () => (i < times.length ? times[i] - (i++ > 0 ? times[i - 2] : 0) : Infinity), routes: [{ to, share: 100 }] }
}

const model = (team: Partial<TeamConfig>, steps: StepConfig[], sources: SourceConfig[]): NetworkModel => ({
  sources, steps, teams: [{ id: 'team', ...team }], exits: ['done'], defaultShrinkage: NO_SHRINKAGE,
})

describe('a team that does one step', () => {
  const own: NetworkModel = {
    sources: [{ id: 'in', interarrival: exponential(9), routes: [{ to: 'a', share: 100 }] }],
    steps: [
      { id: 'a', shifts: dayShift(5), shiftEndCutoffMinutes: 5, service: lognormal(40, 1), routes: [{ to: 'b', share: 80 }, { to: 'a', share: 20, rework: true }], queueOrder: 'rework-first' },
      { id: 'b', servers: 2, service: exponential(15), shrinkage: { components: [{ name: 'Breaks', percent: 15, type: 'off-work' }] }, routes: done },
    ],
    exits: ['done'],
    defaultShrinkage: DEFAULT_SHRINKAGE,
  }
  /** The same steps, each done by a team that does nothing else. */
  const asTeams: NetworkModel = {
    ...own,
    teams: own.steps.map(({ id, servers, shifts, shiftEndCutoffMinutes, shrinkage }) => ({ id: `team-${id}`, servers, shifts, shiftEndCutoffMinutes, shrinkage })),
    steps: own.steps.map(({ servers: _s, shifts: _h, shiftEndCutoffMinutes: _c, shrinkage: _k, ...s }) => ({ ...s, team: `team-${s.id}` })),
  }

  it('gives exactly the results of the step with its own workers', () => {
    for (const seed of [1, 2, 3]) {
      const cfg = { duration: 4 * WEEK, warmup: WEEK, seed, bucketMinutes: DAY }
      const { teams, ...r } = runNetwork(asTeams, cfg)
      expect(r).toEqual(runNetwork(own, cfg))
      expect(r.steps.a.cutOffs).toBeGreaterThan(0)
      for (const s of ['a', 'b']) expect(r.steps[s]).toMatchObject(teams![`team-${s}`])
    }
  })
})

describe('a team that does several steps', () => {
  const step = (id: string, minutes: number, more: Partial<StepConfig> = {}): StepConfig => ({ id, team: 'team', service: constant(minutes), routes: done, ...more })

  it('works on one item at a time for each person, whichever step it is at', () => {
    const m = model({ servers: 1 }, [step('a', 30), step('b', 30)], [at('x', 'a', 10), at('y', 'b', 10)])
    const r = runNetwork(m, { duration: 100, seed: 1 })
    expect([r.steps.a.meanWait, r.steps.b.meanWait]).toEqual([0, 30])
    expect(r.teams!.team.utilisation).toBeCloseTo(0.6)
    expect(r.steps.a.utilisation + r.steps.b.utilisation).toBeCloseTo(0.6)
  })

  it('takes the oldest item next, across its steps', () => {
    // Busy until 50 at a. Waiting then: b since 20, a since 30. b goes first.
    const m = model({ servers: 1 }, [step('a', 50), step('b', 10)], [at('x', 'a', 0, 30), at('y', 'b', 20)])
    const r = runNetwork(m, { duration: 200, seed: 1 })
    expect(r.steps.b.meanWait).toBe(30)
    expect(r.steps.a.meanWait).toBe(15) // 0 and 60 - 30
  })

  it('gives an item that moves on its place in line, so the oldest goes first through every step', () => {
    // x and y arrive together at a. x goes on to b at 10, and is older than y.
    const m = model({ servers: 1 }, [step('a', 10, { routes: [{ to: 'b', share: 100 }] }), step('b', 10)], [at('x', 'a', 0, 1)])
    const r = runNetwork(m, { duration: 200, seed: 1 })
    expect(r.steps.b.meanWait).toBe(0)
    expect(r.steps.a.meanWait).toBe((0 + 19) / 2)
  })

  it('weighs work that turns up at the same moment by age, in any order of the steps', () => {
    for (const order of [['a', 'b'], ['b', 'a']]) {
      const m = {
        ...model({ servers: 1 }, order.map((id) => step(id, 10)), [at('none', 'a')]),
        startingInventory: order.map((id) => ({ at: id, count: 1, age: constant(id === 'b' ? 100 : 5) })),
      }
      const r = runNetwork(m, { duration: 100, seed: 1 })
      expect([r.steps.a.meanWait, r.steps.b.meanWait]).toEqual([10, 0])
    }
  })

  it('takes the steps in its priority first, whatever the age, and the rest by age', () => {
    // Busy until 50. Waiting then, oldest first: c since 10, a since 20, b since 30.
    const sources = () => [at('w', 'a', 0, 20), at('x', 'b', 30), at('y', 'c', 10)]
    const steps = [step('a', 50), step('b', 10), step('c', 10)]
    const waits = (priority?: string[]) => {
      const { a, b, c } = runNetwork(model({ servers: 1, priority }, steps, sources()), { duration: 500, seed: 1 }).steps
      return [a.meanWait * 2, b.meanWait, c.meanWait]
    }
    expect(waits()).toEqual([40, 80, 40])
    expect(waits([])).toEqual(waits())
    expect(waits(['b'])).toEqual([50, 20, 50])
    expect(waits(['b', 'a'])).toEqual([40, 20, 100])
  })

  it('takes work stopped at the same moment by priority and then by age, in any order of the steps', () => {
    // Two people on Monday, one on Tuesday. Both have an item in hand at 17:00; b's is older.
    const waits = (order: string[], priority?: string[]) => {
      const shifts: ShiftTemplate[] = [
        { name: 'Mon', start: '09:00', end: '17:00', days: ['mon'], headcount: 2 },
        { name: 'Tue', start: '09:00', end: '17:00', days: ['tue'], headcount: 1 },
      ]
      const m = model({ shifts, shiftEndCutoffMinutes: 0, priority }, order.map((id) => step(id, 200)), [at('x', 'a', 16 * 60 + 1), at('y', 'b', 16 * 60)])
      const r = runNetwork(m, { duration: DAY + 13 * 60, seed: 1 }) // Only one is done by 13:00.
      return [r.steps.a.completed, r.steps.b.completed]
    }
    for (const order of [['a', 'b'], ['b', 'a']]) {
      expect(waits(order)).toEqual([0, 1])
      expect(waits(order, ['a'])).toEqual([1, 0])
    }
  })

  it('has people who start at different times (SIM-125)', () => {
    const shifts: ShiftTemplate[] = [
      { name: 'Early', start: '08:00', end: '16:00', days: MON_TO_FRI, headcount: 6 },
      { name: 'Late', start: '12:00', end: '20:00', days: MON_TO_FRI, headcount: 4 },
    ]
    // Twenty items at 07:00, an hour each: 6 at 8, 9, 10 and 11, less the 4 that are not there.
    const m = model({ shifts }, [step('a', 60), step('b', 60)], [at('x', 'a', ...Array<number>(20).fill(7 * 60)), at('y', 'b', ...Array<number>(14).fill(7 * 60))])
    const r = runNetwork(m, { duration: DAY, seed: 1, bucketMinutes: 60 })
    const hourly = r.timeline!.steps.a.busyMinutes.map((v, i) => (v + r.timeline!.steps.b.busyMinutes[i]) / 60)
    expect(hourly.slice(7, 14)).toEqual([0, 6, 6, 6, 6, 10, 0])
    expect(r.teams!.team.rosteredMinutes).toBe(80 * 60)
  })

  it('goes back to work stopped at the end of the shift before anything else', () => {
    // x is made at 16:06, spends 30 minutes elsewhere and reaches a at 16:36. By then y, made
    // at 16:30, is in hand at b. It needs 100 minutes, so it is stopped at 17:15 with 55 left.
    // On Tuesday y still goes first, although x is older.
    const m = model({ shifts: dayShift(1) }, [step('a', 60), step('b', 100), { id: 'elsewhere', servers: 1, service: constant(30), routes: [{ to: 'a', share: 100 }] }], [at('y', 'b', 16.5 * 60), at('x', 'elsewhere', 16.1 * 60)])
    const r = runNetwork(m, { duration: 2 * DAY, seed: 1, bucketMinutes: DAY })
    expect(r.steps.b.cutOffs).toBe(1)
    expect(r.teams!.team.cutOffs).toBe(1)
    expect(r.steps.a.meanWait).toBeCloseTo(DAY + 9 * 60 + 55 - 16.6 * 60)
    expect([r.steps.a.completed, r.steps.b.completed]).toEqual([1, 1])
  })

  it('at the end of a shift, stops as many items as there are people over', () => {
    const m = model({ shifts: dayShift(2) }, [step('a', 300), step('b', 300)], [at('x', 'a', 15 * 60), at('y', 'b', 15 * 60)])
    const r = runNetwork(m, { duration: DAY, seed: 1 })
    expect([r.steps.a.cutOffs, r.steps.b.cutOffs, r.teams!.team.cutOffs]).toEqual([1, 1, 2])
    expect(r.steps.a.overrunMinutes).toBeCloseTo(15)
    expect(r.teams!.team.overrunMinutes).toBeCloseTo(30)
  })

  const busyShop = (headcount: number): NetworkModel => model(
    { shifts: dayShift(headcount), shrinkage: DEFAULT_SHRINKAGE },
    [step('a', 20, { service: exponential(20), routes: [{ to: 'b', share: 100 }] }), step('b', 40, { service: lognormal(40, 1), routes: [{ to: 'done', share: 90 }, { to: 'a', share: 10, rework: true }] })],
    [{ id: 'in', interarrival: exponential(20), routes: [{ to: 'a', share: 100 }] }],
  )

  it('loses no work, adds up to the team, and gives the same answer for the same seed', () => {
    for (const headcount of [6, 20]) {
      const cfg = { duration: 6 * WEEK, warmup: WEEK, seed: 7, bucketMinutes: DAY }
      const r = runNetwork(busyShop(headcount), cfg)
      expect(runNetwork(busyShop(headcount), cfg)).toEqual(r)
      const { a, b } = r.steps
      const t = r.teams!.team
      expect(r.arrived).toBe(r.exited.done + r.workInProgressAtEnd)
      for (const s of [a, b]) {
        expect(s.arrived).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd)
        expect([s.rosteredMinutes, s.availableMinutes, s.absenceMinutes, s.offWorkMinutes])
          .toEqual([t.rosteredMinutes, t.availableMinutes, t.absenceMinutes, t.offWorkMinutes])
      }
      expect(a.utilisation + b.utilisation).toBeCloseTo(t.utilisation, 9)
      expect(a.utilisationOfRostered + b.utilisationOfRostered).toBeCloseTo(t.utilisationOfRostered, 9)
      expect(a.overrunMinutes + b.overrunMinutes).toBeCloseTo(t.overrunMinutes, 6)
      expect(a.lateFinishMinutes + b.lateFinishMinutes).toBeCloseTo(t.lateFinishMinutes, 6)
      expect(t.waitingAtEnd).toBe(a.waitingAtEnd + b.waitingAtEnd)
      expect(t.utilisation).toBeLessThanOrEqual(1 + 1e-9)
      expect(t.absenceMinutes).toBeGreaterThan(0)
    }
  })

  it('a step falls behind when its team has no time left for it', () => {
    const behind = (headcount: number) => {
      // Ends on a Friday at 17:00, so there is no work left from a weekend.
      const r = runNetwork(busyShop(headcount), { duration: 5 * WEEK + 4 * DAY + 17 * 60, seed: 7, bucketMinutes: DAY })
      return detectOverload(r.timeline!, 10, busyShop(headcount))
    }
    const short = behind(6)
    expect(short.a.fallingBehind || short.b.fallingBehind).toBe(true)
    const plenty = behind(20)
    expect([plenty.a.minutesToClear, plenty.b.minutesToClear]).toEqual([0, 0])
  })

  it('is found short of people however many steps share it', () => {
    // 20% more work than one person can do, split over 1, 2, 4 or 8 steps.
    const short = (n: number, load = 1.2) => {
      const ids = Array.from({ length: n }, (_, i) => `s${i}`)
      return runReplications(model(
        { servers: 1 }, ids.map((id) => step(id, 10, { service: exponential(10) })),
        ids.map((id) => ({ id: `in-${id}`, interarrival: exponential((10 * n) / load), routes: [{ to: id, share: 100 }] })),
      ), { duration: 30 * DAY, replications: 10 })
    }
    for (const n of [1, 2, 4, 8]) {
      const s = short(n)
      expect(s.teams!.team.overload.runsFallingBehind).toBe(10)
      expect(s.teams!.team.overload.neededPerDay.p50 / s.teams!.team.overload.workablePerDay.p50).toBeCloseTo(1.2, 1)
      expect(Math.max(...Object.values(s.steps).map((x) => x.overload.runsFallingBehind))).toBe(10)
      expect(short(n, 0.6).teams!.team.overload.runsFallingBehind).toBe(0)
    }
  })

  it('makes a new item wait for all that the team has waiting, when the oldest goes first', () => {
    const m = model({ servers: 1 }, [step('a', 10), step('b', 100)], [at('x', 'a', 0), at('y', 'b', ...Array<number>(20).fill(1))])
    const r = runNetwork(m, { duration: 1000, seed: 1, bucketMinutes: DAY })
    const o = detectOverload(r.timeline!, 10, m)
    expect(o.a.minutesToClear).toBeCloseTo(1000)
    expect(o.b.minutesToClear).toBe(o.a.minutesToClear)
    expect([o.a.fallingBehind, o.b.fallingBehind]).toEqual([false, true])
  })

  it('does not call a step behind when it always goes first in a team that is short of time', () => {
    const s = runReplications(model(
      { shifts: dayShift(10), priority: ['hot'] }, [step('hot', 10), step('cold', 60)],
      [{ id: 'h', interarrival: exponential(DAY), routes: [{ to: 'hot', share: 100 }] }, { id: 'c', interarrival: exponential(15), routes: [{ to: 'cold', share: 100 }] }],
    ), { duration: 28 * DAY, replications: 10 })
    expect(s.steps.hot.overload.runsFallingBehind).toBe(0)
    expect(s.steps.hot.overload.minutesToClear.p90).toBeLessThan(60)
    expect(s.steps.cold.overload.runsFallingBehind).toBe(10)
    expect(s.teams!.team.overload.runsFallingBehind).toBe(10)
  })

  it('does not call a team behind for work that was there at the start', () => {
    const m = { ...model({ shifts: dayShift(1) }, [step('a', 10), step('b', 10)], [at('none', 'a')]), startingInventory: [{ at: 'a', count: 5 }] }
    const s = runReplications(m, { duration: 2 * DAY, replications: 2, startDate: '2027-01-02' })
    expect(s.steps.a.waitingAtEnd.p50).toBe(5)
    expect([s.teams!.team.overload.runsFallingBehind, s.steps.a.overload.runsFallingBehind]).toEqual([0, 0])
  })

  it('reports the team as ranges over the repeats', () => {
    const s = runReplications(busyShop(10), { duration: 2 * WEEK, replications: 5 })
    expect(s.teams!.team.utilisation.n).toBe(5)
    expect(s.teams!.team.utilisation.mean).toBeCloseTo(s.steps.a.utilisation.mean + s.steps.b.utilisation.mean, 9)
  })
})

describe('checks on teams', () => {
  const good = (): NetworkModel => model({ servers: 2 }, [{ id: 'a', team: 'team', service: constant(1), routes: done }], [{ id: 'in', interarrival: constant(1), routes: [{ to: 'a', share: 100 }] }])
  const messages = (change: (m: NetworkModel) => void): string[] => {
    const m = good()
    change(m)
    return validateNetwork(m).map((i) => `${i.path}: ${i.message}`)
  }

  it('accepts a good model and explains each mistake', () => {
    expect(messages(() => {})).toEqual([])
    expect(messages((m) => { m.steps[0].team = 'nobody' })).toContain('steps[0].team: unknown team "nobody"')
    expect(messages((m) => { m.steps[0].servers = 1 })[0]).toMatch(/^steps\[0\]: a step done by a team has no staffing/)
    expect(messages((m) => { m.steps[0].unlimited = true })[0]).toMatch(/^steps\[0\]: a step done by a team has no staffing/)
    expect(messages((m) => { m.steps[0].shrinkage = NO_SHRINKAGE })[0]).toMatch(/^steps\[0\]: a step done by a team has no staffing/)
    expect(messages((m) => { m.teams!.push({ id: 'team', servers: 1 }) })).toContain('teams[1]: duplicate team "team"')
    expect(messages((m) => { m.teams!.push({ id: 'spare', servers: 1 }) })).toContain('teams[1]: team "spare" does no step')
    expect(messages((m) => { m.teams![0].servers = 0 })).toContain('teams[0].servers: servers must be a positive integer')
    expect(messages((m) => { m.teams![0].shifts = dayShift(1) })).toContain('teams[0]: give either servers or shifts, not both')
    expect(messages((m) => { m.teams![0].priority = ['a', 'b', 'a'] })).toEqual([
      'teams[0].priority[1]: "b" is not a step of this team', 'teams[0].priority[2]: step "a" is listed twice',
    ])
    expect(messages((m) => { m.teams![0].shiftEndCutoffMinutes = 5 })[0]).toMatch(/^teams\[0\]\.shiftEndCutoffMinutes/)
  })

  it('warns once about low shrinkage, for the team and not for each of its steps', () => {
    expect(shrinkageWarnings(good()).map((w) => w.path)).toEqual(['teams[0].shrinkage'])
  })

  it('refuses to size a step of a shared team by itself', () => {
    expect(validateStaffingSearch(good(), { run: { duration: 1000 }, targets: { a: { maxMeanWait: 1 } } }).join()).toMatch(/shared team/)
  })
})
