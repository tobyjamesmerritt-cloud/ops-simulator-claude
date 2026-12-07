import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import { compileArrivalPattern, validateArrivalPattern, type ArrivalPattern } from '../src/simulation/des/arrival-pattern'
import { runNetwork, validateNetwork, type NetworkModel } from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { mmc } from '../src/simulation/des/queueing-theory'
import type { Rng } from '../src/simulation/des/rng'
import { AUTO_PD_ARRIVALS, AUTO_PD_PER_WEEK } from './fixtures/reference-auto-pd'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const DAY = 1440
const HOUR = 60
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

/** A Poisson count must be within 4 standard deviations of its expected value. */
function expectPoissonClose(count: number, expected: number): void {
  expect(Math.abs(count - expected)).toBeLessThanOrEqual(4 * Math.sqrt(expected) + 1)
}

/** One source feeding a step that never queues, so arrivals are all we measure. */
function shop(pattern: ArrivalPattern): NetworkModel {
  return {
    sources: [{ id: 'in', pattern, routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', servers: 10_000, service: constant(1), routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  }
}

/** A random number generator that always returns the same value. */
const fixedRng = (u: number): Rng => ({ next: () => u })
/** u such that the exponential draw -ln(1 - u) equals 1 exactly enough for tests. */
const U_FOR_ONE = 1 - Math.exp(-1)

describe('arrival pattern: validation', () => {
  it('accepts a full pattern and a flat one', () => {
    expect(validateArrivalPattern({ perDay: 10 }, 'p')).toEqual([])
    expect(validateArrivalPattern(AUTO_PD_ARRIVALS, 'p')).toEqual([])
  })

  it('names the setting that is wrong', () => {
    const msgs = (x: unknown): string => validateArrivalPattern(x, 'p').map((i) => `${i.path}: ${i.message}`).join(' | ')
    expect(msgs({ perDay: 0 })).toMatch(/p\.perDay: perDay must be a number above 0/)
    expect(msgs({ perDay: 5, weekly: [1, 2, 3] })).toMatch(/p\.weekly: weekly needs exactly 7 values/)
    expect(msgs({ perDay: 5, monthly: Array(11).fill(1) })).toMatch(/p\.monthly: monthly needs exactly 12/)
    expect(msgs({ perDay: 5, hourly: Array(24).fill(0) })).toMatch(/p\.hourly: hourly needs at least one weight above 0/)
    expect(msgs({ perDay: 5, weekly: [1, 1, 1, -1, 1, 1, 1] })).toMatch(/p\.weekly\[3\]: weight must be a number, 0 or more/)
    expect(msgs({ perDay: 5, weekly: [1, 1, 1, NaN, 1, 1, 1] })).toMatch(/p\.weekly\[3\]/)
    expect(msgs(null)).toMatch(/pattern must be an object/)
  })

  it('a source needs exactly one of interarrival or pattern', () => {
    const m = shop({ perDay: 10 })
    expect(validateNetwork(m)).toEqual([])
    m.sources[0].interarrival = exponential(5)
    expect(validateNetwork(m).map((i) => i.message).join()).toMatch(/either interarrival or pattern/)
    delete m.sources[0].interarrival
    delete m.sources[0].pattern
    expect(validateNetwork(m).map((i) => i.message).join()).toMatch(/either interarrival or pattern/)
  })

  it('a bad pattern stops the run, and a monthly shape needs a start date', () => {
    expect(() => runNetwork(shop({ perDay: -1 }), { duration: DAY, seed: 1 })).toThrow(/perDay/)
    const seasonal = shop({ perDay: 10, monthly: Array(12).fill(1) })
    expect(() => runNetwork(seasonal, { duration: DAY, seed: 1 })).toThrow(/needs the run startDate/)
    expect(() => runNetwork(seasonal, { duration: DAY, seed: 1, startDate: '2027-01-01' })).not.toThrow()
  })
})

describe('arrival pattern: exact timing (fixed random numbers)', () => {
  it('a flat pattern of 1440 a day with a draw of 1 arrives after exactly 1 minute', () => {
    const p = compileArrivalPattern({ perDay: 1440 })
    expect(p.next(0, fixedRng(U_FOR_ONE))).toBeCloseTo(1, 9)
    expect(p.next(100, fixedRng(U_FOR_ONE))).toBeCloseTo(101, 9)
  })

  it('skips closed hours: only 09:00-10:00 open means the first arrival is just after 09:00', () => {
    const hourly = Array(24).fill(0)
    hourly[9] = 1
    // All of the day's 1440 arrivals fall in one hour: 24 a minute.
    const p = compileArrivalPattern({ perDay: 1440, hourly })
    expect(p.rateAt(9 * HOUR + 5)).toBeCloseTo(24, 9)
    expect(p.rateAt(10 * HOUR)).toBe(0)
    expect(p.next(0, fixedRng(U_FOR_ONE))).toBeCloseTo(9 * HOUR + 1 / 24, 9)
    // After the hour closes, the next arrival is in tomorrow's open hour.
    expect(p.next(10 * HOUR, fixedRng(U_FOR_ONE))).toBeCloseTo(DAY + 9 * HOUR + 1 / 24, 9)
  })

  it('carries the draw across hours when the rate changes', () => {
    const hourly = Array(24).fill(0)
    hourly[0] = 1 // two open hours share the day's 1440: 12 a minute in each
    hourly[1] = 1
    const p = compileArrivalPattern({ perDay: 1440, hourly })
    // Starting 1/24 minute before hour 0 ends uses half the draw (12 x 1/24); the rest takes 1/24 more.
    expect(p.next(HOUR - 1 / 24, fixedRng(U_FOR_ONE))).toBeCloseTo(HOUR + 1 / 24, 9)
  })

  it('a weekly shape with Monday closed starts on Tuesday; the start date sets the weekday', () => {
    const weekly = [0, 1, 1, 1, 1, 1, 1]
    expect(compileArrivalPattern({ perDay: 1440, weekly }).next(0, fixedRng(U_FOR_ONE))).toBeGreaterThan(DAY)
    // 2027-01-03 is a Sunday: the run starts open.
    expect(compileArrivalPattern({ perDay: 1440, weekly }, '2027-01-03').next(0, fixedRng(U_FOR_ONE))).toBeLessThan(DAY)
  })

  it('shapes are relative: scaling all weights by 10 changes nothing', () => {
    const a = compileArrivalPattern({ perDay: 100, weekly: [12, 11, 10, 9, 8.5, 1.5, 1] })
    const b = compileArrivalPattern({ perDay: 100, weekly: [120, 110, 100, 90, 85, 15, 10] })
    for (const t of [0, 3 * DAY + 7, 6 * DAY + 100]) expect(a.rateAt(t)).toBeCloseTo(b.rateAt(t), 12)
  })
})

describe('arrival pattern: expected volumes keep the stated average', () => {
  it('weekly keeps the weekly total; reference Mon-Sun split matches the scenario page', () => {
    const p = compileArrivalPattern(AUTO_PD_ARRIVALS, '2027-01-04') // a Monday in January
    // Weekly total over a winter week: 1,500 x the winter factor; split per the shape.
    const days = Array.from({ length: 7 }, (_, d) => p.expectedBetween(d * DAY, (d + 1) * DAY))
    const week = sum(days)
    const shares = days.map((x) => (100 * x) / week)
    expect(shares.map((s) => Math.round(s * 10) / 10)).toEqual([22.6, 20.8, 18.9, 17.0, 16.0, 2.8, 1.9])
    // Without seasonality, a week is exactly 1,500.
    const flatYear = compileArrivalPattern({ ...AUTO_PD_ARRIVALS, monthly: undefined })
    expect(flatYear.expectedBetween(0, 7 * DAY)).toBeCloseTo(AUTO_PD_PER_WEEK, 6)
    expect(flatYear.expectedBetween(0, DAY)).toBeCloseTo((AUTO_PD_PER_WEEK * 120) / 530, 6) // Monday ~ 340
  })

  it('monthly keeps the yearly total (months weighted by their days)', () => {
    const yearly = AUTO_PD_ARRIVALS.perDay * 365
    const seasonOnly = compileArrivalPattern({ ...AUTO_PD_ARRIVALS, weekly: undefined }, '2027-01-01') // 365 days
    expect(seasonOnly.expectedBetween(0, 365 * DAY)).toBeCloseTo(yearly, 6)
    // With a weekly shape too, a year is 52 weeks and a day, so it is exact only to
    // within that extra day (2027 has 53 Fridays): within 0.1%.
    const p = compileArrivalPattern(AUTO_PD_ARRIVALS, '2027-01-01')
    expect(Math.abs(p.expectedBetween(0, 365 * DAY) / yearly - 1)).toBeLessThan(0.001)
    // January (winter, 120) vs July (summer, 80): 1.5x per day.
    const jan = seasonOnly.expectedBetween(0, 31 * DAY) / 31
    const julStart = (31 + 28 + 31 + 30 + 31 + 30) * DAY
    const jul = seasonOnly.expectedBetween(julStart, julStart + 31 * DAY) / 31
    expect(jan / jul).toBeCloseTo(1.5, 9)
  })

  it('hourly keeps each day total', () => {
    const hourly = Array(24).fill(0)
    ;[2, 4, 6, 8, 9, 10, 10, 9, 8, 6, 4, 2, 1].forEach((w, i) => { hourly[7 + i] = w })
    const p = compileArrivalPattern({ perDay: 300, hourly })
    expect(p.expectedBetween(0, DAY)).toBeCloseTo(300, 6)
    expect(p.expectedBetween(0, 7 * HOUR)).toBe(0)
    expect(p.expectedBetween(20 * HOUR, DAY)).toBe(0)
  })
})

describe('arrival pattern: simulated arrivals follow the shape', () => {
  it('weekly: each weekday gets its share over a year of Mondays..Sundays', () => {
    const pattern: ArrivalPattern = { perDay: 200, weekly: [120, 110, 100, 90, 85, 15, 10] }
    const r = runNetwork(shop(pattern), { duration: 364 * DAY, seed: 11, bucketMinutes: DAY })
    const perDay = r.timeline!.arrivedBySource.in
    const p = compileArrivalPattern(pattern)
    for (let wd = 0; wd < 7; wd++) {
      const count = sum(perDay.filter((_, d) => d % 7 === wd))
      expectPoissonClose(count, 52 * p.expectedBetween(wd * DAY, (wd + 1) * DAY))
    }
    expectPoissonClose(r.arrived, 200 * 364)
  })

  it('hourly: nothing arrives in closed hours, and open hours get their share', () => {
    const hourly = Array(24).fill(0)
    ;[2, 4, 6, 8, 9, 10, 10, 9, 8, 6, 4, 2, 1].forEach((w, i) => { hourly[7 + i] = w })
    const pattern: ArrivalPattern = { perDay: 300, hourly }
    const days = 60
    const r = runNetwork(shop(pattern), { duration: days * DAY, seed: 12, bucketMinutes: HOUR })
    const perHour = r.timeline!.arrivedBySource.in
    const p = compileArrivalPattern(pattern)
    for (let h = 0; h < 24; h++) {
      const count = sum(perHour.filter((_, i) => i % 24 === h))
      if (hourly[h] === 0) expect(count).toBe(0)
      else expectPoissonClose(count, days * p.expectedBetween(h * HOUR, (h + 1) * HOUR))
    }
  })

  it('weekly x monthly x hourly over a year: the yearly total matches the stated average', () => {
    const hourly = Array(24).fill(1)
    for (let h = 0; h < 6; h++) hourly[h] = 0.2
    const pattern: ArrivalPattern = { ...AUTO_PD_ARRIVALS, hourly }
    const r = runNetwork(shop(pattern), { duration: 365 * DAY, seed: 13, startDate: '2027-01-01', bucketMinutes: DAY })
    expectPoissonClose(r.arrived, AUTO_PD_ARRIVALS.perDay * 365)
    // Winter quarter (Jan-Feb + Dec) clearly above summer (Jun-Aug).
    const perDay = r.timeline!.arrivedBySource.in
    const winter = sum(perDay.slice(0, 59)) + sum(perDay.slice(334, 365))
    const summer = sum(perDay.slice(151, 243))
    expect(winter / 90 / (summer / 92)).toBeGreaterThan(1.35)
    expect(winter / 90 / (summer / 92)).toBeLessThan(1.65)
  })

  it('is repeatable: same seed gives identical runs, a different seed differs', () => {
    const cfg = { duration: 28 * DAY, startDate: '2027-01-01', bucketMinutes: DAY }
    const a = runNetwork(shop(AUTO_PD_ARRIVALS), { ...cfg, seed: 5 })
    const b = runNetwork(shop(AUTO_PD_ARRIVALS), { ...cfg, seed: 5 })
    const c = runNetwork(shop(AUTO_PD_ARRIVALS), { ...cfg, seed: 6 })
    expect(a).toEqual(b)
    expect(a.timeline!.arrivedBySource.in).not.toEqual(c.timeline!.arrivedBySource.in)
  })
})

describe('arrival pattern: queueing validation', () => {
  it('a flat pattern is a Poisson source: M/M/2 wait and utilisation match theory', () => {
    // 0.5 a minute = 720 a day; two workers with mean 3 minutes: utilisation 0.75.
    const lambda = 0.5, mu = 1 / 3
    const model: NetworkModel = {
      sources: [{ id: 'in', pattern: { perDay: lambda * DAY }, routes: [{ to: 's', share: 100 }] }],
      steps: [{ id: 's', servers: 2, service: exponential(1 / mu), routes: [{ to: 'done', share: 100 }] }],
      exits: ['done'],
      defaultShrinkage: NO_SHRINKAGE,
    }
    const theory = mmc(2, lambda, mu)
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 50_000, warmup: 5_000, seed })
      return { wait: r.steps.s.meanWait, util: r.steps.s.utilisation }
    }, 30)
    const tol = (s: { mean: number; ci95: number }, t: number): number => Math.max(3 * s.ci95, 0.05 * t)
    expect(Math.abs(sim.wait.mean - theory.meanWait)).toBeLessThanOrEqual(tol(sim.wait, theory.meanWait))
    expect(Math.abs(sim.util.mean - theory.utilisation)).toBeLessThanOrEqual(tol(sim.util, theory.utilisation))
  })
})
