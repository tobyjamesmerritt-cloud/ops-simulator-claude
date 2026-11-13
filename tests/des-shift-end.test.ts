import { describe, it, expect } from 'vitest'
import { constant, exponential, triangular } from '../src/simulation/des/distributions'
import { MINUTES_PER_DAY as DAY, MINUTES_PER_WEEK as WEEK, MON_TO_FRI, WEEKDAYS, type ShiftTemplate } from '../src/simulation/des/calendar'
import {
  DEFAULT_SHIFT_END_CUTOFF, runNetwork, validateNetwork, type NetworkModel, type StepConfig,
} from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'

const HOUR = 60
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

function single(step: Omit<StepConfig, 'id' | 'routes'>, interarrival = constant(60)): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival, routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', ...step, routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
  }
}

const day: ShiftTemplate[] = [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 1 }]

describe('shift-end cut-off: validation', () => {
  it('defaults to 15 minutes', () => {
    expect(DEFAULT_SHIFT_END_CUTOFF).toBe(15)
  })

  it('accepts zero, a number of minutes, or Infinity (always finish)', () => {
    for (const shiftEndCutoff of [0, 15, 60, Infinity]) {
      expect(validateNetwork(single({ shifts: day, service: constant(30), shiftEndCutoff }))).toEqual([])
    }
  })

  it('rejects negative or missing values, and a cut-off without shifts', () => {
    const msg = (m: NetworkModel): string => validateNetwork(m).map((i) => i.message).join()
    expect(msg(single({ shifts: day, service: constant(30), shiftEndCutoff: -1 }))).toMatch(/must be >= 0/)
    expect(msg(single({ shifts: day, service: constant(30), shiftEndCutoff: NaN }))).toMatch(/must be >= 0/)
    expect(msg(single({ servers: 1, service: constant(30), shiftEndCutoff: 15 }))).toMatch(/needs shifts/)
  })
})

