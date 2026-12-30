/**
 * SIM-17: invariants with every building block switched on at once.
 *
 * Each building block has its own tests, and each checks conservation on its own.
 * Nothing checked them together, where the bugs hide (the integration preview found
 * two). This file runs the reference Auto PD scenario with all of them on:
 * arrival pattern, shift rosters with the shift-end cut-off, default shrinkage, NIGO
 * chase loop, exposures (spawn and join), diary revisits, starting inventory (queued
 * and in an external wait) and failure demand. It checks the accounting identities
 * that must hold exactly in every run, over many seeds, stable and overloaded.
 *
 * No theory tolerances here: every check is an exact count or a sum that must agree.
 */
import { describe, it, expect } from 'vitest'
import { constant, triangular } from '../src/simulation/des/distributions'
import { MON_TO_FRI, type ShiftTemplate } from '../src/simulation/des/calendar'
import {
  runNetwork, validateNetwork, type NetworkModel, type NetworkResult, type NetworkRunConfig,
} from '../src/simulation/des/network'
import { DEFAULT_SHRINKAGE } from '../src/simulation/des/shrinkage'
import { AUTO_PD_ARRIVALS, DAY, FNOL_CHASE } from './fixtures/reference-auto-pd'
import { referenceAutoPdLifecycle } from './fixtures/reference-auto-pd-lifecycle'

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0)
const sumValues = (r: Record<string, number>): number => sum(Object.values(r))

const FNOL_SHIFTS: ShiftTemplate[] = [
  { name: 'Early', start: '07:00', end: '15:00', days: MON_TO_FRI, headcount: 15 },
  { name: 'Late', start: '14:00', end: '22:00', days: MON_TO_FRI, headcount: 13 },
  { name: 'Weekend', start: '09:00', end: '17:00', days: ['sat', 'sun'], headcount: 8 },
]
const TRIAGE_SHIFTS: ShiftTemplate[] = [
  { name: 'Day', start: '08:00', end: '18:00', days: MON_TO_FRI, headcount: 6 },
]

interface AllOnOptions {
  /** Adjusters at the handling step (24/7 headcount). 90 keeps up; 20 does not. */
  handlers?: number
  /** Shift-end cut-off at FNOL (minutes). Default: engine default (15). */
  fnolCutoff?: number
}

/** Reference Auto PD with every building block on. Synthetic data only. */
function allOn(opts: AllOnOptions = {}): NetworkModel {
  const m = referenceAutoPdLifecycle({
    handlers: opts.handlers ?? 90,
    meanVisits: 4,
    intervalDays: 5,
    exposures: true,
    nigoChase: true,
    failureDemandBy: 'handling',
    shrinkage: DEFAULT_SHRINKAGE,
    fnolQueueOrder: 'rework-first',
    startingInventory: [
      // Waiting in the adjusters' queue, up to a month old.
      { at: 'handling', count: 300, age: triangular(0, 7 * DAY, 30 * DAY) },
      // Waiting for customer documents; they come back to FNOL during the run.
      { at: 'fnol', count: 60, age: triangular(1 * DAY, 3 * DAY, 10 * DAY), waitRemaining: triangular(0, 3 * DAY, 10 * DAY) },
    ],
  })
  m.sources[0] = { id: 'channels', pattern: AUTO_PD_ARRIVALS, routes: m.sources[0].routes }
  const fnol = m.steps.find((s) => s.id === 'fnol')!
  delete fnol.servers
  fnol.shifts = FNOL_SHIFTS
  if (opts.fnolCutoff !== undefined) fnol.shiftEndCutoffMinutes = opts.fnolCutoff
  const triage = m.steps.find((s) => s.id === 'triage')!
  delete triage.servers
  triage.shifts = TRIAGE_SHIFTS
  return m
}

const PLACED = 300 + 60

/**
 * Every exact accounting identity the result must satisfy. Comments name the
 * building block each check guards.
 */
