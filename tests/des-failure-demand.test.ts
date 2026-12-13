import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import {
  expectedContacts, runNetwork, validateNetwork, type FailureDemand, type NetworkModel, type StepConfig,
} from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { runReplications } from '../src/simulation/des/run-summary'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'
import {
  AUTO_CLAIMS_PER_MINUTE, CHASE_CONTACT_MEAN, DAY, STATUS_CONTACTS_PER_OPEN_CLAIM_PER_WEEK, referenceAutoPd,
} from './fixtures/reference-auto-pd'

// Theory checks: shrinkage is switched off on purpose, so capacity is exactly `servers`.

function expectClose(sim: { mean: number; ci95: number }, theory: number, rel = 0.05): void {
  const tolerance = Math.max(3 * sim.ci95, rel * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

/** A step with spare capacity and fixed 1-minute touches. */
const quick = (id: string, routes: StepConfig['routes']): StepConfig => ({ id, servers: 50, service: constant(1), routes })
/** The step that answers the contacts. */
const DESK = quick('desk', [{ to: 'done', share: 100 }])

/**
 * Work goes through quick steps, so its life is known exactly: a touch, then for each
 * wait: the wait and one more touch.
 */
function chain(waits: number[], fd: FailureDemand | undefined): NetworkModel {
  const ids = waits.map((_, i) => `s${i}`).concat(`s${waits.length}`)
  return {
    sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 's0', share: 100 }] }],
    steps: [
      ...ids.map((id, i) => quick(id, [i < waits.length ? { to: ids[i + 1], share: 100, wait: constant(waits[i]) } : { to: 'done', share: 100 }])),
      DESK,
    ],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
    ...(fd ? { failureDemand: fd } : {}),
  }
}

const desk = (f: Partial<FailureDemand>): FailureDemand => ({ perItemPerMinute: 0.001, handledBy: 'desk', contact: constant(2), ...f })
const longRun = (seed: number) => ({ duration: 300_000, warmup: 5_000, seed })

describe('failure demand: validation and helpers', () => {
  it('rejects an unknown step, bad rates and a missing contact time', () => {
    const m = chain([100], { perItemPerMinute: -1, escalateAfterMinutes: -5, escalationFactor: NaN, handledBy: 'nowhere', contact: 8 as never })
    const msgs = validateNetwork(m).map((i) => `${i.path}: ${i.message}`).join(' | ')
    expect(msgs).toMatch(/failureDemand.handledBy: contacts must be handled by a step/)
    expect(msgs).toMatch(/failureDemand.perItemPerMinute: must be a number >= 0/)
    expect(msgs).toMatch(/failureDemand.escalateAfterMinutes: must be 0 or more/)
    expect(msgs).toMatch(/failureDemand.escalationFactor: must be a number >= 0/)
    expect(msgs).toMatch(/failureDemand.contact: contact must be a sampler/)
    expect(validateNetwork(chain([100], desk({ escalateAfterMinutes: Infinity })))).toEqual([])
  })

  it('expectedContacts: flat rate, then the escalated rate after the threshold', () => {
    const fd = { perItemPerMinute: 0.01, escalateAfterMinutes: 100, escalationFactor: 2 }
    expect(expectedContacts(fd, 0)).toBe(0)
    expect(expectedContacts(fd, 50)).toBeCloseTo(0.5)
    expect(expectedContacts(fd, 100)).toBeCloseTo(1)
    expect(expectedContacts(fd, 150)).toBeCloseTo(2)
    expect(expectedContacts({ perItemPerMinute: 0.01 }, 150)).toBeCloseTo(1.5)
  })

  it('is off unless configured: rate 0 runs exactly like no failure demand', () => {
    const cfg = { duration: 20_000, seed: 3, bucketMinutes: 1440 }
    const off = runNetwork(chain([500], undefined), cfg)
    const zero = runNetwork(chain([500], desk({ perItemPerMinute: 0 })), cfg)
    expect(zero).toEqual(off)
    expect(off.failureDemand).toEqual({ contacts: 0, handled: 0, minutes: 0, openAtEnd: 0, meanContactsPerItem: 0 })
  })
})

