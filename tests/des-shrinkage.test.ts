import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import { compileRoster, MINUTES_PER_DAY as DAY, MINUTES_PER_WEEK as WEEK, MON_TO_FRI, weekOffsetOfDate, type ShiftTemplate } from '../src/simulation/des/calendar'
import {
  effectiveShrinkage, runNetwork, shrinkageWarnings, validateNetwork, type NetworkModel, type StepConfig,
} from '../src/simulation/des/network'
import {
  DEFAULT_SHRINKAGE, LOW_SHRINKAGE_WARNING_PERCENT, NO_SHRINKAGE, OFF_WORK_BLOCK_MINUTES, PresenceTracker, binomial,
  shrinkageTotals, type Shrinkage,
} from '../src/simulation/des/shrinkage'
import { createRng } from '../src/simulation/des/rng'
import { referenceAutoPd } from './fixtures/reference-auto-pd'

// Generic one-step shop; nothing here is specific to any industry.
function shop(step: Partial<StepConfig> = {}, model: Partial<NetworkModel> = {}, interarrival = exponential(10)): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival, routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', servers: 10, service: exponential(50), routes: [{ to: 'done', share: 100 }], ...step }],
    exits: ['done'],
    ...model,
  }
}

const absenceOnly = (percent: number): Shrinkage => ({ components: [{ name: 'Absence', percent, type: 'absence' }] })
const offWorkOnly = (percent: number): Shrinkage => ({ components: [{ name: 'Breaks', percent, type: 'off-work' }] })

const DAY_SHIFT: ShiftTemplate[] = [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 20 }]

describe('shrinkage: settings and validation', () => {
  it('is never zero by default: about 21% (12% absence, 9% off work)', () => {
    const t = shrinkageTotals(DEFAULT_SHRINKAGE)
    expect(t.totalPercent).toBe(21)
    expect(t.absencePercent).toBe(12)
    expect(t.offWorkPercent).toBe(9)
    const m = shop()
    expect(effectiveShrinkage(m, m.steps[0])).toBe(DEFAULT_SHRINKAGE)
  })

  it('a step setting beats the model default, which beats the engine default', () => {
    const own = absenceOnly(15)
    const m = shop({ shrinkage: own }, { defaultShrinkage: offWorkOnly(12) })
    expect(effectiveShrinkage(m, m.steps[0])).toBe(own)
    const m2 = shop({}, { defaultShrinkage: offWorkOnly(12) })
    expect(shrinkageTotals(effectiveShrinkage(m2, m2.steps[0])).offWorkPercent).toBe(12)
  })

  it('rejects bad components and totals of 100% or more', () => {
    const bad: Shrinkage = {
      components: [
        { name: '', percent: 5, type: 'absence' },
        { name: 'X', percent: -1, type: 'absence' },
        { name: 'Y', percent: 10, type: 'holiday' as never },
      ],
    }
    const paths = validateNetwork(shop({ shrinkage: bad })).map((i) => i.path)
    expect(paths).toContain('steps[0].shrinkage.components[0].name')
    expect(paths).toContain('steps[0].shrinkage.components[1].percent')
    expect(paths).toContain('steps[0].shrinkage.components[2].type')
    const all = validateNetwork(shop({}, { defaultShrinkage: absenceOnly(100) }))
    expect(all.map((i) => i.path)).toContain('defaultShrinkage')
    expect(() => runNetwork(shop({ shrinkage: absenceOnly(100) }), { duration: DAY, seed: 1 })).toThrow(/below 100%/)
  })

  it(`warns (but still runs) when shrinkage is zero or below ${LOW_SHRINKAGE_WARNING_PERCENT}%`, () => {
    expect(shrinkageWarnings(shop())).toEqual([])
    expect(shrinkageWarnings(shop({ shrinkage: NO_SHRINKAGE }))[0].message).toMatch(/no shrinkage/)
    expect(shrinkageWarnings(shop({ shrinkage: absenceOnly(5) }))[0].message).toMatch(/only 5%/)
    expect(validateNetwork(shop({ shrinkage: NO_SHRINKAGE }))).toEqual([])
  })
})

