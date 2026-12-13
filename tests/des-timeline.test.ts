import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import { MON_TO_FRI } from '../src/simulation/des/calendar'
import { nigoRoutes, runNetwork, type NetworkModel } from '../src/simulation/des/network'
import { calendarGroups, lastByGroup, sumByGroup } from '../src/simulation/des/timeline'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const DAY = 1440
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

// A generic two-step shop: step "a" works office hours, 20% of its work comes back
// after an external wait, and step "b" runs around the clock.
const model: NetworkModel = {
  sources: [{ id: 'in', interarrival: exponential(12), routes: [{ to: 'a', share: 100 }] }],
  steps: [
    { id: 'a', shifts: [{ name: 'Office', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 5 }], service: exponential(15),
      routes: [{ to: 'b', share: 80 }, ...nigoRoutes({ to: 'a', share: 20, wait: exponential(2 * DAY) })] },
    { id: 'b', servers: 2, service: exponential(10), routes: [{ to: 'done', share: 95 }, { to: 'referred', share: 5 }] },
  ],
  exits: ['done', 'referred'],
  defaultShrinkage: NO_SHRINKAGE,
}

describe('timeline: daily results', () => {
  const cfg = { duration: 28 * DAY, warmup: 7 * DAY, seed: 4 }
  const withTimeline = runNetwork(model, { ...cfg, bucketMinutes: DAY })
  const tl = withTimeline.timeline!

  it('is absent unless asked for, and asking for it does not change the run', () => {
    const plain = runNetwork(model, cfg)
    expect(plain.timeline).toBeUndefined()
    const { timeline: _t, ...summary } = withTimeline
    // Counts are identical; time-weighted figures may differ in the last decimal places
    // because periods split the same intervals into more pieces.
    expect(summary.arrived).toBe(plain.arrived)
    expect(summary.exited).toEqual(plain.exited)
    expect(summary.workInProgressAtEnd).toBe(plain.workInProgressAtEnd)
    for (const id of ['a', 'b']) {
      expect(summary.steps[id].completed).toBe(plain.steps[id].completed)
      expect(summary.steps[id].waitingAtEnd).toBe(plain.steps[id].waitingAtEnd)
      expect(summary.steps[id].meanWait).toBeCloseTo(plain.steps[id].meanWait, 9)
      expect(summary.steps[id].utilisation).toBeCloseTo(plain.steps[id].utilisation, 9)
    }
  })

  it('has one period per day, ending on the day boundary', () => {
    expect(tl.bucketMinutes).toBe(DAY)
    expect(tl.periodEnd).toEqual(Array.from({ length: 28 }, (_, i) => (i + 1) * DAY))
    for (const series of [tl.openAtEnd, tl.arrivedBySource.in, tl.exited.done, tl.steps.a.completed, tl.steps.b.busyMinutes]) {
      expect(series).toHaveLength(28)
    }
  })

  it('daily flows add up to the run totals', () => {
    expect(sum(tl.arrivedBySource.in)).toBe(withTimeline.arrived)
    expect(sum(tl.exited.done)).toBe(withTimeline.exited.done)
    expect(sum(tl.exited.referred)).toBe(withTimeline.exited.referred)
    for (const id of ['a', 'b']) {
      expect(sum(tl.steps[id].arrived)).toBe(withTimeline.steps[id].arrived)
      expect(sum(tl.steps[id].completed)).toBe(withTimeline.steps[id].completed)
    }
  })

  it('the last day matches the end-of-run stocks', () => {
    expect(tl.openAtEnd[27]).toBe(withTimeline.workInProgressAtEnd)
    expect(tl.waitingExternallyAtEnd[27]).toBe(withTimeline.waitingExternallyAtEnd)
    expect(tl.steps.a.waitingAtEnd[27]).toBe(withTimeline.steps.a.waitingAtEnd)
    expect(tl.steps.a.inServiceAtEnd[27]).toBe(withTimeline.steps.a.inServiceAtEnd)
  })

  it('conserves work every day: open today = open yesterday + arrived - exited', () => {
    let open = 0
    for (let d = 0; d < 28; d++) {
      open += tl.arrivedBySource.in[d] - tl.exited.done[d] - tl.exited.referred[d]
      expect(tl.openAtEnd[d]).toBe(open)
      for (const id of ['a', 'b']) {
        const s = tl.steps[id]
        const before = d === 0 ? 0 : s.waitingAtEnd[d - 1] + s.inServiceAtEnd[d - 1]
        expect(s.waitingAtEnd[d] + s.inServiceAtEnd[d]).toBe(before + s.arrived[d] - s.completed[d])
      }
    }
  })

  it('follows the roster: 40 rostered hours on weekdays, none at weekends', () => {
    // The run starts on a Monday, so days 5 and 6 of each week are the weekend.
    tl.steps.a.rosteredMinutes.forEach((m, d) => {
      expect(m).toBeCloseTo(d % 7 < 5 ? 5 * 8 * 60 : 0, 6)
    })
    tl.steps.b.rosteredMinutes.forEach((m) => expect(m).toBeCloseTo(2 * DAY, 6))
    // Nothing new starts at the weekend, so the queue at step "a" only grows.
    for (let week = 0; week < 4; week++) {
      const sat = week * 7 + 5
      expect(tl.steps.a.started[sat]).toBe(0)
      expect(tl.steps.a.started[sat + 1]).toBe(0)
      expect(tl.steps.a.waitingAtEnd[sat + 1]).toBeGreaterThan(tl.steps.a.waitingAtEnd[sat - 1])
    }
  })

  it('daily busy and wait minutes add up to the summary figures', () => {
    const afterWarmup = (xs: number[]): number => sum(xs.slice(7))
    const a = withTimeline.steps.a
    // Summary utilisation counts rostered work only; timeline busy minutes include overrun.
    expect(afterWarmup(tl.steps.a.busyMinutes)).toBeCloseTo(a.utilisation * a.rosteredMinutes + a.overrunMinutes, 4)
    expect(afterWarmup(tl.steps.a.rosteredMinutes)).toBeCloseTo(a.rosteredMinutes, 4)
    expect(afterWarmup(tl.steps.a.waitMinutes) / afterWarmup(tl.steps.a.started)).toBeCloseTo(a.meanWait, 6)
  })

  it('is deterministic for a given seed', () => {
    expect(runNetwork(model, { ...cfg, bucketMinutes: DAY })).toEqual(withTimeline)
  })
})