describe('failure demand: contacts match the contact rate over each item\'s life', () => {
  it('flat rate: contacts per item = rate × time open', () => {
    // Life = 1 + 1000 + 1 minutes; 0.01 a minute gives 10.02 contacts per item.
    const sim = replicate((seed) => ({ perItem: runNetwork(chain([1000], desk({ perItemPerMinute: 0.01 })), longRun(seed)).failureDemand.meanContactsPerItem }), 5)
    expectClose(sim.perItem, 10.02, 0.02)
  })

  it('escalates after the threshold, and a finished touch restarts the clock', () => {
    // Two 1000-minute waits with a touch between them; escalate ×3 after 600 minutes.
    // Gaps without an update: 1 minute (first touch), then 1001 and 1001.
    const fd = desk({ perItemPerMinute: 0.001, escalateAfterMinutes: 600, escalationFactor: 3 })
    const withReset = expectedContacts(fd, 1) + 2 * expectedContacts(fd, 1001) // ≈ 3.607
    const withoutReset = expectedContacts(fd, 2003) // ≈ 4.809: what we'd get if touches didn't count
    const sim = replicate((seed) => ({ perItem: runNetwork(chain([1000, 1000], fd), longRun(seed)).failureDemand.meanContactsPerItem }), 5)
    expectClose(sim.perItem, withReset, 0.02)
    expect(Math.abs(sim.perItem.mean - withoutReset)).toBeGreaterThan(1)
  })

  it('an escalation factor below 1 lowers the rate after the threshold', () => {
    const fd = desk({ perItemPerMinute: 0.004, escalateAfterMinutes: 200, escalationFactor: 0.25 })
    const sim = replicate((seed) => ({ perItem: runNetwork(chain([1000], fd), longRun(seed)).failureDemand.meanContactsPerItem }), 5)
    expectClose(sim.perItem, expectedContacts(fd, 1) + expectedContacts(fd, 1001), 0.03) // 0.004 + 0.8 + 0.801
  })
})

describe('failure demand: contacts are real work at the handling step', () => {
  // Office: 2 workers, 5-minute touches. Work waits 2000 minutes outside, then closes.
  // Each open item calls about once per 2000 minutes; the office takes the calls.
  const model = (fd: boolean): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 'office', share: 100 }] }],
    steps: [
      { id: 'office', servers: 2, service: exponential(5), routes: [{ to: 'close', share: 100, wait: constant(2000) }] },
      { id: 'close', servers: 5, service: constant(1), routes: [{ to: 'done', share: 100 }] },
    ],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
    ...(fd ? { failureDemand: { perItemPerMinute: 0.0005, handledBy: 'office', contact: exponential(5) } } : {}),
  })
  const DURATION = 400_000
  const WARMUP = 10_000

  it('workload, utilisation and Little\'s Law agree', () => {
    const sim = replicate((seed) => {
      const r = runNetwork(model(true), { duration: DURATION, warmup: WARMUP, seed })
      const o = r.steps.office
      return {
        // Contacts per item = rate × time open (Little's Law per item).
        perItem: r.failureDemand.meanContactsPerItem / (0.0005 * r.meanTimeInNetwork),
        // Utilisation = (normal work + contacts) × 5 minutes / 2 workers.
        util: o.utilisation / ((o.throughput * 5) / 2),
        minutesPerContact: o.failureDemandMinutes / o.failureDemandHandled,
        contactShare: o.failureDemandArrived / o.arrived,
      }
    }, 10)
    expectClose(sim.perItem, 1, 0.03)
    expectClose(sim.util, 1, 0.03)
    expectClose(sim.minutesPerContact, 5, 0.03)
    // ≈ 1.0 contact per item (life ≈ 2006 minutes), so about half the office's visits are calls.
    expectClose(sim.contactShare, 0.5, 0.05)
  })

  it('takes capacity from normal work: office utilisation roughly doubles', () => {
    const sim = replicate((seed) => ({
      off: runNetwork(model(false), { duration: DURATION, warmup: WARMUP, seed }).steps.office.utilisation,
      on: runNetwork(model(true), { duration: DURATION, warmup: WARMUP, seed }).steps.office.utilisation,
    }), 5)
    expectClose(sim.off, 0.25, 0.05)
    expectClose(sim.on, 0.25 * (1 + 0.0005 * 2006), 0.05) // ≈ 0.50
  })

  it('conserves work and contacts; same seed gives identical results', () => {
    const r = runNetwork(model(true), { duration: 50_000, seed: 11, bucketMinutes: 1440 })
    const exited = Object.values(r.exited).reduce((a, b) => a + b, 0)
    expect(r.arrived).toBe(exited + r.workInProgressAtEnd) // contacts are not work items
    expect(r.failureDemand.contacts).toBe(r.failureDemand.handled + r.failureDemand.openAtEnd)
    expect(r.failureDemand.contacts).toBe(r.steps.office.failureDemandArrived)
    const open = r.timeline?.openAtEnd ?? []
    expect(open[open.length - 1]).toBe(r.workInProgressAtEnd)
    expect(runNetwork(model(true), { duration: 50_000, seed: 11, bucketMinutes: 1440 })).toEqual(r)
  })

  it('works with default shrinkage: contacts still add the same workload', () => {
    const shrunk = (fd: boolean): NetworkModel => {
      const { defaultShrinkage: _none, ...m } = model(fd)
      return m
    }
    const sim = replicate((seed) => ({
      ratio: runNetwork(shrunk(true), { duration: DURATION, warmup: WARMUP, seed }).steps.office.utilisation /
        runNetwork(shrunk(false), { duration: DURATION, warmup: WARMUP, seed }).steps.office.utilisation,
    }), 5)
    expectClose(sim.ratio, 1 + 0.0005 * 2006, 0.05)
  })
})

