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
      return detectOverload(r.timeline!)
    }
    const short = behind(6)
    expect(short.a.fallingBehind || short.b.fallingBehind).toBe(true)
    const plenty = behind(20)
    expect([plenty.a.minutesToClear, plenty.b.minutesToClear]).toEqual([0, 0])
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
    expect(messages((m) => { m.teams![0].shiftEndCutoffMinutes = 5 })[0]).toMatch(/^teams\[0\]\.shiftEndCutoffMinutes/)
  })

  it('warns once about low shrinkage, for the team and not for each of its steps', () => {
    expect(shrinkageWarnings(good()).map((w) => w.path)).toEqual(['teams[0].shrinkage'])
  })

  it('refuses to size a step of a shared team by itself', () => {
    expect(validateStaffingSearch(good(), { run: { duration: 1000 }, targets: { a: { maxMeanWait: 1 } } }).join()).toMatch(/shared team/)
  })
})