function expectInvariants(r: NetworkResult, cfg: NetworkRunConfig): void {
  const sp = r.spawn!
  const si = r.startingInventory!
  const fd = r.failureDemand
  const steps = Object.values(r.steps)

  // Network: arrived + placed + spawned = exited + children exited + open.
  expect(r.arrived + si.placed + sp.spawned).toBe(sumValues(r.exited) + sumValues(sp.childrenExited) + r.workInProgressAtEnd)
  expect(r.waitingExternallyAtEnd).toBeLessThanOrEqual(r.workInProgressAtEnd)

  // Steps: what came in (items, chase and status contacts) is done, waiting or in hand,
  // including items stopped at the shift-end cut-off.
  for (const s of steps) {
    expect(s.arrived + s.startingQueue).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd + (s.leftAfterWait ?? 0))
    expect(s.reworkArrived + s.chaseArrived + s.failureDemandArrived).toBeLessThanOrEqual(s.arrived)
    expect(s.chaseContacts).toBeLessThanOrEqual(s.chaseArrived)
    expect(s.failureDemandHandled).toBeLessThanOrEqual(s.failureDemandArrived)
  }

  // Starting inventory: every item placed has either left or is still open.
  expect(si.placed).toBe(PLACED)
  expect(si.exited + si.openAtEnd).toBe(si.placed)
  expect(r.steps.handling.startingQueue).toBe(300)

  // Spawn and join: open children are the ones not yet exited; joined parents had children.
  expect(sp.childrenOpenAtEnd).toBe(sp.spawned - sumValues(sp.childrenExited))
  expect(sp.parentsWaitingAtEnd).toBeLessThanOrEqual(r.workInProgressAtEnd)
  expect(sp.finishedAfterJoin).toBeLessThanOrEqual(sp.joined)

  // Failure demand: contacts are handled or still open, and the step totals agree.
  expect(fd.contacts).toBe(fd.handled + fd.openAtEnd)
  expect(fd.contacts).toBe(sum(steps.map((s) => s.failureDemandArrived)))
  expect(fd.handled).toBe(sum(steps.map((s) => s.failureDemandHandled)))
  expect(fd.minutes).toBeCloseTo(sum(steps.map((s) => s.failureDemandMinutes)), 6)
  expect(r.steps.handling.failureDemandArrived).toBe(fd.contacts)

  // Chase loop: an item ends a loop once; contacts at most attempts - 1 per loop.
  expect(r.chase.responded + r.chase.movedOnUnanswered).toBeLessThanOrEqual(r.chase.started)
  const chaseContacts = sum(steps.map((s) => s.chaseArrived))
  expect(chaseContacts).toBeLessThanOrEqual(r.chase.started * (FNOL_CHASE.attempts - 1))
  expect(r.steps[FNOL_CHASE.by].chaseArrived).toBe(chaseContacts)

  // Time accounting: shrinkage splits rostered time; busy time fits in what is available.
  for (const s of steps) {
    expect(s.availableMinutes).toBeLessThanOrEqual(s.rosteredMinutes + 1e-6)
    expect(s.absenceMinutes + s.offWorkMinutes).toBeCloseTo(s.rosteredMinutes - s.availableMinutes, 4)
    expect(s.utilisationOfRostered).toBeLessThanOrEqual(1 + 1e-9)
    expect(s.overrunMinutes).toBeGreaterThanOrEqual(0)
  }

  // Timeline: flows add up to the totals, and stocks move by exactly in minus out.
  const tl = r.timeline!
  const days = tl.periodEnd.length
  expect(days).toBe(Math.ceil(cfg.duration / DAY))
  expect(sum(tl.arrivedBySource.channels)).toBe(r.arrived)
  for (const [exit, n] of Object.entries(r.exited)) expect(sum(tl.exited[exit])).toBe(n)
  expect(sum(tl.children!.spawned)).toBe(sp.spawned)
  expect(sum(tl.children!.exited)).toBe(sumValues(sp.childrenExited))
  expect(tl.openAtEnd[days - 1]).toBe(r.workInProgressAtEnd)
  expect(tl.waitingExternallyAtEnd[days - 1]).toBe(r.waitingExternallyAtEnd)
  expect(tl.children!.waitingForChildrenAtEnd[days - 1]).toBe(sp.parentsWaitingAtEnd)
  let open = si.placed
  for (let d = 0; d < days; d++) {
    open += tl.arrivedBySource.channels[d] + tl.children!.spawned[d]
      - sum(Object.values(tl.exited).map((xs) => xs[d])) - tl.children!.exited[d]
    expect(tl.openAtEnd[d]).toBe(open)
  }
  for (const [id, s] of Object.entries(r.steps)) {
    const st = tl.steps[id]
    expect(sum(st.arrived)).toBe(s.arrived)
    expect(sum(st.completed)).toBe(s.completed)
    expect(st.waitingAtEnd[days - 1]).toBe(s.waitingAtEnd)
    expect(st.inServiceAtEnd[days - 1]).toBe(s.inServiceAtEnd)
    let inStep = s.startingQueue
    for (let d = 0; d < days; d++) {
      inStep += st.arrived[d] - st.completed[d] - (st.leftAfterWait?.[d] ?? 0)
      expect(st.waitingAtEnd[d] + st.inServiceAtEnd[d]).toBe(inStep)
      expect(st.availableMinutes[d]).toBeLessThanOrEqual(st.rosteredMinutes[d] + 1e-6)
    }
  }

  // Where the time went: touch time and waiting add up to the end-to-end time (REQ-042).
  expect(r.timeSplit.touch + sum(r.timeSplit.waits.map((w) => w.minutes)) - r.meanTimeInNetwork).toBeCloseTo(0, 5)
  expect(r.timeSplit.waits.every((w) => w.minutes > 0)).toBe(true)

  // Nothing negative, nothing NaN except the documented "no such items" means.
  expectSaneNumbers(r, 'result')
}

