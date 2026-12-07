import { describe, it, expect } from 'vitest'
import { constant, exponential } from '../src/simulation/des/distributions'
import {
  chaseLoopOdds, nigoRoutes, runNetwork, trafficRates, validateNetwork,
  type ChaseLoop, type NetworkModel, type NetworkResult,
} from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { MON_TO_FRI } from '../src/simulation/des/calendar'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'
import {
  AUTO_CLAIMS_PER_MINUTE, CHASE_CONTACT_MEAN, DAY, FNOL_CHASE, MEAN_TOUCH, referenceAutoPd,
} from './fixtures/reference-auto-pd'

function expectClose(sim: { mean: number; ci95: number }, theory: number, rel = 0.05): void {
  const tolerance = Math.max(3 * sim.ci95, rel * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

function totalExited(r: NetworkResult): number {
  return Object.values(r.exited).reduce((a, b) => a + b, 0)
}

/**
 * in -> intake. 40% need something from outside: wait (chase loop), then on response
 * go to "review"; unanswered go to "manual". Nothing loops back, so every loop is
 * counted once and the loop outcomes can be checked against the formulas directly.
 */
const LAMBDA = 0.5
const NIGO = 40
const INTAKE_MEAN = 1
const CONTACT_MEAN = 3
function model(chase: Partial<ChaseLoop> = {}, intakeServers = 4): NetworkModel {
  const loop: ChaseLoop = {
    by: 'intake', contact: exponential(CONTACT_MEAN), responsePercent: 70, attempts: 3, giveUpTo: 'manual', ...chase,
  }
  return {
    sources: [{ id: 'in', interarrival: exponential(1 / LAMBDA), routes: [{ to: 'intake', share: 100 }] }],
    steps: [
      {
        id: 'intake', servers: intakeServers, service: exponential(INTAKE_MEAN),
        routes: [{ to: 'done', share: 100 - NIGO }, { to: 'review', share: NIGO, rework: true, wait: exponential(200), chase: loop }],
      },
      { id: 'review', servers: 4, service: exponential(1), routes: [{ to: 'done', share: 100 }] },
      { id: 'manual', servers: 4, service: exponential(1), routes: [{ to: 'done', share: 100 }] },
    ],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  }
}

describe('chase loop: expected outcomes (formulas)', () => {
  it('70% response, 3 rounds: 2.7% move on unanswered, 0.39 chase contacts per loop', () => {
    const odds = chaseLoopOdds({ responsePercent: 70, attempts: 3 })
    expect(odds.unanswered).toBeCloseTo(0.027, 12)
    expect(odds.contacts).toBeCloseTo(0.3 + 0.09, 12)
  })

  it('one round means no chase contacts', () => {
    expect(chaseLoopOdds({ responsePercent: 70, attempts: 1 })).toEqual({ unanswered: 0.30000000000000004, contacts: 0 })
  })
})

describe('chase loop: validation', () => {
  it('accepts a well-formed loop', () => {
    expect(validateNetwork(model())).toEqual([])
  })

  it('rejects bad settings with a clear message', () => {
    const m = model({ by: 'nowhere', giveUpTo: 'nowhere-else', responsePercent: 120, attempts: 2.5 })
    const msgs = validateNetwork(m).map((i) => `${i.path}: ${i.message}`).join(' | ')
    expect(msgs).toMatch(/chase.by: chase contacts must be made by a step/)
    expect(msgs).toMatch(/chase.giveUpTo: unknown target "nowhere-else"/)
    expect(msgs).toMatch(/chase.responsePercent: must be in \[0, 100\]/)
    expect(msgs).toMatch(/chase.attempts: must be a whole number/)
  })

  it('needs the route wait, and is not allowed on a source route', () => {
    const m = model()
    delete m.steps[0].routes[1].wait
    m.sources[0].routes[0].chase = m.steps[0].routes[1].chase
    const msgs = validateNetwork(m).map((i) => i.message).join(' | ')
    expect(msgs).toMatch(/needs the route's wait/)
    expect(msgs).toMatch(/source route cannot have a chase loop/)
  })

  it('treats the give-up target as a way out (no trapped work)', () => {
    // review can never be reached when nobody responds, but manual can reach the exit.
    const m = model({ responsePercent: 0 })
    m.steps[1].routes = [{ to: 'review', share: 100 }]
    const msgs = validateNetwork(m).map((i) => i.message)
    expect(msgs).toEqual(['work at "review" can never reach an exit'])
    expect(validateNetwork(model({ responsePercent: 0 }))).toEqual([])
  })
})

describe('nigoRoutes with a chase loop', () => {
  it('puts the chase on the waiting share only', () => {
    const wait = constant(100)
    const chase: ChaseLoop = { by: 'fnol', contact: constant(8), responsePercent: 70, attempts: 3, giveUpTo: 'handling' }
    expect(nigoRoutes({ to: 'fnol', share: 15, waitShare: 70, wait, chase })).toEqual([
      { to: 'fnol', share: 10.5, rework: true, wait, chase },
      { to: 'fnol', share: 4.5, rework: true },
    ])
  })
})

describe('chase loop: simulation matches the formulas', () => {
  const DURATION = 200_000

  it('share moved on unanswered matches 0.3^attempts, for 1 to 5 attempts', () => {
    for (const attempts of [1, 2, 3, 4, 5]) {
      const r = runNetwork(model({ attempts }), { duration: DURATION, seed: 7 })
      const { unanswered } = chaseLoopOdds({ responsePercent: 70, attempts })
      const ended = r.chase.responded + r.chase.movedOnUnanswered
      const share = r.chase.movedOnUnanswered / ended
      const sd = Math.sqrt((unanswered * (1 - unanswered)) / ended)
      expect(Math.abs(share - unanswered)).toBeLessThanOrEqual(4 * sd)
      // Outcomes land where they should.
      expect(r.steps.manual.arrived).toBe(r.chase.movedOnUnanswered)
      expect(r.steps.review.arrived).toBe(r.chase.responded)
      expect(r.steps.review.reworkArrived).toBe(r.chase.responded)
      expect(r.steps.manual.reworkArrived).toBe(0)
    }
  })

  it('chase workload = loops x expected contacts x contact time (failure demand)', () => {
    const sims = replicate((seed) => {
      const r = runNetwork(model(), { duration: DURATION, seed })
      return {
        contactsPerLoop: r.steps.intake.chaseContacts / r.chase.started,
        minutesPerContact: r.steps.intake.chaseMinutes / r.steps.intake.chaseContacts,
      }
    }, 10)
    expectClose(sims.contactsPerLoop, 0.39, 0.02)
    expectClose(sims.minutesPerContact, CONTACT_MEAN, 0.02)
  })

  it('chase contacts share the owning step\'s workers: utilisation matches traffic theory', () => {
    const rates = trafficRates(model(), { in: 1 / LAMBDA })
    const loops = LAMBDA * (NIGO / 100)
    expect(rates.intake).toBeCloseTo(LAMBDA + loops * 0.39, 12)
    expect(rates.review).toBeCloseTo(loops * (1 - 0.027), 12)
    expect(rates.manual).toBeCloseTo(loops * 0.027, 12)
    const servers = 1
    const expectedUtilisation = (LAMBDA * INTAKE_MEAN + loops * 0.39 * CONTACT_MEAN) / servers
    const sims = replicate((seed) => {
      const r = runNetwork(model({}, servers), { duration: DURATION, warmup: 5_000, seed })
      return { utilisation: r.steps.intake.utilisation }
    }, 10)
    expectClose(sims.utilisation, expectedUtilisation, 0.02)
  })

  it('no response at all: every loop makes exactly attempts - 1 contacts and moves on', () => {
    const r = runNetwork(model({ responsePercent: 0, attempts: 4 }), { duration: 50_000, seed: 3 })
    expect(r.chase.responded).toBe(0)
    // Loops still running at the end have made fewer contacts; finished ones made 3 each.
    expect(r.steps.intake.chaseContacts).toBeGreaterThanOrEqual(3 * r.chase.movedOnUnanswered)
    expect(r.steps.intake.chaseContacts).toBeLessThanOrEqual(3 * r.chase.started)
  })

  it('always respond: nobody is chased', () => {
    const r = runNetwork(model({ responsePercent: 100 }), { duration: 50_000, seed: 3 })
    expect(r.steps.intake.chaseContacts).toBe(0)
    expect(r.chase.movedOnUnanswered).toBe(0)
  })
})

describe('chase loop: invariants', () => {
  it('conserves work: arrived = exited + open (including items mid-loop)', () => {
    for (const seed of [1, 2, 3]) {
      const r = runNetwork(model(), { duration: 20_000, seed })
      expect(r.arrived).toBe(totalExited(r) + r.workInProgressAtEnd)
      // Every loop has ended, or is waiting outside, or is a chase contact still at intake.
      const contactsOpen = r.steps.intake.chaseArrived - r.steps.intake.chaseContacts
      expect(r.chase.started).toBe(r.chase.responded + r.chase.movedOnUnanswered + r.waitingExternallyAtEnd + contactsOpen)
    }
  })

  it('same seed gives identical results', () => {
    const a = runNetwork(model(), { duration: 20_000, seed: 11, bucketMinutes: 1440 })
    const b = runNetwork(model(), { duration: 20_000, seed: 11, bucketMinutes: 1440 })
    expect(a).toEqual(b)
  })

  it('works with rostered chasers: contacts paused at shift end still count once, in full', () => {
    const m = model({ contact: constant(60) })
    m.steps[0].servers = undefined
    m.steps[0].shifts = [{ name: 'day', start: '09:00', end: '17:00', days: MON_TO_FRI, headcount: 12 }]
    const r = runNetwork(m, { duration: 8 * 7 * DAY, seed: 5 })
    expect(r.steps.intake.cutOffs).toBeGreaterThan(0)
    expect(r.steps.intake.chaseMinutes).toBe(60 * r.steps.intake.chaseContacts)
    expect(r.arrived).toBe(totalExited(r) + r.workInProgressAtEnd)
  })
})

describe('reference Auto PD v1 with the FNOL chase loop (synthetic)', () => {
  const DURATION = 365 * DAY
  const WARMUP = 30 * DAY

  it('matches the formulas and reports the failure demand at FNOL', () => {
    const sims = replicate((seed) => {
      const r = runNetwork(referenceAutoPd({ nigoChase: true }), { duration: DURATION, warmup: WARMUP, seed })
      const fnol = r.steps.fnol
      const ended = r.chase.responded + r.chase.movedOnUnanswered
      return {
        unansweredShare: r.chase.movedOnUnanswered / ended,
        contactsPerLoop: fnol.chaseContacts / r.chase.started,
        chaseHoursPerDay: fnol.chaseMinutes / 60 / (DURATION / DAY),
        fnolUtilisation: fnol.utilisation,
      }
    }, 10)
    expectClose(sims.unansweredShare, 0.027, 0.15)
    expectClose(sims.contactsPerLoop, 0.39, 0.05)

    // Traffic theory: NIGO loops per minute = FNOL visits x 15%; chase hours follow.
    const rates = trafficRates(referenceAutoPd({ nigoChase: true }), { channels: 1 / AUTO_CLAIMS_PER_MINUTE })
    const fnolNormalVisits = rates.fnol / (1 + 0.15 * 0.39)
    const chaseHoursPerDay = fnolNormalVisits * 0.15 * 0.39 * CHASE_CONTACT_MEAN * DAY / 60
    expectClose(sims.chaseHoursPerDay, chaseHoursPerDay, 0.05)
    const fnolBusy = (fnolNormalVisits * MEAN_TOUCH.fnol + fnolNormalVisits * 0.15 * 0.39 * CHASE_CONTACT_MEAN) / 6
    expectClose(sims.fnolUtilisation, fnolBusy, 0.03)
    expect(FNOL_CHASE.giveUpTo).toBe('handling')
  })
})