describe('failure demand with the other building blocks', () => {
  const fd = desk({ perItemPerMinute: 0.001, escalateAfterMinutes: 600, escalationFactor: 3 })

  it('starting inventory makes contacts from time 0 (its last update)', () => {
    // No new work in the run: 2000 items open at time 0, each 1000 minutes from its touch.
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: constant(1e9), routes: [{ to: 's', share: 100 }] }],
      steps: [quick('s', [{ to: 'done', share: 100 }]), DESK],
      exits: ['done'],
      defaultShrinkage: NO_SHRINKAGE,
      startingInventory: [{ at: 's', count: 2000, age: constant(30 * DAY), waitRemaining: constant(1000) }],
      failureDemand: fd,
    }
    const sim = replicate((seed) => {
      const r = runNetwork(m, { duration: 5_000, seed })
      return { contacts: r.failureDemand.contacts, exited: r.startingInventory?.exited ?? 0 }
    }, 5)
    expect(sim.exited.mean).toBe(2000)
    // The age does not count: the clock starts at time 0. Open 1001 minutes each.
    expectClose(sim.contacts, 2000 * expectedContacts(fd, 1001), 0.03) // ≈ 3606
  })

  it('a chase loop keeps the item open, and each chase contact is an update', () => {
    // Touch at a (1 min), then 2 chase rounds of 1000 minutes with no response; the
    // chase contact between them is made at a. Then the item gives up and exits.
    // Gaps without an update: 1, 1001, 1000.
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 'a', share: 100 }] }],
      steps: [
        quick('a', [{
          to: 'b', share: 100, wait: constant(1000),
          chase: { by: 'a', contact: constant(1), responsePercent: 0, attempts: 2, giveUpTo: 'done' },
        }]),
        quick('b', [{ to: 'done', share: 100 }]),
        DESK,
      ],
      exits: ['done'],
      defaultShrinkage: NO_SHRINKAGE,
      failureDemand: fd,
    }
    const theory = expectedContacts(fd, 1) + expectedContacts(fd, 1001) + expectedContacts(fd, 1000) // ≈ 3.604
    const ifChaseNotAnUpdate = expectedContacts(fd, 1) + expectedContacts(fd, 2001) // ≈ 4.804
    const sim = replicate((seed) => ({ perItem: runNetwork(m, longRun(seed)).failureDemand.meanContactsPerItem }), 5)
    expectClose(sim.perItem, theory, 0.02)
    expect(Math.abs(sim.perItem.mean - ifChaseNotAnUpdate)).toBeGreaterThan(1)
  })

  it('spawn and join: children make no contacts, but work on them updates the parent', () => {
    // Parent touch (1 min), then one child: k1 touch, wait 1000, k2 touch, wait 1000,
    // k3 touch, exit. The parent then exits. Parent gaps: 1, 1, 1001, 1001.
    const m: NetworkModel = {
      sources: [{ id: 'in', interarrival: exponential(10), routes: [{ to: 'p', share: 100 }] }],
      steps: [
        quick('p', [{ to: 'done', share: 100, spawn: { children: [{ to: 'k1' }] } }]),
        quick('k1', [{ to: 'k2', share: 100, wait: constant(1000) }]),
        quick('k2', [{ to: 'k3', share: 100, wait: constant(1000) }]),
        quick('k3', [{ to: 'child-done', share: 100 }]),
        DESK,
      ],
      exits: ['done', 'child-done'],
      defaultShrinkage: NO_SHRINKAGE,
      failureDemand: fd,
    }
    const theory = 2 * expectedContacts(fd, 1) + 2 * expectedContacts(fd, 1001) // ≈ 3.608
    const ifChildWorkIgnored = expectedContacts(fd, 1) + expectedContacts(fd, 2003) // ≈ 4.810
    const sim = replicate((seed) => {
      const r = runNetwork(m, longRun(seed))
      // Every contact is the parent's: total contacts ≈ parents' contacts.
      return { perItem: r.failureDemand.meanContactsPerItem, perArrival: r.failureDemand.contacts / r.arrived }
    }, 5)
    expectClose(sim.perItem, theory, 0.02)
    expectClose(sim.perArrival, theory, 0.03)
    expect(Math.abs(sim.perItem.mean - ifChildWorkIgnored)).toBeGreaterThan(1)
  })

  it('runReplications reports contacts as ranges', () => {
    const on = runReplications(chain([1000], desk({ perItemPerMinute: 0.01 })), { duration: 20_000, replications: 5 })
    expect(on.failureDemand.contacts.n).toBe(5)
    expect(on.failureDemand.contacts.p10).toBeGreaterThan(0)
    expect(on.failureDemand.contacts.p10).toBeLessThanOrEqual(on.failureDemand.contacts.p90)
    expect(on.steps.desk.failureDemandHandled.p50).toBeGreaterThan(0)
    const off = runReplications(chain([1000], undefined), { duration: 20_000, replications: 5 })
    expect(off.failureDemand.contacts.p90).toBe(0)
  })
})

