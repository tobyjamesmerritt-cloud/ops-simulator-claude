import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import { MINUTES_PER_DAY as DAY, MINUTES_PER_WEEK as WEEK, MON_TO_FRI, type ShiftTemplate } from '../src/simulation/des/calendar'
import {
  DEFAULT_SHIFT_END_CUTOFF_MINUTES, runNetwork, validateNetwork, type NetworkModel, type StepConfig,
} from '../src/simulation/des/network'
import type { Sampler } from '../src/simulation/des/distributions'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

// Generic one-step shop. Work arrives every 10 minutes so a queue is always waiting,
// and each item takes 50 minutes. One worker, 09:00-17:00 Monday to Friday.
const DAY_SHIFT: ShiftTemplate[] = [{ name: 'Day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 1 }]

function shop(step: Partial<StepConfig>, service: Sampler = constant(50), interarrival: Sampler = constant(10)): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival, routes: [{ to: 's', share: 100 }] }],
    steps: [{ id: 's', shifts: DAY_SHIFT, service, routes: [{ to: 'done', share: 100 }], ...step }],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  }
}

describe('shift-end cut-off', () => {
  it('defaults to 15 minutes', () => {
    expect(DEFAULT_SHIFT_END_CUTOFF_MINUTES).toBe(15)
  })

  it('lets an item run on if it finishes within the cut-off (boundary is allowed)', () => {
    // 45-minute items start 09:00, 09:45 ... 16:30; the last ends 17:15, exactly 15 past.
    const r = runNetwork(shop({}, constant(45)), { duration: WEEK, seed: 1 })
    expect(r.steps.s.cutOffs).toBe(0)
    expect(r.steps.s.overrunMinutes).toBe(5 * 15)
  })

  it('stops work at the cut-off when the item cannot finish in time', () => {
    // 50-minute items: the last of each day starts 16:30, would end 17:20 (20 past), so it
    // is stopped at 17:15 with 5 minutes left. That happens every working day.
    const r = runNetwork(shop({}), { duration: WEEK, seed: 1 })
    expect(r.steps.s.cutOffs).toBe(5)
    expect(r.steps.s.overrunMinutes).toBe(5 * 15)
  })

  it('hands the stopped item to the first free worker, ahead of the queue, with its remaining time', () => {
    // Monday: 9 items finish. Tuesday 09:00 the stopped item resumes first and needs only
    // the 5 minutes left, so it is done by 09:05 (not 09:50), then a new item starts.
    const justAfter = runNetwork(shop({}), { duration: DAY + 9 * 60 + 6, seed: 1 })
    expect(justAfter.steps.s.completed).toBe(10)
    expect(justAfter.steps.s.inServiceAtEnd).toBe(1)
    // Just before it finishes, still nine.
    const justBefore = runNetwork(shop({}), { duration: DAY + 9 * 60 + 4, seed: 1 })
    expect(justBefore.steps.s.completed).toBe(9)
  })

  it('a cut-off of 0 stops work exactly at shift end', () => {
    // Resumed work shifts each day's start times (09:20, 09:40, 09:10 ...), so on Friday an
    // item ends exactly at 17:00 and nothing needs stopping: 4 stops, not 5.
    const r = runNetwork(shop({ shiftEndCutoffMinutes: 0 }), { duration: WEEK, seed: 1 })
    expect(r.steps.s.cutOffs).toBe(4)
    expect(r.steps.s.overrunMinutes).toBe(0)
  })

  it('Infinity restores finish-the-item-in-hand', () => {
    const r = runNetwork(shop({ shiftEndCutoffMinutes: Infinity }), { duration: WEEK, seed: 1 })
    expect(r.steps.s.cutOffs).toBe(0)
    expect(r.steps.s.overrunMinutes).toBe(5 * 20)
  })

  it('does not stop work when another shift covers the item before the cut-off', () => {
    // Evening shift starts 17:05, so by 17:15 nobody is over the roster.
    const evening: ShiftTemplate = { name: 'Eve', start: '17:05', end: '23:00', days: ['mon'], headcount: 1 }
    const r = runNetwork(shop({ shifts: [...DAY_SHIFT, evening] }), { duration: DAY, seed: 1 })
    expect(r.steps.s.cutOffs).toBe(0)
  })

  it('loses and duplicates no work (random handle times, several seeds)', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const r = runNetwork(shop({}, exponential(40), exponential(12)), { duration: 4 * WEEK, seed })
      expect(r.arrived).toBe(r.exited.done + r.workInProgressAtEnd)
      expect(r.steps.s.arrived).toBe(r.steps.s.completed + r.steps.s.waitingAtEnd + r.steps.s.inServiceAtEnd)
      expect(r.steps.s.cutOffs).toBeGreaterThan(0)
    }
  })

  it('is deterministic for a given seed, and a timeline does not change the run', () => {
    const cfg = { duration: 2 * WEEK, seed: 7 }
    const model = shop({}, exponential(40), exponential(12))
    const a = runNetwork(model, cfg)
    expect(runNetwork(model, cfg)).toEqual(a)
    const { timeline, ...withTl } = runNetwork(model, { ...cfg, bucketMinutes: DAY })
    expect(timeline).toBeDefined()
    expect(withTl).toEqual(a)
  })

  it('validates the setting', () => {
    const bad = validateNetwork(shop({ shiftEndCutoffMinutes: -1 })).map((i) => i.message).join()
    expect(bad).toMatch(/0 or more/)
    const noShifts = validateNetwork(shop({ shifts: undefined, servers: 1, shiftEndCutoffMinutes: 5 })).map((i) => i.message).join()
    expect(noShifts).toMatch(/only applies to steps with shifts/)
    expect(validateNetwork(shop({ shiftEndCutoffMinutes: Infinity }))).toEqual([])
  })
})