describe('shrinkage: random draws', () => {
  it('binomial has the right mean and variance, and handles edge cases', () => {
    const rng = createRng(7)
    const n = 40
    const p = 0.12
    const xs = Array.from({ length: 40_000 }, () => binomial(n, p, rng))
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length
    const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1)
    expect(mean).toBeCloseTo(n * p, 1)
    expect(variance).toBeCloseTo(n * p * (1 - p), 0)
    expect(xs.every((x) => Number.isInteger(x) && x >= 0 && x <= n)).toBe(true)
    expect(binomial(0, 0.5, rng)).toBe(0)
    expect(binomial(10, 0, rng)).toBe(0)
    expect(binomial(10, 1, rng)).toBe(10)
    const big = binomial(100_000, 0.3, rng)
    expect(Math.abs(big - 30_000)).toBeLessThan(1_000)
  })

  it('with no absence, presence follows the roster exactly (overnight, weekend, any start day)', () => {
    const shifts: ShiftTemplate[] = [
      { name: 'Early', start: '07:00', end: '15:00', days: MON_TO_FRI, headcount: 4 },
      { name: 'Late', start: '14:00', end: '22:30', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'], headcount: 3 },
      { name: 'Night', start: '22:00', end: '06:00', days: ['sun', 'mon'], headcount: 2 },
      { name: 'Weekend', start: '00:00', end: '24:00', days: ['sun'], headcount: 1 },
    ]
    for (const date of ['2026-11-16', '2026-11-19', '2026-11-22']) {
      const w = weekOffsetOfDate(date)
      const roster = compileRoster(shifts, w)
      const tracker = new PresenceTracker({ shifts }, w, 0, true)
      const rng = createRng(1)
      for (let t = 0; t < 2 * WEEK; t += 15) expect(tracker.presentAt(t, rng)).toBe(roster.capacityAt(t))
    }
  })
})

describe('shrinkage: effect on available time', () => {
  it('the default leaves about 79% of rostered time available (24/7 staffing)', () => {
    const r = runNetwork(shop(), { duration: 52 * WEEK, seed: 3 })
    const s = r.steps.s
    expect(s.rosteredMinutes).toBeCloseTo(10 * 52 * WEEK, 0)
    expect(s.availableMinutes / s.rosteredMinutes).toBeCloseTo(0.79, 2)
    expect(s.absenceMinutes / s.rosteredMinutes).toBeCloseTo(0.12, 2)
    expect(s.offWorkMinutes / s.rosteredMinutes).toBeCloseTo(0.09, 2)
    expect(s.availableMinutes + s.absenceMinutes + s.offWorkMinutes).toBeCloseTo(s.rosteredMinutes, 3)
  })

  it('absence takes whole shifts: daily available time is a whole number of shifts', () => {
    const r = runNetwork(shop({ servers: undefined, shifts: DAY_SHIFT, shrinkage: absenceOnly(10) }), {
      duration: 26 * WEEK, seed: 5, bucketMinutes: DAY,
    })
    // Rounded: event times are fractional, so period totals carry float noise.
    const available = r.timeline!.steps.s.availableMinutes.map(Math.round)
    expect(available.every((m) => m % 480 === 0)).toBe(true)
    // Not the same every day: absence is random.
    expect(new Set(available.filter((m) => m > 0)).size).toBeGreaterThan(3)
    expect(r.steps.s.availableMinutes / r.steps.s.rosteredMinutes).toBeCloseTo(0.9, 2)
    expect(r.steps.s.offWorkMinutes).toBe(0)
  })

  it(`off-work time comes in ${OFF_WORK_BLOCK_MINUTES}-minute blocks and meets its share on average`, () => {
    const r = runNetwork(shop({ servers: undefined, shifts: DAY_SHIFT, shrinkage: offWorkOnly(9) }), {
      duration: 26 * WEEK, seed: 5, bucketMinutes: DAY,
    })
    const available = r.timeline!.steps.s.availableMinutes.map(Math.round)
    expect(available.every((m) => m % OFF_WORK_BLOCK_MINUTES === 0)).toBe(true)
    expect(r.steps.s.absenceMinutes).toBe(0)
    expect(r.steps.s.availableMinutes / r.steps.s.rosteredMinutes).toBeCloseTo(0.91, 2)
  })

  it('daily available minutes add up to the summary', () => {
    const r = runNetwork(shop(), { duration: 8 * WEEK, seed: 9, bucketMinutes: DAY })
    const sum = r.timeline!.steps.s.availableMinutes.reduce((a, b) => a + b, 0)
    expect(sum).toBeCloseTo(r.steps.s.availableMinutes, 6)
  })
})

