/** SIM-118: a team split between two kinds of work, by weekday and time of day (REQ-048). */
import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import { MINUTES_PER_DAY as DAY, MINUTES_PER_WEEK as WEEK, MON_TO_FRI, WEEKDAYS } from '../src/simulation/des/calendar'
import {
  runNetwork, validateNetwork, type NetworkModel, type SourceConfig, type StepConfig, type TeamConfig, type TeamSplit,
} from '../src/simulation/des/network'
import { runReplications } from '../src/simulation/des/run-summary'
import { DEFAULT_SHRINKAGE, NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const done = [{ to: 'done', share: 100 }]
const step = (id: string, minutes: number, more: Partial<StepConfig> = {}): StepConfig => ({ id, team: 'team', service: constant(minutes), routes: done, ...more })

/** `count` items at the given minute. */
const together = (id: string, to: string, minute: number, count: number): SourceConfig => {
  let i = 0
  return { id, interarrival: () => (i++ === 0 ? minute : i <= count ? 0 : Infinity), routes: [{ to, share: 100 }] }
}
const model = (team: Partial<TeamConfig>, steps: StepConfig[], sources: SourceConfig[]): NetworkModel => ({
  sources, steps, teams: [{ id: 'team', ...team }], exits: ['done'], defaultShrinkage: NO_SHRINKAGE,
})

/** The same share all week. */
const always = (percent: number, slots = 24): number[][] => WEEKDAYS.map(() => Array<number>(slots).fill(percent))
/** One share from the first hour given up to the second, on every day, and another for the rest. */
const between = (from: number, to: number, percent: number, other: number): number[][] =>
  WEEKDAYS.map(() => Array.from({ length: 24 }, (_, h) => (h >= from && h < to ? percent : other)))

describe('who works on what', () => {
  it('75% of 8 people is 6 on the chosen steps and 2 on the rest', () => {
    const m = model({ servers: 8, split: { steps: ['calls'], percent: always(75) } }, [step('calls', 50), step('cases', 50)],
      [together('x', 'calls', 10, 10), together('y', 'cases', 10, 10)])
    const r = runNetwork(m, { duration: 30, seed: 1 })
    expect([r.steps.calls.inServiceAtEnd, r.steps.cases.inServiceAtEnd]).toEqual([6, 2])
  })

  it('nobody helps out on the other side', () => {
    const m = model({ servers: 8, split: { steps: ['calls'], percent: always(75) } }, [step('calls', 50), step('cases', 50)], [together('y', 'cases', 0, 10)])
    const r = runNetwork(m, { duration: 30, seed: 1 })
    expect([r.steps.cases.inServiceAtEnd, r.steps.cases.waitingAtEnd]).toEqual([2, 8])
    const { chosen, rest } = r.teamSplits!.team
    expect([chosen.people[0], chosen.idle[0], rest.idle[0], rest.waiting[0]]).toEqual([180, 180, 0, 240])
  })

  it('gives the nearest whole number of people, and half rounds up', () => {
    const on = (people: number, percent: number): number => runNetwork(
      model({ servers: people, split: { steps: ['calls'], percent: always(percent) } }, [step('calls', 50), step('cases', 50)], [together('x', 'calls', 0, 20)]),
      { duration: 30, seed: 1 },
    ).steps.calls.inServiceAtEnd
    expect([on(6, 20), on(4, 20), on(2, 20), on(2, 25), on(10, 25), on(3, 0), on(3, 100)]).toEqual([1, 1, 0, 1, 3, 0, 3])
  })

  it('keeps the order of priority within a side', () => {
    const m = model({ servers: 2, priority: ['later', 'second'], split: { steps: ['first', 'second'], percent: always(50) } },
      [step('first', 20), step('second', 20), step('later', 20)], [together('x', 'first', 0, 1), together('y', 'second', 0, 1), together('z', 'later', 0, 1)])
    const r = runNetwork(m, { duration: 60, seed: 1 })
    expect(['first', 'second', 'later'].map((id) => r.steps[id].meanWait)).toEqual([20, 0, 0])
  })
})

describe('when the share changes', () => {
  it('a person finishes the item in hand, and only then changes sides', () => {
    // Everyone is on cases until 1:00, then all but none of them are due on calls.
    const m = model({ servers: 2, split: { steps: ['calls'], percent: between(1, 24, 100, 0) } }, [step('calls', 10), step('cases', 45)],
      [together('x', 'calls', 0, 1), together('y', 'cases', 30, 3)])
    const r = runNetwork(m, { duration: 5 * 60, seed: 1 })
    // The cases started at 30 end at 75. The call had waited from 0, and the third case never starts.
    expect(r.steps.calls.meanWait).toBe(75)
    expect([r.steps.cases.completed, r.steps.cases.waitingAtEnd]).toEqual([2, 1])
    const { chosen, rest } = r.teamSplits!.team
    // From 60 to 75 the calls have 2 people on paper and nobody free.
    expect([chosen.people[1], chosen.busy[1], chosen.idle[1]]).toEqual([120, 10, 2 * 45 - 10])
    expect([rest.people[1], rest.busy[1], rest.idle[1]]).toEqual([0, 30, 0])
  })

  it('waiting work starts at the moment people change over', () => {
    const m = model({ servers: 1, split: { steps: ['calls'], percent: between(9, 12, 100, 0) } }, [step('calls', 5), step('cases', 5)], [together('x', 'calls', 0, 1)])
    expect(runNetwork(m, { duration: DAY, seed: 1 }).steps.calls.meanWait).toBe(9 * 60)
  })

  it('follows the weekday of the start date and carries on into the next week', () => {
    const mondays: TeamSplit = { steps: ['calls'], percent: WEEKDAYS.map((_, d) => [d === 0 ? 100 : 0]) }
    const wait = (startDate: string, arriveAt: number): number => runNetwork(
      model({ servers: 1, split: mondays }, [step('calls', 5), step('cases', 5)], [together('x', 'calls', arriveAt, 1)]), { duration: 2 * WEEK, seed: 1, startDate },
    ).steps.calls.meanWait
    expect(wait('2027-01-06', 0)).toBe(5 * DAY) // a Wednesday
    expect(wait('2027-01-04', DAY)).toBe(6 * DAY) // a Monday
  })

  it('takes slots shorter than an hour', () => {
    const half = always(0, 48).map((day) => day.map((_, i) => (i === 1 ? 100 : 0)))
    const m = model({ servers: 1, split: { steps: ['calls'], percent: half } }, [step('calls', 5), step('cases', 5)], [together('x', 'calls', 0, 1)])
    const r = runNetwork(m, { duration: 60, seed: 1 })
    expect(r.steps.calls.meanWait).toBe(30)
    expect(r.teamSplits!.team.slotMinutes).toBe(30)
  })
})

describe('at the end of a shift', () => {
  it('each side hands on only what is beyond its own people', () => {
    // 4 people until 16:00 and then 2, always half and half. The items of side a are the longest held.
    const m = model({
      shifts: [{ name: 'Early', start: '08:00', end: '16:00', days: MON_TO_FRI, headcount: 2 }, { name: 'Late', start: '08:00', end: '24:00', days: MON_TO_FRI, headcount: 2 }],
      split: { steps: ['a'], percent: always(50) },
    }, [step('a', 100), step('b', 280)], [together('x', 'a', 930, 2), together('y', 'b', 940, 2)])
    const r = runNetwork(m, { duration: 1000, seed: 1 })
    expect([r.steps.a.cutOffs, r.steps.b.cutOffs]).toEqual([1, 1])
    expect([r.steps.a.inServiceAtEnd, r.steps.b.inServiceAtEnd]).toEqual([1, 1])
  })

  it('uses the share that starts at that moment', () => {
    // At 16:00 two people leave and everyone who stays goes to side a.
    const m = model({
      shifts: [{ name: 'Early', start: '08:00', end: '16:00', days: MON_TO_FRI, headcount: 2 }, { name: 'Late', start: '08:00', end: '24:00', days: MON_TO_FRI, headcount: 2 }],
      split: { steps: ['a'], percent: between(16, 24, 100, 50) },
    }, [step('a', 100), step('b', 280)], [together('x', 'a', 930, 2), together('y', 'b', 940, 2)])
    const r = runNetwork(m, { duration: 1000, seed: 1 })
    expect([r.steps.a.cutOffs, r.steps.b.cutOffs]).toEqual([0, 2])
  })
})

describe('a busy team', () => {
  const steps: StepConfig[] = [
    step('calls', 0, { service: exponential(12), routes: [{ to: 'done', share: 90 }, { to: 'callback', share: 10 }] }), step('callback', 0, { service: exponential(8) }),
    step('cases', 0, { service: exponential(50), routes: [{ to: 'done', share: 80 }, { to: 'fix', share: 20 }] }), step('fix', 0, { service: exponential(20) }),
  ]
  const phones = ['calls', 'callback']
  const sources: SourceConfig[] = [
    { id: 'phone', interarrival: exponential(11), routes: [{ to: 'calls', share: 100 }] }, { id: 'mail', interarrival: exponential(40), routes: [{ to: 'cases', share: 100 }] },
  ]
  const cfg = { duration: 4 * WEEK, warmup: WEEK, seed: 5, bucketMinutes: DAY }

  it('a constant share gives exactly the results of two teams of those sizes', () => {
    const split = runNetwork(model({ servers: 5, split: { steps: phones, percent: always(40) } }, steps, sources), cfg)
    const apart = runNetwork({
      ...model({ servers: 3 }, steps.map((s) => (phones.includes(s.id) ? { ...s, team: 'phones' } : s)), sources),
      teams: [{ id: 'team', servers: 3 }, { id: 'phones', servers: 2 }],
    }, cfg)
    for (const { id } of steps) {
      expect(split.steps[id].meanWait).toBeCloseTo(apart.steps[id].meanWait, 8)
      expect(split.steps[id].completed).toBe(apart.steps[id].completed)
      split.timeline!.steps[id].workableMinutes.forEach((n, i) => expect(n).toBeCloseTo(apart.timeline!.steps[id].workableMinutes[i], 5))
    }
  })

  it('and so it does with waits outside, a limit on new work and work at the start', () => {
    const more: StepConfig[] = steps.map((s) => (s.id === 'cases'
      ? { ...s, routes: [{ to: 'done', share: 50 }, { to: 'cases', share: 30, wait: exponential(600) }, { to: 'fix', share: 20, rework: true }], intakeLimit: { count: 30, per: 'day', whenFull: 'hold' } } : s))
    const start = { startingInventory: [{ at: 'cases', count: 12, age: constant(100) }, { at: 'calls', count: 3 }] }
    const split = runNetwork({ ...model({ servers: 5, split: { steps: phones, percent: always(40) } }, more, sources), ...start }, cfg)
    const apart = runNetwork({
      ...model({}, more.map((s) => (phones.includes(s.id) ? { ...s, team: 'phones' } : s)), sources), teams: [{ id: 'team', servers: 3 }, { id: 'phones', servers: 2 }], ...start,
    }, cfg)
    expect(split.steps.cases.held).toBeGreaterThan(0)
    expect(split.meanTimeInNetwork).toBeCloseTo(apart.meanTimeInNetwork, 6)
    for (const { id } of steps) expect([split.steps[id].arrived, split.steps[id].completed]).toEqual([apart.steps[id].arrived, apart.steps[id].completed])
  })

  const team: Partial<TeamConfig> = {
    shifts: [{ name: 'Early', start: '08:00', end: '16:00', days: MON_TO_FRI, headcount: 6 }, { name: 'Late', start: '12:00', end: '20:00', days: MON_TO_FRI, headcount: 4 }],
    shrinkage: DEFAULT_SHRINKAGE,
    split: { steps: phones, percent: between(10, 14, 75, 20) },
  }

  it('accounts for every person, with shifts, shrinkage and a share that changes', () => {
    const r = runNetwork(model(team, steps, sources), cfg)
    const { chosen, rest, minutes } = r.teamSplits!.team
    const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)
    const t = r.teams!.team
    expect(sum(minutes)).toBeCloseTo(3 * WEEK, 5)
    expect(sum(chosen.people) + sum(rest.people)).toBeCloseTo(t.availableMinutes, 4)
    expect(sum(chosen.busy) + sum(rest.busy)).toBeCloseTo(t.utilisationOfRostered * t.rosteredMinutes + t.overrunMinutes, 4)
    // Work and free time together are what could be worked, late finishes included.
    expect(sum(chosen.busy) + sum(rest.busy) + sum(chosen.idle) + sum(rest.idle)).toBeCloseTo(t.availableMinutes + t.lateFinishMinutes + t.overrunMinutes, 4)
    const arrived = steps.reduce((n, s) => n + r.steps[s.id].arrived, 0)
    const closed = steps.reduce((n, s) => n + r.steps[s.id].completed + r.steps[s.id].waitingAtEnd + r.steps[s.id].inServiceAtEnd, 0)
    expect(arrived).toBe(closed)
    expect(runNetwork(model(team, steps, sources), cfg)).toEqual(r)
  })

  it('judges each side by its own people', () => {
    // 20% of the people can't keep up with the calls, and the rest have time to spare.
    const m = model({ servers: 5, split: { steps: phones, percent: always(20) } }, steps, sources)
    const s = runReplications(m, { duration: 4 * WEEK, replications: 5 })
    const { overload } = s.teams!.team
    expect(overload.runsFallingBehind).toBe(5)
    expect(overload.sides!.map((x) => x.runsFallingBehind)).toEqual([5, 0])
    expect(overload.sides!.map((x) => Math.round(x.workablePerDay.mean))).toEqual([DAY, 4 * DAY])
    expect(s.steps.calls.overload.runsFallingBehind).toBe(5)
    expect(s.steps.cases.overload.runsFallingBehind).toBe(0)
    const { chosen, rest } = s.teamSplits!.team
    expect(chosen.people).toHaveLength(7 * 24)
    expect(chosen.people[0].mean).toBe(1)
    expect(chosen.waiting[0].mean).toBeGreaterThan(rest.waiting[0].mean)
  })

  it('still says how much work there is when one side has nobody', () => {
    const m = model({ servers: 4, split: { steps: phones, percent: always(10) } }, steps, sources)
    const { overload } = runReplications(m, { duration: 2 * WEEK, replications: 3 }).teams!.team
    expect([overload.runsFallingBehind, overload.neededPerDay.n, overload.sides![1].neededPerDay.n]).toEqual([3, 3, 3])
    expect(overload.neededPerDay.mean).toBeGreaterThan(overload.sides![1].neededPerDay.mean)
    // Nobody will ever clear the calls.
    expect(overload.minutesToClear.n).toBe(0)
  })
})