describe('reference Auto PD v0.2 with status contacts (synthetic)', () => {
  const run = (seed: number, by?: 'fnol' | 'handling') =>
    runNetwork(referenceAutoPd({ failureDemandBy: by }), { duration: 365 * DAY, warmup: 30 * DAY, seed })

  it('claims open about 2 days make few contacts; intake absorbs them', () => {
    const weeklyRate = STATUS_CONTACTS_PER_OPEN_CLAIM_PER_WEEK / (7 * DAY)
    const sim = replicate((seed) => {
      const r = run(seed, 'fnol')
      return {
        // No claim here goes 14 days without an update except a few NIGO waits, so
        // contacts per claim stay close to the flat rate × time open.
        ratio: r.failureDemand.meanContactsPerItem / (weeklyRate * r.meanTimeInNetwork),
        minutesPerContact: r.failureDemand.minutes / r.failureDemand.handled,
        contactsPerDay: r.failureDemand.contacts / 365,
      }
    }, 5)
    expect(sim.ratio.mean).toBeGreaterThanOrEqual(0.97)
    expect(sim.ratio.mean).toBeLessThan(1.1)
    expectClose(sim.minutesPerContact, CHASE_CONTACT_MEAN, 0.03)
    // Little: ≈ 219 claims a day × 1.85 days open × 0.15 / 7 ≈ 8.7 contacts a day.
    expectClose(sim.contactsPerDay, AUTO_CLAIMS_PER_MINUTE * DAY * 1.85 * (0.15 / 7), 0.1)
  })
})