/** Means that are NaN by contract when there were no such items. */
const NAN_ALLOWED = new Set(['meanWaitRework', 'meanWaitFirstPass', 'meanHeldTime', 'meanWaitBeforeLeaving'])

function expectSaneNumbers(value: unknown, path: string): void {
  if (typeof value === 'number') {
    const key = path.split('.').pop()!
    if (Number.isNaN(value) && NAN_ALLOWED.has(key)) return
    expect(Number.isFinite(value), `${path} = ${value}`).toBe(true)
    expect(value, path).toBeGreaterThanOrEqual(0)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => expectSaneNumbers(v, `${path}[${i}]`))
    return
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) expectSaneNumbers(v, `${path}.${k}`)
  }
}

const cfg = (seed: number, weeks = 8): NetworkRunConfig => ({
  duration: weeks * 7 * DAY, warmup: 7 * DAY, seed, startDate: '2027-01-04', bucketMinutes: DAY,
})

describe('every building block on at once: exact invariants', () => {
  it('the combined model is valid', () => {
    expect(validateNetwork(allOn())).toEqual([])
    expect(validateNetwork(allOn({ handlers: 20, fnolCutoff: 0 }))).toEqual([])
  })

  it('every block is actually exercised (otherwise the invariants prove nothing)', () => {
    const r = runNetwork(allOn(), cfg(1))
    expect(r.arrived).toBeGreaterThan(5_000)
    // A claim past triage spawns its PD exposure, plus rental / AB / BI some of the time.
    expect(r.spawn!.joined).toBeGreaterThan(1_000)
    expect(r.spawn!.spawned).toBeGreaterThan(1.4 * r.spawn!.joined)
    expect(r.chase.started).toBeGreaterThan(100)
    expect(r.chase.movedOnUnanswered).toBeGreaterThan(0)
    expect(r.failureDemand.handled).toBeGreaterThan(100)
    expect(r.startingInventory!.exited).toBeGreaterThan(0)
    expect(r.steps.fnol.reworkArrived).toBeGreaterThan(0)
    expect(r.steps.fnol.cutOffs + r.steps.triage.cutOffs).toBeGreaterThan(0)
    expect(r.steps.fnol.overrunMinutes).toBeGreaterThan(0)
    expect(r.steps.handling.absenceMinutes).toBeGreaterThan(0)
    expect(r.steps.handling.offWorkMinutes).toBeGreaterThan(0)
    expect(r.waitingExternallyAtEnd).toBeGreaterThan(0)
  })

  it('stable shop: the invariants hold exactly over 12 seeds', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const c = cfg(seed)
      expectInvariants(runNetwork(allOn(), c), c)
    }
  })

  it('stable shop keeps up: intake and adjusters end with a modest queue', () => {
    const r = runNetwork(allOn(), cfg(1))
    expect(r.steps.fnol.waitingAtEnd).toBeLessThan(300)
    expect(r.steps.handling.waitingAtEnd).toBeLessThan(300)
  })

  it('overloaded shop with no shift-end grace: the invariants still hold', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const c = cfg(seed)
      const r = runNetwork(allOn({ handlers: 20, fnolCutoff: 0 }), c)
      expectInvariants(r, c)
      expect(r.steps.handling.waitingAtEnd).toBeGreaterThan(500) // the backlog really grows
      expect(r.steps.fnol.overrunMinutes).toBe(0) // cut-off 0: work stops at shift end
    }
  })

  it('steps that share a team: the invariants hold, also when the team is far too small', () => {
    // Intake and triage share the intake shifts; handling and payment share one team (SIM-53).
    const shared = (handlers: number): NetworkModel => {
      const m = allOn()
      m.teams = [{ id: 'front', shifts: FNOL_SHIFTS }, { id: 'back', servers: handlers }]
      for (const s of m.steps) {
        const team = { fnol: 'front', triage: 'front', handling: 'back', payment: 'back' }[s.id]
        if (team === undefined) continue
        delete s.servers
        delete s.shifts
        s.team = team
      }
      return m
    }
    for (const handlers of [100, 20]) {
      for (let seed = 1; seed <= 4; seed++) {
        const c = cfg(seed)
        const m = shared(handlers)
        const r = runNetwork(m, c)
        expectInvariants(r, c)
        for (const [id, t] of Object.entries(r.teams!)) {
          const own = m.steps.filter((s) => s.team === id).map((s) => r.steps[s.id])
          expect(sum(own.map((s) => s.utilisation))).toBeCloseTo(t.utilisation, 6)
          expect(sum(own.map((s) => s.inServiceAtEnd))).toBe(t.inServiceAtEnd)
        }
      }
    }
  })

  it('steps that send work away: the invariants hold, with own workers and with a shared team (SIM-65, SIM-137)', () => {
    for (const shared of [false, true]) {
      const m = allOn({ handlers: 20 })
      // Intake closes with its shifts and callers give up; adjusters' files go out after five days.
      const [fnol, handling] = ['fnol', 'handling'].map((id) => m.steps.find((s) => s.id === id)!)
      const outside = (id: string, to: string): void => { m.steps.push({ id, unlimited: true, service: triangular(5, 20, 60), routes: [{ to, share: 100 }] }) }
      outside('fnol-outside', 'triage')
      outside('handling-outside', 'payment')
      fnol.sendAway = { openHours: FNOL_SHIFTS, afterWait: triangular(0, 5, 30), costPerItem: 45, routes: [{ to: 'fnol-outside', share: 80 }, { to: 'fnol', share: 20, rework: true, wait: triangular(10, 60, 600) }] }
      handling.sendAway = { afterWait: constant(5 * DAY), routes: [{ to: 'handling-outside', share: 100 }] }
      if (shared) {
        m.teams = [{ id: 'front', shifts: FNOL_SHIFTS }]
        for (const s of m.steps) if (s.id === 'fnol' || s.id === 'triage') {
          delete s.shifts
          s.team = 'front'
        }
      }
      expect(validateNetwork(m)).toEqual([])
      for (let seed = 1; seed <= 4; seed++) {
        const c = cfg(seed)
        const r = runNetwork(m, c)
        expectInvariants(r, c)
        expect(r.steps.fnol.sentWhenClosed).toBeGreaterThan(100)
        expect(r.steps.fnol.leftAfterWait).toBeGreaterThan(10)
        expect(r.steps.handling.leftAfterWait).toBeGreaterThan(100)
      }
    }
  })

  it('a run that ends mid-week and mid-day keeps the books straight', () => {
    const c = { ...cfg(3), duration: 40 * DAY + 13 * 60 + 17 }
    expectInvariants(runNetwork(allOn(), c), c)
  })

  it('same seed, same answer; another seed, another answer', () => {
    const a = runNetwork(allOn(), cfg(7, 4))
    expect(runNetwork(allOn(), cfg(7, 4))).toEqual(a)
    expect(runNetwork(allOn(), cfg(8, 4)).arrived).not.toBe(a.arrived)
  })

  it('asking for a timeline does not change the run', () => {
    const { bucketMinutes: _drop, ...noBuckets } = cfg(5, 4)
    const withTl = runNetwork(allOn(), cfg(5, 4))
    const { timeline: _tl, ...rest } = withTl
    expect(runNetwork(allOn(), noBuckets)).toEqual(rest)
  })

  it('a contact is not a work item: switching failure demand off changes no item counts at intake', () => {
    // Same seed with and without contacts: arrivals come from their own random stream,
    // so the claims created must be identical; only the work at the handling step differs.
    const on = runNetwork(allOn(), cfg(9, 4))
    const offModel = allOn()
    delete offModel.failureDemand
    const off = runNetwork(offModel, cfg(9, 4))
    expect(off.failureDemand.contacts).toBe(0)
    expect(on.arrived).toBe(off.arrived)
    expect(on.steps.handling.arrived - on.steps.handling.failureDemandArrived).toBeGreaterThan(0)
  })
})