describe('checks before a run', () => {
  const issues = (split: TeamSplit): string[] =>
    validateNetwork(model({ servers: 2, split }, [step('a', 5), step('b', 5)], [together('x', 'a', 0, 1)])).map((i) => `${i.path}: ${i.message}`)
  const percent = always(50)

  it('accepts a good split', () => expect(issues({ steps: ['a'], percent })).toEqual([]))

  it('refuses a split that leaves a side without steps, or names a step wrongly', () => {
    expect(issues({ steps: [], percent })).toEqual(['teams[0].split.steps: at least one step is required'])
    expect(issues({ steps: ['a', 'b'], percent })).toEqual(['teams[0].split.steps: at least one step of the team must be left for the rest'])
    expect(issues({ steps: ['a', 'a'], percent })).toEqual(['teams[0].split.steps[1]: step "a" is listed twice'])
    expect(issues({ steps: ['c'], percent })).toEqual(['teams[0].split.steps[0]: "c" is not a step of this team'])
  })

  it('reports a split of the wrong shape', () => {
    for (const bad of [null, {}, { steps: ['a'] }, 'half']) expect(issues(bad as unknown as TeamSplit)).toEqual(['teams[0].split: must be an object with steps and percent'])
  })

  it('refuses shares outside 0 to 100, a short week and uneven slots', () => {
    expect(issues({ steps: ['a'], percent: percent.map((d, i) => (i === 2 ? [101, ...d.slice(1)] : d)) })).toEqual(['teams[0].split.percent[2][0]: must be from 0 to 100 (got 101)'])
    expect(issues({ steps: ['a'], percent: percent.slice(1) })).toEqual(['teams[0].split.percent: must have 7 days, Monday first'])
    for (const bad of [percent.map((d, i) => (i === 0 ? d.slice(1) : d)), always(50, 7), always(50, 0)]) {
      expect(issues({ steps: ['a'], percent: bad })).toEqual(['teams[0].split.percent: each day must have the same number of equal slots, each a whole number of minutes'])
    }
  })
})
