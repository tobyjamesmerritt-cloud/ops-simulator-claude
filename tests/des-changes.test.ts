/** Changes partway through a run (SIM-146): new staffing, handle times, arrivals and limits from a given minute. */
import { describe, expect, it } from 'vitest'
import { MON_TO_FRI, WEEKDAYS } from '../src/simulation/des/calendar'
import { constant, exponential } from '../src/simulation/des/distributions'
import { runNetwork, validateNetwork, type ModelChange, type NetworkModel, type NetworkResult } from '../src/simulation/des/network'
import { mmc } from '../src/simulation/des/queueing-theory'
import { replicate } from '../src/simulation/des/replications'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const DAY = 1440
const office = (headcount: number) => [{ name: 'Day', days: [...WEEKDAYS], start: '08:00', end: '16:00', headcount }]

/** One step, with work every `gap` minutes on average. */
function single(step: Partial<NetworkModel['steps'][number]>, gap: number, changes?: ModelChange[], random = true): NetworkModel {
  return {
    sources: [{ id: 'in', interarrival: random ? exponential(gap) : constant(gap), routes: [{ to: 'work', share: 100 }] }],
    steps: [{ id: 'work', service: exponential(1), routes: [{ to: 'out', share: 100 }], ...step }],
    exits: ['out'],
    defaultShrinkage: NO_SHRINKAGE,
    changes,
  }
}
const run = (model: NetworkModel, days: number, seed = 1): NetworkResult => runNetwork(model, { duration: days * DAY, seed, bucketMinutes: DAY })
const balance = (r: NetworkResult): number => r.arrived - r.exited.out - r.workInProgressAtEnd