describe('combined model: rosters follow the calendar', () => {
  it('FNOL rostered minutes per day match the shifts (Mon 2027-01-04 start)', () => {
    const r = runNetwork(allOn(), cfg(2, 2))
    const weekday = (15 * 8 + 13 * 8) * 60
    const weekend = 8 * 8 * 60
    r.timeline!.steps.fnol.rosteredMinutes.forEach((m, d) => {
      expect(m).toBeCloseTo(d % 7 < 5 ? weekday : weekend, 6)
    })
    r.timeline!.steps.triage.rosteredMinutes.forEach((m, d) => {
      expect(m).toBeCloseTo(d % 7 < 5 ? 6 * 10 * 60 : 0, 6)
    })
  })

  it('constant service at a 24/7 step: busy minutes equal completed touches', () => {
    // Guards the time bookkeeping under shrinkage: one-minute touches with plenty of
    // capacity, so busy time after warm-up is the number of touches started after it.
    const m = allOn()
    const pay = m.steps.find((s) => s.id === 'payment')!
    pay.service = constant(1)
    const c = cfg(4, 4)
    const r = runNetwork(m, c)
    const tl = r.timeline!.steps.payment
    expect(sum(tl.busyMinutes)).toBeCloseTo(r.steps.payment.completed + r.steps.payment.inServiceAtEnd, -1)
    expectInvariants(r, c)
  })
})