describe('shift-end cut-off: exact behaviour (fixed times)', () => {
  // One worker 09:00-17:00 Mon-Fri, one item an hour, 100-minute items. Items start
  // 09:00, 10:40, 12:20, 14:00, 15:40; the last has 20 minutes left at 17:00.
  const model = (shiftEndCutoff?: number): NetworkModel => single({ shifts: day, service: constant(100), shiftEndCutoff })

  it('pauses an item with more than the cut-off left; no overrun', () => {
    const r = runNetwork(model(), { duration: DAY, seed: 1 })
    const s = r.steps.s
    expect(s.completed).toBe(4)
    expect(s.paused).toBe(1)
    expect(s.pausedAtEnd).toBe(1)
    expect(s.inServiceAtEnd).toBe(0)
    expect(s.overrunMinutes).toBe(0)
    expect(s.utilisation).toBe(1)
    // The paused item is still open work at the step.
    expect(r.arrived).toBe(r.exited.done + r.workInProgressAtEnd)
    expect(s.waitingAtEnd).toBe(r.arrived - 4)
  })

  it('resumes the paused item first next shift, with only the time that was left', () => {
    // At 09:00 Tuesday the queue holds overnight items, yet the paused item is done by
    // 09:20; a new 100-minute item could not be.
    const before = runNetwork(model(), { duration: DAY + 9 * HOUR + 19, seed: 1 })
    expect(before.steps.s.completed).toBe(4)
    const after = runNetwork(model(), { duration: DAY + 9 * HOUR + 20, seed: 1 })
    expect(after.steps.s.completed).toBe(5)
    expect(after.steps.s.pausedAtEnd).toBe(0)
    expect(after.steps.s.inServiceAtEnd).toBe(1)
  })

  it('Infinity always finishes the item in hand, as before', () => {
    const r = runNetwork(model(Infinity), { duration: DAY, seed: 1 })
    expect(r.steps.s.completed).toBe(5)
    expect(r.steps.s.paused).toBe(0)
    expect(r.steps.s.overrunMinutes).toBe(20)
  })

  it('finishes an item with exactly the cut-off left, pauses one with more', () => {
    // 45-minute items: the 16:30 item has 15 minutes left at 17:00. With a cut-off of
    // 14 it is paused: Tue resumes 09:00-09:15 and pauses the 16:45 item (30 left);
    // Wed resumes 09:00-09:30 and its last item ends exactly at 17:00. Thu and Fri
    // repeat Mon and Tue: 4 pauses in the week.
    const at15 = runNetwork(single({ shifts: day, service: constant(45) }), { duration: WEEK, seed: 1 })
    expect(at15.steps.s.paused).toBe(0)
    expect(at15.steps.s.overrunMinutes).toBe(5 * 15)
    const at14 = runNetwork(single({ shifts: day, service: constant(45), shiftEndCutoff: 14 }), { duration: WEEK, seed: 1 })
    expect(at14.steps.s.paused).toBe(4)
    expect(at14.steps.s.overrunMinutes).toBe(0)
    expect(at14.steps.s.utilisation).toBe(1)
  })

  it('a cut-off of 0 pauses every unfinished item', () => {
    const r = runNetwork(single({ shifts: day, service: constant(45), shiftEndCutoff: 0 }), { duration: WEEK, seed: 1 })
    expect(r.steps.s.paused).toBe(4)
    expect(r.steps.s.overrunMinutes).toBe(0)
  })

  it('when only some workers go off shift, pauses only theirs; the first free worker resumes it', () => {
    // A: 09:00-17:00, B: 09:00-13:00, one each. A backlog from the first minute.
    // Both start 100-minute items at 09:00, 10:40 and 12:20. At 13:00 B leaves: one
    // item is paused (60 left), the other continues to 14:00. A then resumes the
    // paused item straight away (done 15:00), ahead of the queue.
    const shifts: ShiftTemplate[] = [
      { name: 'A', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 1 },
      { name: 'B', start: '09:00', end: '13:00', days: MON_TO_FRI, headcount: 1 },
    ]
    const m = single({ shifts, service: constant(100) }, constant(1))
    const at1301 = runNetwork(m, { duration: 13 * HOUR + 1, seed: 1 }).steps.s
    expect(at1301.completed).toBe(4)
    expect(at1301.paused).toBe(1)
    expect(at1301.pausedAtEnd).toBe(1)
    expect(at1301.inServiceAtEnd).toBe(1)
    const at1459 = runNetwork(m, { duration: 14 * HOUR + 59, seed: 1 }).steps.s
    expect(at1459.completed).toBe(5)
    expect(at1459.pausedAtEnd).toBe(0)
    const at1500 = runNetwork(m, { duration: 15 * HOUR, seed: 1 }).steps.s
    expect(at1500.completed).toBe(6)
    // 15:00 -> 16:40 done; the 16:40 item has 80 left at 17:00 and is paused.
    const endOfDay = runNetwork(m, { duration: 17 * HOUR + 1, seed: 1 }).steps.s
    expect(endOfDay.completed).toBe(7)
    expect(endOfDay.paused).toBe(2)
    expect(endOfDay.overrunMinutes).toBe(0)
  })
})

