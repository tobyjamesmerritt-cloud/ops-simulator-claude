import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import { runNetwork, type NetworkModel } from '../src/simulation/des/network'
import { summarise } from '../src/simulation/des/replications'
import {
  DEFAULT_OVERLOAD_MULTIPLE, DEFAULT_REPLICATIONS, dayEndPeriods, detectOverload, rangeOf, runReplications,
} from '../src/simulation/des/run-summary'
import { referenceAutoPd } from './fixtures/reference-auto-pd'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const DAY = 1440

// Deterministic: 144 items a day arrive, the step can do 72 a day, so the queue grows by
// about 72 a day and reaches N days of intake after about 2N days.
const overloaded: NetworkModel = {
  sources: [{ id: 'in', interarrival: constant(10), routes: [{ to: 'a', share: 100 }] }],
  steps: [{ id: 'a', servers: 1, service: constant(20), routes: [{ to: 'out', share: 100 }] }],
  exits: ['out'],
  defaultShrinkage: NO_SHRINKAGE,
}

// Random, comfortably staffed (M/M/2 at 60% busy) with some rework.
const healthy: NetworkModel = {
  sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 'a', share: 100 }] }],
  steps: [
    { id: 'a', servers: 2, service: exponential(10), routes: [{ to: 'b', share: 90 }, { to: 'a', share: 10, rework: true }] },
    { id: 'b', servers: 1, service: exponential(4), routes: [{ to: 'out', share: 100 }] },
  ],
  exits: ['out'],
  defaultShrinkage: NO_SHRINKAGE,
}