describe('timeline: period edge cases', () => {
  const simple: NetworkModel = {
    sources: [{ id: 'in', interarrival: constant(10), routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', servers: 1, service: constant(4), routes: [{ to: 'done', share: 100 }] }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  }

  it('gives exact counts for a fixed-time model, with a short last period', () => {
    // Arrivals at 10, 20, ..., 250; each takes 4 minutes. Hourly periods over 250 minutes.
    // An arrival exactly on a boundary (60, 120, ...) counts in the period that follows.
    const r = runNetwork(simple, { duration: 250, seed: 1, bucketMinutes: 60 })
    const tl = r.timeline!
    expect(tl.periodEnd).toEqual([60, 120, 180, 240, 250])
    expect(tl.arrivedBySource.in).toEqual([5, 6, 6, 6, 2])
    expect(tl.steps.s.completed).toEqual([5, 6, 6, 6, 1])
    expect(tl.steps.s.inServiceAtEnd).toEqual([0, 0, 0, 0, 1])
    expect(tl.steps.s.busyMinutes).toEqual([20, 24, 24, 24, 4])
    expect(tl.steps.s.rosteredMinutes).toEqual([60, 60, 60, 60, 10])
    expect(tl.steps.s.waitMinutes).toEqual([0, 0, 0, 0, 0])
  })

  it('the last period sees events exactly at the end, also when the run is a whole number of periods', () => {
    // Arrivals at 45, 90, ..., 540; the run ends at 540 (nine whole hours). The arrival at
    // 540 starts service at once. The last period must show the same end state as the
    // summary. It used to close before that arrival ran (the boundary event was queued
    // first), so the timeline lost one arrival and showed nobody in service.
    const r = runNetwork({ ...simple, sources: [{ id: 'in', interarrival: constant(45), routes: [{ to: 's', share: 100 }] }] },
      { duration: 540, seed: 1, bucketMinutes: 60 })
    const tl = r.timeline!
    expect(tl.periodEnd).toHaveLength(9)
    expect(r.arrived).toBe(12)
    expect(sum(tl.arrivedBySource.in)).toBe(12)
    expect(r.steps.s.inServiceAtEnd).toBe(1)
    expect(tl.steps.s.inServiceAtEnd[8]).toBe(1)
    expect(tl.openAtEnd[8]).toBe(r.workInProgressAtEnd)
  })

  it('rejects a period length that is not positive', () => {
    expect(() => runNetwork(simple, { duration: 100, seed: 1, bucketMinutes: 0 })).toThrow(/bucketMinutes must be > 0/)
    expect(() => runNetwork(simple, { duration: 100, seed: 1, bucketMinutes: -5 })).toThrow(/bucketMinutes must be > 0/)
  })
})

describe('timeline: weeks and months', () => {
  it('groups days into Monday-to-Sunday weeks, with part weeks at the ends', () => {
    // Wed 11 Nov 2026, 10 days: Wed-Sun (5), Mon-Fri (5).
    const g = calendarGroups('2026-11-11', 10, 'week')
    expect(g.starts).toEqual(['2026-11-11', '2026-11-16'])
    expect(g.days).toEqual([5, 5])
    expect(g.groupOfDay).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1])
  })

  it('groups days into calendar months, including a leap-year February', () => {
    const g = calendarGroups('2028-01-30', 33, 'month')
    expect(g.starts).toEqual(['2028-01-30', '2028-02-01', '2028-03-01'])
    expect(g.days).toEqual([2, 29, 2])
  })

  it('keeps one group per day when grouping by day', () => {
    const g = calendarGroups('2027-02-01', 3, 'day')
    expect(g.starts).toEqual(['2027-02-01', '2027-02-02', '2027-02-03'])
    expect(g.days).toEqual([1, 1, 1])
  })

  it('adds up flows and takes the last value of stocks', () => {
    const g = calendarGroups('2026-11-11', 10, 'week')
    expect(sumByGroup([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], g)).toEqual([15, 40])
    expect(lastByGroup([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], g)).toEqual([5, 10])
    expect(() => sumByGroup([1, 2], g)).toThrow(/expected 10 daily values/)
  })

  it('rolls a simulated month up without losing anything', () => {
    const r = runNetwork(model, { duration: 59 * DAY, seed: 9, bucketMinutes: DAY, startDate: '2027-02-01' })
    const tl = r.timeline!
    const months = calendarGroups('2027-02-01', 59, 'month')
    expect(months.days).toEqual([28, 31])
    expect(sumByGroup(tl.arrivedBySource.in, months).reduce((a, b) => a + b, 0)).toBe(r.arrived)
    expect(lastByGroup(tl.openAtEnd, months)[1]).toBe(r.workInProgressAtEnd)
  })

  it('rejects bad dates', () => {
    expect(() => calendarGroups('2027-02-30', 5, 'week')).toThrow(/not a real date/)
    expect(() => calendarGroups('01/02/2027', 5, 'week')).toThrow(/YYYY-MM-DD/)
  })
})