describe('changes partway through a run', () => {
  const everything: ModelChange = {
    at: 5 * DAY,
    sources: { in: { interarrival: exponential(6) } },
    steps: { work: { shifts: office(5), service: exponential(20), intakeCount: 90 } },
  }
  const base = single({ shifts: office(2), service: exponential(30), intakeLimit: { count: 30, per: 'day', whenFull: 'hold' } }, 10)

  it.each([['without', NO_SHRINKAGE], ['with', undefined]])('leaves every day before the change as it was, %s shrinkage', (_, defaultShrinkage) => {
    const before = run({ ...base, defaultShrinkage }, 10).timeline!
    const after = run({ ...base, defaultShrinkage, changes: [everything] }, 10).timeline!
    const first = (xs: number[]): number[] => xs.slice(0, 5)
    for (const key of ['arrived', 'completed', 'waitingAtEnd', 'busyMinutes', 'availableMinutes', 'heldAtEnd'] as const) {
      expect(first(after.steps.work[key]!)).toEqual(first(before.steps.work[key]!))
      expect(after.steps.work[key]).not.toEqual(before.steps.work[key])
    }
    expect(first(after.openAtEnd)).toEqual(first(before.openAtEnd))
  })

  it('gives the same result for the same seed, and loses no work', () => {
    const model = { ...base, defaultShrinkage: undefined, changes: [everything, { at: 7.5 * DAY, steps: { work: { shifts: office(1) } } }] }
    expect(run(model, 12, 4)).toEqual(run(model, 12, 4))
    expect(balance(run(model, 12, 4))).toBe(0)
  })

  it('changes nothing when the new values are the old ones', () => {
    const same: ModelChange = { at: 3 * DAY, steps: { work: { shifts: office(2), service: base.steps[0].service, intakeCount: 30 } } }
    expect(run({ ...base, changes: [same] }, 10)).toEqual(run(base, 10))
  })

  it('works the new number of people from that day', () => {
    const changed = run(single({ shifts: office(1), service: constant(60) }, 30, [{ at: 2 * DAY, steps: { work: { shifts: office(3) } } }]), 4)
    expect(changed.timeline!.steps.work.rosteredMinutes).toEqual([480, 480, 1440, 1440])
  })

  it('stops work that the people who leave had in hand, as at the end of a shift', () => {
    const long = single({ servers: 2, service: constant(1000) }, 10, [{ at: 100, steps: { work: { servers: 1 } } }], false)
    const r = runNetwork(long, { duration: 200, seed: 1 })
    expect(r.steps.work.cutOffs).toBe(1)
    expect(r.steps.work.inServiceAtEnd).toBe(1)
    expect(balance(r)).toBe(0)
  })

  it('stops nobody when people are added, also when the new draw puts more of them on a break', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const model = { ...single({ servers: 20, service: constant(120) }, 7, [{ at: 730, steps: { work: { servers: 21 } } }]), defaultShrinkage: undefined }
      expect(runNetwork(model, { duration: DAY, seed }).steps.work.cutOffs).toBe(0)
    }
  })

  it('matches queueing theory after people, handle time and volume change', () => {
    const theory = mmc(3, 2, 0.8)
    const model = single({ servers: 1, service: exponential(1) }, 2, [
      { at: 1000, sources: { in: { interarrival: exponential(0.5) } }, steps: { work: { servers: 3, service: exponential(1.25) } } },
    ])
    const { waits } = replicate((seed) => ({ waits: runNetwork(model, { duration: 30_000, warmup: 3000, seed }).steps.work.meanWait }), 20)
    expect(Math.abs(waits.mean - theory.meanWait)).toBeLessThan(Math.max(3 * waits.ci95, 0.05 * theory.meanWait))
  })

  it('changes a team, whatever step its people are on', () => {
    const model: NetworkModel = {
      ...single({ servers: undefined, team: 'crew', service: constant(1) }, 10),
      teams: [{ id: 'crew', servers: 1 }],
      changes: [{ at: DAY, teams: { crew: { servers: 4 } } }],
    }
    const r = run(model, 2)
    expect(r.timeline!.steps.work.rosteredMinutes).toEqual([DAY, 4 * DAY])
    expect(r.teams!.crew.rosteredMinutes).toBe(5 * DAY)
  })

  describe('of a limit that holds work', () => {
    const held = (change: ModelChange, shifts = office(50), days = 4): NetworkResult =>
      run(single({ shifts, service: constant(1), intakeLimit: { count: 10, per: 'day', whenFull: 'hold' } }, 14.5, [change], false), days)

    it('lets in the new number on the day of the change itself', () => {
      // 99 arrive a day.
      const arrived = held({ at: 2 * DAY, steps: { work: { intakeCount: 40 } } }).timeline!.steps.work.arrived
      expect(arrived.slice(0, 2)).toEqual([10, 10])
      expect(arrived[2]).toBe(40)
    })

    it('still opens that day when the people change too', () => {
      for (const at of [2 * DAY, 2 * DAY + 600]) {
        const arrived = held({ at, steps: { work: { shifts: office(60), intakeCount: 40 } } }).timeline!.steps.work.arrived
        expect(arrived.slice(0, 2)).toEqual([10, 10])
        expect(arrived[2]).toBe(40)
      }
    })

    it('takes its number on a day that only now is a working day', () => {
      const weekdays = office(50).map((x) => ({ ...x, days: [...MON_TO_FRI] }))
      // From Saturday on, everyone works every day.
      const arrived = held({ at: 5 * DAY, steps: { work: { shifts: office(50) } } }, weekdays, 9).timeline!.steps.work.arrived
      expect(arrived).toEqual(Array(9).fill(10))
      // Work after hours on Monday was counted toward Tuesday; longer hours that evening bring it back.
      const longer = office(50).map((x) => ({ ...x, end: '20:00' }))
      expect(held({ at: 17 * 60, steps: { work: { shifts: longer } } }).timeline!.steps.work.arrived).toEqual(Array(4).fill(10))
    })

    it('lets everything in when the limit is lifted', () => {
      const r = held({ at: 2 * DAY, steps: { work: { intakeCount: Infinity } } })
      expect(r.steps.work.heldAtEnd).toBe(0)
      expect(r.steps.work.newTaken).toBe(r.steps.work.newOffered)
      expect(r.workInProgressAtEnd).toBeLessThan(60)
    })
  })

  it('uses the new handle time of each work type, and keeps one that was not changed', () => {
    const model: NetworkModel = {
      ...single({ servers: 50, service: constant(10), byType: { b: { service: constant(20) } } }, 7, undefined, false),
      workTypes: ['a', 'b'],
    }
    model.sources[0].mix = [{ type: 'a', share: 50 }, { type: 'b', share: 50 }]
    const minutes = (change?: ModelChange['steps']) => {
      const r = run({ ...model, changes: change && [{ at: DAY, steps: change }] }, 2)
      return r.timeline!.steps.work.handleMinutes[1]
    }
    const count = (type: string): number => run(model, 2).workTypes![type].steps.work.started - run(model, 1).workTypes![type].steps.work.started
    const [a, b] = [count('a'), count('b')]
    expect(minutes()).toBe(a * 10 + b * 20)
    expect(minutes({ work: { service: constant(5) } })).toBe(a * 5 + b * 20)
    expect(minutes({ work: { service: constant(5), serviceByType: { b: constant(7) } } })).toBe(a * 5 + b * 7)
  })

  it('refuses a change that the model has no place for', () => {
    const wrong = (change: ModelChange): string[] => validateNetwork(single({ servers: 1 }, 2, [change])).map((i) => i.path)
    expect(validateNetwork(single({ servers: 1 }, 2, [{ at: 5 }, { at: 5 }])).map((i) => i.path)).toEqual(['changes[1].at'])
    expect(wrong({ at: 0 })).toEqual(['changes[0].at'])
    expect(wrong({ at: 5, steps: { nowhere: { servers: 2 } } })).toEqual(['changes[0].steps.nowhere'])
    expect(wrong({ at: 5, teams: { crew: { servers: 2 } } })).toEqual(['changes[0].teams.crew'])
    expect(wrong({ at: 5, sources: { in: {} } })).toEqual(['changes[0].sources.in'])
    expect(wrong({ at: 5, steps: { work: { servers: 0 } } })).toEqual(['changes[0].steps.work.servers'])
    expect(wrong({ at: 5, steps: { work: { intakeCount: 5 } } })).toEqual(['changes[0].steps.work.intakeCount'])
    expect(wrong({ at: 5, steps: { work: { servers: 2 } } })).toEqual([])
  })
})
