import { describe, it, expect } from 'vitest'
import { constant, exponential, triangular } from '../src/simulation/des/distributions'
import {
  compileRoster, MINUTES_PER_DAY as DAY, MINUTES_PER_WEEK as WEEK, MON_TO_FRI, parseClock,
  validateShifts, weekOffsetOfDate, WEEKDAYS, type ShiftTemplate,
} from '../src/simulation/des/calendar'
import { runNetwork, validateNetwork, type NetworkModel, type StepConfig } from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { mmc } from '../src/simulation/des/queueing-theory'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const HOUR = 60

function expectClose(sim: { mean: number; ci95: number }, theory: number, rel = 0.05): void {
  const tolerance = Math.max(3 * sim.ci95, rel * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

describe('calendar: clock and dates', () => {
  it('parses HH:MM including 24:00', () => {
    expect(parseClock('00:00')).toBe(0)
    expect(parseClock('09:30')).toBe(570)
    expect(parseClock('24:00')).toBe(DAY)
    expect(parseClock('24:01')).toBeUndefined()
    expect(parseClock('9:30')).toBeUndefined()
    expect(parseClock('12:60')).toBeUndefined()
  })

  it('maps calendar dates to their weekday', () => {
    expect(weekOffsetOfDate('2027-01-04')).toBe(0) // Monday
    expect(weekOffsetOfDate('2026-11-11')).toBe(2 * DAY) // Wednesday
    expect(weekOffsetOfDate('2026-11-15')).toBe(6 * DAY) // Sunday
    expect(() => weekOffsetOfDate('2026-02-30')).toThrow(/not a real date/)
    expect(() => weekOffsetOfDate('11/11/2026')).toThrow(/YYYY-MM-DD/)
  })
})

describe('calendar: rosters', () => {
  const office: ShiftTemplate[] = [
    { name: 'Early', start: '08:00', end: '16:00', days: MON_TO_FRI, headcount: 3 },
    { name: 'Late', start: '12:00', end: '20:00', days: MON_TO_FRI, headcount: 2 },
  ]

  it('adds overlapping shifts and repeats weekly', () => {
    const r = compileRoster(office)
    expect(r.capacityAt(7 * HOUR + 59)).toBe(0)
    expect(r.capacityAt(8 * HOUR)).toBe(3)
    expect(r.capacityAt(12 * HOUR)).toBe(5)
    expect(r.capacityAt(16 * HOUR)).toBe(2)
    expect(r.capacityAt(20 * HOUR)).toBe(0)
    expect(r.capacityAt(5 * DAY + 12 * HOUR)).toBe(0) // Saturday
    expect(r.capacityAt(WEEK + 12 * HOUR)).toBe(5) // next Monday
    expect(r.weeklyWorkerMinutes).toBe(5 * (3 * 8 + 2 * 8) * HOUR)
  })

  it('finds the next change, skipping the quiet weekend', () => {
    const r = compileRoster(office)
    expect(r.nextChangeAfter(0)).toBe(8 * HOUR)
    expect(r.nextChangeAfter(8 * HOUR)).toBe(12 * HOUR)
    expect(r.nextChangeAfter(4 * DAY + 20 * HOUR)).toBe(WEEK + 8 * HOUR) // Fri 20:00 -> Mon 08:00
  })

  it('runs overnight shifts past midnight and across the week boundary', () => {
    const nights: ShiftTemplate[] = [{ name: 'Night', start: '22:00', end: '06:00', days: ['sun'], headcount: 4 }]
    const r = compileRoster(nights)
    expect(r.capacityAt(0)).toBe(4) // Monday 00:00, from Sunday's night shift
    expect(r.capacityAt(6 * HOUR)).toBe(0)
    expect(r.capacityAt(6 * DAY + 22 * HOUR)).toBe(4)
    expect(r.weeklyWorkerMinutes).toBe(4 * 8 * HOUR)
    // A no-op Sunday->Monday boundary is never reported as a change.
    expect(r.nextChangeAfter(6 * DAY + 22 * HOUR)).toBe(WEEK + 6 * HOUR)
  })

  it('lines up with the start date', () => {
    const r = compileRoster(office, weekOffsetOfDate('2026-11-14')) // Saturday
    expect(r.capacityAt(12 * HOUR)).toBe(0)
    expect(r.capacityAt(2 * DAY + 12 * HOUR)).toBe(5) // Monday
    expect(r.nextChangeAfter(0)).toBe(2 * DAY + 8 * HOUR)
  })

  it('treats a 24/7 roster as constant', () => {
    const r = compileRoster([{ name: 'All day', start: '00:00', end: '24:00', days: WEEKDAYS, headcount: 2 }])
    expect(r.constant).toBe(true)
    expect(r.nextChangeAfter(123)).toBe(Infinity)
  })

  it('rejects malformed shifts', () => {
    const msgs = validateShifts([
      { name: '', start: '25:00', end: '08:00', days: [], headcount: -1 },
      { name: 'Same', start: '08:00', end: '08:00', days: ['mon', 'mon'], headcount: 1 },
      { name: 'Bad day', start: '08:00', end: '09:00', days: ['xyz' as never], headcount: 1 },
    ], 'shifts').map((i) => i.message).join(' | ')
    expect(msgs).toMatch(/name must not be empty/)
    expect(msgs).toMatch(/start must be "HH:MM"/)
    expect(msgs).toMatch(/at least one day/)
    expect(msgs).toMatch(/headcount must be a whole number/)
    expect(msgs).toMatch(/start and end must differ/)
    expect(msgs).toMatch(/listed twice/)
    expect(msgs).toMatch(/unknown day "xyz"/)
    expect(validateShifts([{ name: 'Off', start: '08:00', end: '16:00', days: ['mon'], headcount: 0 }], 's')
      .map((i) => i.message).join()).toMatch(/no one is ever on shift/)
  })
})

/** One-step model with the given staffing. */
function single(staff: Pick<StepConfig, 'servers' | 'shifts'>, interarrival = exponential(2), service = exponential(1)): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival, routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', ...staff, service, routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  }
}

describe('network with shifts: validation', () => {
  it('requires exactly one of servers or shifts, and valid shifts', () => {
    const both = single({ servers: 1, shifts: [{ name: 'A', start: '08:00', end: '16:00', days: ['mon'], headcount: 1 }] })
    expect(validateNetwork(both).map((i) => i.message).join()).toMatch(/either servers or shifts, not both/)
    const neither = single({})
    expect(validateNetwork(neither).map((i) => i.message).join()).toMatch(/servers must be a positive integer/)
    const bad = single({ shifts: [{ name: 'A', start: '08:00', end: '16:00', days: ['mon'], headcount: 0 }] })
    expect(validateNetwork(bad)[0].path).toBe('steps[0].shifts')
    expect(() => runNetwork(bad, { duration: 10, seed: 1 })).toThrow(/no one is ever on shift/)
  })

  it('rejects a malformed start date', () => {
    const m = single({ servers: 1 })
    expect(() => runNetwork(m, { duration: 10, seed: 1, startDate: '2026-13-01' })).toThrow(/not a real date/)
  })
})

describe('network with shifts: exact behaviour (fixed times)', () => {
  // One worker, 09:00-17:00 Mon-Fri. One item an hour, 24/7. The run starts Monday 00:00.
  const shift: ShiftTemplate[] = [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 1 }]

  it('does no work before the first shift starts', () => {
    const r = runNetwork(single({ shifts: shift }, constant(60), constant(30)), { duration: 9 * HOUR - 1, seed: 1 })
    expect(r.arrived).toBe(8)
    expect(r.steps.s.completed).toBe(0)
    expect(r.steps.s.rosteredMinutes).toBe(0)
    expect(r.steps.s.utilisation).toBe(0)
  })

  it('works exactly the rostered hours when handle times fit the shift', () => {
    // 30-minute items: 16 per day, 80 per week, no overrun; backlog grows (168 arrive).
    const r = runNetwork(single({ shifts: shift }, constant(60), constant(30)), { duration: WEEK, seed: 1 })
    expect(r.steps.s.completed).toBe(80)
    expect(r.steps.s.overrunMinutes).toBe(0)
    expect(r.steps.s.rosteredMinutes).toBe(5 * 8 * HOUR)
    expect(r.steps.s.utilisation).toBe(1)
    expect(r.arrived).toBe(r.exited.done + r.workInProgressAtEnd)
  })

  it('finishes the item in hand at shift end and reports the overrun', () => {
    // 45-minute items: starts at 09:00, 09:45, ..., 16:30 (11 a day); the last ends 17:15.
    const r = runNetwork(single({ shifts: shift }, constant(60), constant(45)), { duration: WEEK, seed: 1 })
    expect(r.steps.s.completed).toBe(55)
    expect(r.steps.s.overrunMinutes).toBe(5 * 15)
    expect(r.steps.s.utilisation).toBe(1)
  })

  it('honours the start date: a run starting Saturday does nothing until Monday', () => {
    const r = runNetwork(single({ shifts: shift }, constant(60), constant(30)), {
      duration: 2 * DAY + 9 * HOUR, seed: 1, startDate: '2026-11-14',
    })
    expect(r.steps.s.completed).toBe(0)
    const later = runNetwork(single({ shifts: shift }, constant(60), constant(30)), {
      duration: 2 * DAY + 10 * HOUR, seed: 1, startDate: '2026-11-14',
    })
    expect(later.steps.s.completed).toBe(2)
  })
})