describe('shift-end cut-off: randomised checks', () => {
  // Reference Scenario v0.2 (Confluence, synthetic): adjusters 08:30-16:30 weekdays,
  // Auto PD handling 240 usual / 120 easy / 600 hard minutes (mean 320). Long items, so
  // most are mid-way at shift end. 80,000 claims a year, arriving 24/7 (not yet
  // profiled): about 491,000 work-minutes a week. 240 adjusters roster 576,000, so
  // they are about 85% busy. Handling is one item here; the case-lifecycle slice
  // will break it into shorter touches.
  const HEADCOUNT = 240
  const adjusters: ShiftTemplate[] = [{ name: 'Adjusters', start: '08:30', end: '16:30', days: MON_TO_FRI, headcount: HEADCOUNT }]
  const perMinute = 80_000 / 365 / DAY
  const handling = (shiftEndCutoff?: number): NetworkModel =>
    single({ shifts: adjusters, service: triangular(120, 240, 600), shiftEndCutoff }, exponential(1 / perMinute))
  const duration = 6 * WEEK
  const warmup = 2 * WEEK
  const workDays = 4 * 5

  it('never overruns by more than the cut-off per worker per shift end', () => {
    for (const seed of [1, 2, 3]) {
      const s = runNetwork(handling(), { duration, warmup, seed }).steps.s
      expect(s.paused).toBeGreaterThan(0)
      expect(s.overrunMinutes).toBeLessThanOrEqual(HEADCOUNT * DEFAULT_SHIFT_END_CUTOFF * workDays)
      const always = runNetwork(handling(Infinity), { duration, warmup, seed }).steps.s
      expect(always.paused).toBe(0)
      expect(always.overrunMinutes).toBeGreaterThan(10 * s.overrunMinutes)
    }
  })

  it('changes when work is done, not how much: total work matches always-finish', () => {
    // Total work done = rostered busy + overrun minutes. A paused item keeps its
    // remaining handle time, so pausing moves work into the next shift without adding
    // or losing any.
    const sim = replicate((seed) => {
      const paused = runNetwork(handling(), { duration, warmup, seed })
      const always = runNetwork(handling(Infinity), { duration, warmup, seed })
      const work = (r: typeof paused): number => r.steps.s.utilisation * r.steps.s.rosteredMinutes + r.steps.s.overrunMinutes
      return {
        conserved: paused.arrived - paused.exited.done - paused.workInProgressAtEnd,
        workRatio: work(paused) / work(always),
        pausedPerDay: paused.steps.s.paused / ((duration / DAY) * 5 / 7),
      }
    }, 10)
    expect(sim.conserved.mean).toBe(0)
    expect(sim.conserved.sd).toBe(0)
    // Both runs do (almost) all the demanded work; they differ only in when.
    expect(Math.abs(sim.workRatio.mean - 1)).toBeLessThan(0.02)
    // Most busy adjusters are mid-item at 16:30.
    expect(sim.pausedPerDay.mean).toBeGreaterThan(HEADCOUNT / 2)
  })

  it('work is conserved: rostered busy time + overrun = arrivals x mean handle time', () => {
    // 10 workers 08:00-16:00 every day, 144 items a day of mean 20 minutes (about 60%).
    const shifts: ShiftTemplate[] = [{ name: 'Day', start: '08:00', end: '16:00', days: WEEKDAYS, headcount: 10 }]
    const d = 8 * WEEK
    const w = WEEK
    const sim = replicate((seed) => {
      const s = runNetwork(single({ shifts, service: exponential(20) }, exponential(10)), { duration: d, warmup: w, seed }).steps.s
      return { workPerMinute: (s.utilisation * s.rosteredMinutes + s.overrunMinutes) / (d - w), paused: s.paused }
    }, 20)
    const tolerance = Math.max(3 * sim.workPerMinute.ci95, 0.03 * 2)
    expect(Math.abs(sim.workPerMinute.mean - 2)).toBeLessThanOrEqual(tolerance)
    expect(sim.paused.mean).toBeGreaterThan(0)
  })

  it('is deterministic per seed', () => {
    const a = runNetwork(handling(), { duration, warmup, seed: 9 })
    const b = runNetwork(handling(), { duration, warmup, seed: 9 })
    expect(a).toEqual(b)
  })
})

describe('shift-end cut-off: timeline', () => {
  it('reports pauses per day and paused items in the end-of-day queue', () => {
    const m = single({ shifts: day, service: constant(100) })
    const r = runNetwork(m, { duration: WEEK - 30, seed: 1, bucketMinutes: DAY })
    const tl = r.timeline!.steps.s
    // The paused item left over grows by 20 minutes a day (20, 40, 60, 80); on Friday
    // the 80-minute resume lines the day up so the last item ends exactly at 17:00.
    expect(tl.paused).toEqual([1, 1, 1, 1, 0, 0, 0])
    expect(sum(tl.paused)).toBe(r.steps.s.paused)
    expect(tl.pausedAtEnd).toEqual([1, 1, 1, 1, 0, 0, 0])
    expect(tl.pausedAtEnd[6]).toBe(r.steps.s.pausedAtEnd)
    // Paused items are part of the queue and of open work.
    tl.pausedAtEnd.forEach((p, i) => expect(tl.waitingAtEnd[i]).toBeGreaterThanOrEqual(p))
    expect(r.timeline!.openAtEnd[6]).toBe(r.workInProgressAtEnd)
  })
})