describe('overload rule (one run)', () => {
  it('defaults to 10 × daily intake', () => {
    expect(DEFAULT_OVERLOAD_MULTIPLE).toBe(10)
  })

  it('flags a step whose backlog reaches N days of intake, on the expected day', () => {
    const r = runNetwork(overloaded, { duration: 30 * DAY, seed: 1, bucketMinutes: DAY })
    const ov = detectOverload(r.timeline!)
    expect(ov.a.overloaded).toBe(true)
    // Backlog after day d is about 72(d + 1), intake about 144 a day: ratio about (d + 1) / 2,
    // so about 2N days. The exact day is pinned by the before/after checks below.
    expect(ov.a.firstDay).toBeGreaterThanOrEqual(18)
    expect(ov.a.firstDay).toBeLessThanOrEqual(20)
    expect(ov.a.intakeByDay[10]).toBeCloseTo(144, 0)
    expect(ov.a.backlogByDay).toHaveLength(30)
    // Not overloaded the day before.
    const d = ov.a.firstDay as number
    expect(ov.a.backlogByDay[d - 1] / ov.a.intakeByDay[d - 1]).toBeLessThan(10)
    expect(ov.a.backlogByDay[d] / ov.a.intakeByDay[d]).toBeGreaterThanOrEqual(10)
  })

  it('takes the multiple as a setting', () => {
    const r = runNetwork(overloaded, { duration: 30 * DAY, seed: 1, bucketMinutes: DAY })
    const two = detectOverload(r.timeline!, 2).a.firstDay as number
    expect(two).toBeGreaterThanOrEqual(2)
    expect(two).toBeLessThanOrEqual(4)
    expect(two).toBeLessThan(detectOverload(r.timeline!).a.firstDay as number)
    expect(detectOverload(r.timeline!, 100).a.overloaded).toBe(false)
  })

  it('gives the same answer from hourly periods as from daily ones', () => {
    const daily = detectOverload(runNetwork(overloaded, { duration: 25 * DAY, seed: 1, bucketMinutes: DAY }).timeline!)
    const hourly = detectOverload(runNetwork(overloaded, { duration: 25 * DAY, seed: 1, bucketMinutes: 60 }).timeline!)
    expect(hourly.a.firstDay).toBe(daily.a.firstDay)
    expect(hourly.a.backlogByDay).toEqual(daily.a.backlogByDay)
  })

  it('handles a part day at the end of the run', () => {
    expect(dayEndPeriods([1440, 2880, 3600])).toEqual([0, 1, 2])
    expect(dayEndPeriods([720, 1440, 2160])).toEqual([1, 2])
    const r = runNetwork(overloaded, { duration: 2.5 * DAY, seed: 1, bucketMinutes: DAY })
    const ov = detectOverload(r.timeline!)
    expect(ov.a.backlogByDay).toHaveLength(3)
    expect(ov.a.intakeByDay[2]).toBeCloseTo(144, -1) // averaged over 2.5 days, not 3
  })

  it('does not flag a comfortably staffed step', () => {
    const r = runNetwork(healthy, { duration: 60 * DAY, seed: 3, bucketMinutes: DAY })
    const ov = detectOverload(r.timeline!)
    expect(ov.a.overloaded).toBe(false)
    expect(ov.b.overloaded).toBe(false)
    expect(ov.a.peakRatio).toBeLessThan(1)
  })

  it('SIM-114: flags a step falling behind long before the backlog limit, with the numbers', () => {
    const r = runNetwork(overloaded, { duration: 5 * DAY, seed: 1, bucketMinutes: DAY })
    const { a } = detectOverload(r.timeline!)
    expect(a.overloaded).toBe(false)
    expect(a.fallingBehind).toBe(true)
    expect(a.arrivedPerDay).toBeCloseTo(144, 0)
    expect(a.canDoPerDay).toBeCloseTo(72, 6)
    // About 360 waiting at 72 a day: about 5 days.
    expect(a.minutesToClear / DAY).toBeCloseTo(r.steps.a.waitingAtEnd / 72, 6)
    expect(detectOverload(runNetwork(healthy, { duration: 60 * DAY, seed: 3, bucketMinutes: DAY }).timeline!).a.fallingBehind).toBe(false)
  })

  it('SIM-114: a step that work reaches late is judged from then on', () => {
    // The first step takes 8 days an item, so a gets nothing for 8 days, then 144 a day against 72.
    const m: NetworkModel = {
      ...overloaded,
      steps: [
        { id: 'slow', servers: 2000, service: constant(8 * DAY), routes: [{ to: 'a', share: 100 }] },
        overloaded.steps[0],
      ],
      sources: [{ id: 'in', interarrival: constant(10), routes: [{ to: 'slow', share: 100 }] }],
    }
    const { a } = detectOverload(runNetwork(m, { duration: 12 * DAY, seed: 1, bucketMinutes: DAY }).timeline!)
    // Over all 12 days only 48 a day arrived, which would look fine.
    expect(a.arrivedPerDay).toBeCloseTo(144, -1)
    expect(a.canDoPerDay).toBeCloseTo(72, 6)
    expect(a.fallingBehind).toBe(true)
  })

  it('SIM-114: working off a starting backlog is not falling behind', () => {
    const m: NetworkModel = {
      ...overloaded,
      steps: [{ ...overloaded.steps[0], servers: 3 }],
      startingInventory: [{ at: 'a', count: 5000 }],
    }
    const { a } = detectOverload(runNetwork(m, { duration: 5 * DAY, seed: 1, bucketMinutes: DAY }).timeline!)
    expect(a.backlogByDay[4]).toBeGreaterThan(1000)
    expect(a.fallingBehind).toBe(false)
  })

  it('SIM-114: a step nobody ever starts work at is behind, with no pace to give', () => {
    // The only shift is on Sunday and the run is Monday to Tuesday.
    const m: NetworkModel = {
      ...overloaded,
      steps: [{ id: 'a', shifts: [{ name: 'Sunday', days: ['sun'], start: '09:00', end: '17:00', headcount: 1 }], service: constant(20), routes: [{ to: 'out', share: 100 }] }],
    }
    const { a } = detectOverload(runNetwork(m, { duration: 2 * DAY, seed: 1, bucketMinutes: DAY }).timeline!)
    expect(a.fallingBehind).toBe(true)
    expect(a.canDoPerDay).toBeNaN()
    expect(a.minutesToClear).toBeNaN()
  })

  it('rejects periods that do not fit into a day, and a bad multiple', () => {
    const r = runNetwork(overloaded, { duration: 5 * DAY, seed: 1, bucketMinutes: 1000 })
    expect(() => detectOverload(r.timeline!)).toThrow(/fit whole into a day/)
    const ok = runNetwork(overloaded, { duration: 5 * DAY, seed: 1, bucketMinutes: DAY })
    expect(() => detectOverload(ok.timeline!, 0)).toThrow(/multiple/)
    expect(() => detectOverload(ok.timeline!, Number.NaN)).toThrow(/multiple/)
  })
})