describe('network with shifts: queueing validation', () => {
  it('a 24/7 roster reproduces fixed staffing exactly (same seed, same results)', () => {
    const allDay: ShiftTemplate[] = [{ name: 'All day', start: '00:00', end: '24:00', days: WEEKDAYS, headcount: 3 }]
    const cfg = { duration: 50_000, warmup: 5_000, seed: 7 }
    const fixed = runNetwork(single({ servers: 3 }, exponential(1), exponential(2.5)), cfg)
    const rostered = runNetwork(single({ shifts: allDay }, exponential(1), exponential(2.5)), cfg)
    expect(rostered).toEqual(fixed)
  })

  it('a 24/7 roster split into three 8-hour shifts still matches M/M/c theory', () => {
    const shifts: ShiftTemplate[] = [
      { name: 'Night', start: '22:00', end: '06:00', days: WEEKDAYS, headcount: 3 },
      { name: 'Day', start: '06:00', end: '14:00', days: WEEKDAYS, headcount: 3 },
      { name: 'Evening', start: '14:00', end: '22:00', days: WEEKDAYS, headcount: 3 },
    ]
    expect(compileRoster(shifts).constant).toBe(true)
    const theory = mmc(3, 1, 1 / 2.5)
    const sim = replicate((seed) => {
      const r = runNetwork(single({ shifts }, exponential(1), exponential(2.5)), { duration: 50_000, warmup: 5_000, seed })
      return { wait: r.steps.s.meanWait, util: r.steps.s.utilisation }
    }, 30)
    expectClose(sim.wait, theory.meanWait)
    expectClose(sim.util, theory.utilisation)
  })

  it('conserves work under a part-time roster: busy + overrun time = arrivals x mean handle time', () => {
    // 10 workers 08:00-16:00 every day; 144 items a day with mean 20 minutes:
    // 2,880 work-minutes a day against 4,800 rostered => about 60% utilisation.
    const shifts: ShiftTemplate[] = [{ name: 'Day', start: '08:00', end: '16:00', days: WEEKDAYS, headcount: 10 }]
    const duration = 8 * WEEK
    const warmup = WEEK
    const sim = replicate((seed) => {
      const r = runNetwork(single({ shifts }, exponential(10), exponential(20)), { duration, warmup, seed })
      const s = r.steps.s
      return {
        workPerMinute: (s.utilisation * s.rosteredMinutes + s.overrunMinutes) / (duration - warmup),
        util: s.utilisation,
        backlogEnd: s.waitingAtEnd,
        conserved: r.arrived - r.exited.done - r.workInProgressAtEnd,
      }
    }, 20)
    expectClose(sim.workPerMinute, 20 / 10, 0.03)
    expectClose(sim.util, 2880 / 4800, 0.04)
    expect(sim.conserved.mean).toBe(0)
  })
})