describe('shrinkage: invariants', () => {
  it('is repeatable per seed; with no shrinkage, available time equals rostered time', () => {
    const a = runNetwork(shop(), { duration: 4 * WEEK, seed: 11 })
    const b = runNetwork(shop(), { duration: 4 * WEEK, seed: 11 })
    expect(a).toEqual(b)
    expect(runNetwork(shop(), { duration: 4 * WEEK, seed: 12 })).not.toEqual(a)
    const none = runNetwork(shop({ shrinkage: NO_SHRINKAGE }), { duration: 4 * WEEK, seed: 11 })
    expect(none.steps.s.availableMinutes).toBe(none.steps.s.rosteredMinutes)
    expect(none.steps.s.utilisation).toBe(none.steps.s.utilisationOfRostered)
  })

  it('conserves work: arrived = completed + waiting + in service', () => {
    const r = runNetwork(shop({ servers: undefined, shifts: DAY_SHIFT }, {}, exponential(4)), { duration: 8 * WEEK, seed: 2 })
    const s = r.steps.s
    expect(r.arrived).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd)
  })

  it('busy time matches the workload, and utilisation is measured against available time', () => {
    // Fixed 50-minute items, one every 10 minutes: 5 workers' worth of work for 10 rostered.
    const r = runNetwork(shop({ service: constant(50) }, {}, constant(10)), { duration: 52 * WEEK, seed: 4 })
    const s = r.steps.s
    expect(s.utilisationOfRostered).toBeCloseTo(0.5, 2)
    expect(s.utilisation).toBeCloseTo(0.5 / 0.79, 2)
  })

  it('SIM-114: items finished after a break was due count as worked and workable, so a flooded step is exactly 100% busy', () => {
    const r = runNetwork(shop({ service: constant(50) }, {}, constant(1)), { duration: 4 * WEEK, warmup: DAY, seed: 4, bucketMinutes: DAY })
    const s = r.steps.s
    expect(s.lateFinishMinutes).toBeGreaterThan(0)
    expect(s.lateFinishMinutes).toBeLessThanOrEqual(s.absenceMinutes + s.offWorkMinutes)
    // The old figure, busy / available, is what went over 100%.
    expect((s.utilisationOfRostered * s.rosteredMinutes) / s.availableMinutes).toBeGreaterThan(1)
    expect(s.utilisation).toBeCloseTo(1, 9)
    const st = r.timeline!.steps.s
    st.busyMinutes.slice(1).forEach((b, d) => expect(st.workableMinutes[d + 1]).toBeCloseTo(b, 6))
  })

  it('headcount 10 -> about 7.9 effective: a load that 10 people can carry becomes a growing backlog', () => {
    // 8.5 workers' worth of work: fine for 10 people with no shrinkage, too much for 7.9.
    const base = shop({ service: constant(50) }, {}, exponential(50 / 8.5))
    const cfg = { duration: 13 * WEEK, seed: 6 }
    const without = runNetwork({ ...base, defaultShrinkage: NO_SHRINKAGE }, cfg)
    const withDefault = runNetwork(base, cfg)
    expect(without.steps.s.waitingAtEnd).toBeLessThan(100)
    // Short by about 0.6 of a worker for 13 weeks: roughly 1,500 items behind.
    expect(withDefault.steps.s.waitingAtEnd).toBeGreaterThan(800)
    expect(withDefault.steps.s.availableMinutes / cfg.duration).toBeCloseTo(7.9, 1)
  })
})

describe('shrinkage: reference claims scenario (Auto PD v1, synthetic)', () => {
  it('21% office shrinkage turns 50 handlers that keep up into a team that falls behind', () => {
    // Handling needs about 43 workers' worth of work (Reference Scenario touch times);
    // 50 rostered minus 21% leaves about 39.5 available.
    const cfg = { duration: 13 * WEEK, seed: 8 }
    const without = runNetwork(referenceAutoPd(), cfg)
    const withShrinkage = runNetwork(referenceAutoPd({ shrinkage: DEFAULT_SHRINKAGE }), cfg)
    expect(without.steps.handling.utilisationOfRostered).toBeLessThan(0.9)
    expect(without.steps.handling.waitingAtEnd).toBeLessThan(100)
    expect(withShrinkage.steps.handling.utilisation).toBeGreaterThan(0.98)
    expect(withShrinkage.steps.handling.waitingAtEnd).toBeGreaterThan(1_000)
  })
})
