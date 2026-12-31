/**
 * REQ-037, SIM-86: % busy at each step, day by day, as ranges across repeats.
 * The days add up to the whole run, a day nobody works has no figure, and an M/M/1 step
 * is busy about ρ of the time every day.
 */
import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import type { NetworkModel, NetworkTimeline } from '../src/simulation/des/network'
import { runReplication, runReplications, teamWorkableMinutes } from '../src/simulation/des/run-summary'
import type { ShiftTemplate } from '../src/simulation/des/calendar'
import { DEFAULT_SHRINKAGE, NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const DAY = 1440
const EPS = 1e-9

// M/M/1 at 80% busy, around the clock.
const mm1: NetworkModel = {
  sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 'a', share: 100 }] }],
  steps: [{ id: 'a', servers: 1, service: exponential(8), routes: [{ to: 'out', share: 100 }] }],
  exits: ['out'],
  defaultShrinkage: NO_SHRINKAGE,
}

// Weekdays 09:00–17:00 only: a team of three on two steps, with the default shrinkage.
const shifts: ShiftTemplate[] = [{ name: 'Day', days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '09:00', end: '17:00', headcount: 3 }]
const weekdays: NetworkModel = {
  sources: [{ id: 'in', interarrival: exponential(12), routes: [{ to: 'a', share: 100 }] }],
  teams: [{ id: 't', shifts, shrinkage: DEFAULT_SHRINKAGE }],
  steps: [
    { id: 'a', team: 't', service: exponential(9), routes: [{ to: 'b', share: 80 }, { to: 'out', share: 20 }] },
    { id: 'b', team: 't', service: exponential(6), routes: [{ to: 'out', share: 100 }] },
  ],
  exits: ['out'],
  defaultShrinkage: NO_SHRINKAGE,
}

const inRange = (v: number) => {
  expect(v).toBeGreaterThanOrEqual(0)
  expect(v).toBeLessThanOrEqual(1 + EPS)
}

describe('% busy by day (SIM-86)', () => {
  it('has a figure for every day, from 0% to 100%, with P10 ≤ P50 ≤ P90', () => {
    const s = runReplications(mm1, { duration: 14 * DAY, replications: 10 })
    const days = s.steps.a.busyByDay
    expect(days).toHaveLength(14)
    for (const d of days) {
      expect(d.n).toBe(10)
      ;[d.p10, d.p50, d.p90].forEach(inRange)
      expect(d.p10).toBeLessThanOrEqual(d.p50)
      expect(d.p50).toBeLessThanOrEqual(d.p90)
    }
  })

  it('an M/M/1 step at 80% is about 80% busy on an average day', () => {
    const s = runReplications(mm1, { duration: 30 * DAY, replications: 30 })
    const days = s.steps.a.busyByDay
    const mean = days.reduce((t, d) => t + d.mean, 0) / days.length
    // Each day's mean is over 30 runs of 144 items; the 5% rule of docs/validation.md.
    expect(Math.abs(mean - 0.8)).toBeLessThan(0.05 * 0.8)
  })

  it('the days add up to the whole run: weighted by workable time they give the run\'s % busy', () => {
    // Around the clock with no shrinkage, nobody is ever due off, so the timeline and the
    // whole-run figure count exactly the same minutes.
    for (const index of [0, 1, 2]) {
      const run = runReplication(mm1, { duration: 10 * DAY, replications: 3 }, index)
      const st = (run.result.timeline as NetworkTimeline).steps.a
      const busy = st.busyMinutes.reduce((t, b) => t + b, 0)
      const workable = st.workableMinutes.reduce((t, w) => t + w, 0)
      expect(busy / workable).toBeCloseTo(run.result.steps.a.utilisation, 9)
    }
  })

  it('a day nobody works has no figure (n = 0), and working days stay within 0% to 100%', () => {
    // Day 1 is a Monday, so days 6, 7, 13 and 14 are the weekends.
    const s = runReplications(weekdays, { duration: 14 * DAY, replications: 10 })
    for (const id of ['a', 'b']) {
      const days = s.steps[id].busyByDay
      expect(days.map((d, i) => (d.n === 0 ? i + 1 : null)).filter((d) => d !== null)).toEqual([6, 7, 13, 14])
      for (const d of days.filter((x) => x.n > 0)) [d.p10, d.p50, d.p90].forEach(inRange)
    }
  })

  it('a shared team: weighted by workable time, each step\'s days give its whole-run % busy, and the steps add up to the team', () => {
    // Around the clock with no shrinkage, so nobody is ever due off and both count the same minutes.
    const shared: NetworkModel = {
      ...weekdays,
      teams: [{ id: 't', servers: 3, shrinkage: NO_SHRINKAGE }],
    }
    const split: NetworkModel = {
      ...shared,
      teams: [{ id: 't', servers: 4, shrinkage: NO_SHRINKAGE, split: { steps: ['a'], percent: Array.from({ length: 7 }, () => [50]) } }],
    }
    for (const model of [shared, split]) {
      const run = runReplication(model, { duration: 10 * DAY, replications: 1 }, 0)
      const tl = run.result.timeline as NetworkTimeline
      const team = teamWorkableMinutes(tl, model, 'a')
      expect(teamWorkableMinutes(tl, model, 'b')).toEqual(team)
      for (const id of ['a', 'b']) {
        const busy = tl.steps[id].busyMinutes.reduce((t, x) => t + x, 0)
        const workable = team.reduce((t, x) => t + x, 0)
        expect(busy / workable).toBeCloseTo(run.result.steps[id].utilisation, 6)
      }
      expect(run.result.steps.a.utilisation + run.result.steps.b.utilisation).toBeCloseTo(run.result.teams!.t.utilisation, 9)
    }
  })

  it('a shared team: a busy step does not make the other read 100%', () => {
    const s = runReplications(weekdays, { duration: 14 * DAY, replications: 5 })
    s.steps.a.busyByDay.forEach((d, i) => {
      if (d.n === 0) return
      expect(d.p50 + s.steps.b.busyByDay[i].p50).toBeLessThanOrEqual(1 + EPS)
    })
  })

  it('is the same for the same seed', () => {
    const one = runReplications(weekdays, { duration: 7 * DAY, replications: 4 }).steps.a.busyByDay
    const two = runReplications(weekdays, { duration: 7 * DAY, replications: 4 }).steps.a.busyByDay
    expect(two).toEqual(one)
  })

  it('a step that is never staffed has no figure on any day', () => {
    const idle: NetworkModel = {
      sources: [{ id: 'in', interarrival: constant(60), routes: [{ to: 'a', share: 100 }] }],
      steps: [{ id: 'a', shifts: [{ name: 'Sunday', days: ['sun'], start: '09:00', end: '17:00', headcount: 1 }], service: constant(20), routes: [{ to: 'out', share: 100 }] }],
      exits: ['out'],
      defaultShrinkage: NO_SHRINKAGE,
    }
    const s = runReplications(idle, { duration: 2 * DAY, replications: 2 })
    expect(s.steps.a.busyByDay.map((d) => d.n)).toEqual([0, 0])
  })
})