describe('network with shifts: reference claims scenario v0.1 (FNOL, synthetic)', () => {
  // Confluence "Reference Scenario — Claims Assumptions v0.1": 80,000 Auto claims a
  // year arriving 24/7 (arrival profiles come in a later slice); FNOL 10/20/45 minutes;
  // 15% NIGO callback back into FNOL. Roster below is an illustrative synthetic one.
  const perMinute = 80_000 / 365 / DAY
  const shifts: ShiftTemplate[] = [
    { name: 'Early', start: '07:00', end: '15:00', days: MON_TO_FRI, headcount: 9 },
    { name: 'Late', start: '13:00', end: '21:00', days: MON_TO_FRI, headcount: 9 },
    { name: 'Weekend', start: '08:00', end: '20:00', days: ['sat', 'sun'], headcount: 6 },
  ]
  const model: NetworkModel = {
    sources: [{ id: 'channels', interarrival: exponential(1 / perMinute), routes: [{ to: 'fnol', share: 100 }] }],
    steps: [{
      id: 'fnol', shifts, service: triangular(10, 20, 45), queueOrder: 'rework-first',
      routes: [{ to: 'closed', share: 85 }, { to: 'fnol', share: 15, rework: true }],
    }],
    exits: ['closed'],
    defaultShrinkage: NO_SHRINKAGE,
  }
  const workPerWeek = (perMinute / 0.85) * 25 * WEEK
  const rosteredPerWeek = compileRoster(shifts).weeklyWorkerMinutes

  it('utilisation matches workload / rostered hours', () => {
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 9 * WEEK, warmup: WEEK, seed })
      return { util: r.steps.fnol.utilisation, overrun: r.steps.fnol.overrunMinutes }
    }, 10)
    // Overrun minutes are real work done outside the roster, so subtract them.
    const expected = (workPerWeek * 8 - sim.overrun.mean) / (rosteredPerWeek * 8)
    expectClose(sim.util, expected, 0.03)
    expect(expected).toBeGreaterThan(0.8)
  })

  it('builds a weekend backlog that weekday shifts clear by Tuesday evening', () => {
    // Snapshot the queue at Monday 07:00 and Tuesday 21:00 of week 5.
    const sim = replicate((seed) => {
      const monday = runNetwork(model, { duration: 4 * WEEK + 7 * HOUR, seed })
      const tuesday = runNetwork(model, { duration: 4 * WEEK + DAY + 21 * HOUR, seed })
      return { monday: monday.steps.fnol.waitingAtEnd, tuesday: tuesday.steps.fnol.waitingAtEnd }
    }, 10)
    expect(sim.monday.mean).toBeGreaterThan(150)
    expect(sim.tuesday.mean).toBeLessThan(sim.monday.mean / 10)
  })
})