describe('replications: results as ranges', () => {
  const cfg = { duration: 20 * DAY, warmup: 2 * DAY }
  const summary = runReplications(healthy, { ...cfg, replications: 8, baseSeed: 5 })

  it('defaults to 30 runs from seed 1', () => {
    expect(DEFAULT_REPLICATIONS).toBe(30)
    const s = runReplications(overloaded, { duration: 3 * DAY })
    expect(s.replications).toBe(30)
    expect(s.baseSeed).toBe(1)
    expect(s.arrived.n).toBe(30)
  })

  it('matches single runs with the same seeds', () => {
    const singles = [5, 6, 7, 8, 9, 10, 11, 12].map((seed) => runNetwork(healthy, { ...cfg, seed }))
    expect(summary.arrived).toEqual(summarise(singles.map((r) => r.arrived)))
    expect(summary.exited.out).toEqual(summarise(singles.map((r) => r.exited.out)))
    expect(summary.steps.a.completed).toEqual(summarise(singles.map((r) => r.steps.a.completed)))
    expect(summary.steps.b.meanWait.mean).toBeCloseTo(summarise(singles.map((r) => r.steps.b.meanWait)).mean, 6)
  })

  it('reports P10 <= P50 <= P90 for every figure', () => {
    const ranges = [summary.arrived, summary.meanTimeInNetwork, summary.steps.a.meanWait, summary.steps.a.utilisation, ...summary.openByDay]
    for (const r of ranges) {
      expect(r.p10).toBeLessThanOrEqual(r.p50)
      expect(r.p50).toBeLessThanOrEqual(r.p90)
    }
    expect(summary.openByDay).toHaveLength(20)
    expect(summary.steps.a.backlogByDay).toHaveLength(20)
  })

  it('is reproducible', () => {
    expect(runReplications(healthy, { ...cfg, replications: 8, baseSeed: 5 })).toEqual(summary)
  })

  it('skips figures that do not exist in a run instead of failing', () => {
    expect(rangeOf([NaN, 2, 4]).n).toBe(2)
    expect(rangeOf([NaN, NaN]).n).toBe(0)
    // Step b never has rework, so its rework wait exists in no run.
    expect(summary.steps.b.meanWaitRework.n).toBe(0)
    expect(summary.steps.a.meanWaitRework.n).toBe(8)
  })

  it('counts overloaded runs per step', () => {
    expect(summary.stepsOverloadedInAnyRun).toEqual([])
    expect(summary.steps.a.overload.runsOverloaded).toBe(0)
    expect(summary.steps.a.overload.firstDay.n).toBe(0)
    const bad = runReplications(overloaded, { duration: 30 * DAY, replications: 3 })
    expect(bad.stepsOverloadedInAnyRun).toEqual(['a'])
    expect(bad.steps.a.overload.shareOverloaded).toBe(1)
    expect(bad.steps.a.overload.firstDay.n).toBe(3)
  })

  it('rejects bad settings', () => {
    expect(() => runReplications(healthy, { ...cfg, replications: 0 })).toThrow(/replications/)
    expect(() => runReplications(healthy, { ...cfg, replications: 2.5 })).toThrow(/replications/)
    expect(() => runReplications(healthy, { ...cfg, baseSeed: 1.5 })).toThrow(/baseSeed/)
    expect(() => runReplications(healthy, { ...cfg, overloadMultiple: -1 })).toThrow(/multiple/)
  })
})

describe('reference Auto PD (synthetic): overload rule', () => {
  const short = (handlers: number): NetworkModel => {
    const m = referenceAutoPd()
    return { ...m, steps: m.steps.map((s) => (s.id === 'handling' ? { ...s, servers: handlers } : s)) }
  }

  it('50 handlers (about 43 needed) are not overloaded over 60 days', () => {
    const s = runReplications(short(50), { duration: 60 * DAY, replications: 5 })
    expect(s.stepsOverloadedInAnyRun).toEqual([])
    expect(s.steps.handling.overload.peakRatio.p90).toBeLessThan(DEFAULT_OVERLOAD_MULTIPLE)
  })

  it('30 handlers overload handling within about 5 weeks, and only handling', () => {
    const s = runReplications(short(30), { duration: 60 * DAY, replications: 5 })
    expect(s.stepsOverloadedInAnyRun).toEqual(['handling'])
    expect(s.steps.handling.overload.shareOverloaded).toBe(1)
    // About 208 a day arrive and 30 handlers clear about 144: backlog grows about 64 a day.
    expect(s.steps.handling.overload.firstDay.p50).toBeGreaterThan(25)
    expect(s.steps.handling.overload.firstDay.p50).toBeLessThan(40)
  })
})
