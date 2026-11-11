import { describe, it, expect } from 'vitest'
import { exponential, triangular } from '../src/simulation/des/distributions'
import { runNetwork, trafficRates, validateNetwork, type NetworkModel } from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { mmc } from '../src/simulation/des/queueing-theory'

/** Simulated mean must be within 3 confidence half-widths, or 5% relative, of theory. */
function expectClose(sim: { mean: number; ci95: number }, theory: number): void {
  const tolerance = Math.max(3 * sim.ci95, 0.05 * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

const DURATION = 50_000
const WARMUP = 5_000
const REPS = 30

describe('network: validation', () => {
  const ok = (): NetworkModel => ({
    sources: [{ id: 'calls', interarrival: exponential(2), routes: [{ to: 'fnol', share: 100 }] }],
    steps: [
      { id: 'fnol', servers: 1, service: exponential(1), routes: [{ to: 'closed', share: 85 }, { to: 'fnol', share: 15, rework: true }] },
    ],
    exits: ['closed'],
  })

  it('accepts a valid model', () => {
    expect(validateNetwork(ok())).toEqual([])
  })

  it('rejects routing that does not total 100%', () => {
    const m = ok()
    m.steps[0].routes[0].share = 80
    expect(validateNetwork(m).map((i) => i.message).join()).toMatch(/total 100% \(got 95%\)/)
    expect(() => runNetwork(m, { duration: 10, seed: 1 })).toThrow(/total 100%/)
  })

  it('rejects unknown targets, duplicate ids, bad servers and sources routed to exits', () => {
    const m = ok()
    m.steps.push({ id: 'fnol', servers: 0, service: exponential(1), routes: [{ to: 'nowhere', share: 100 }] })
    m.sources[0].routes = [{ to: 'closed', share: 100 }]
    const msgs = validateNetwork(m).map((i) => i.message).join(' | ')
    expect(msgs).toMatch(/duplicate id "fnol"/)
    expect(msgs).toMatch(/unknown target "nowhere"/)
    expect(msgs).toMatch(/servers must be a positive integer/)
    expect(msgs).toMatch(/a source must route to a step/)
  })

  it('rejects work that can never reach an exit', () => {
    const m = ok()
    m.steps = [
      { id: 'a', servers: 1, service: exponential(1), routes: [{ to: 'b', share: 100 }] },
      { id: 'b', servers: 1, service: exponential(1), routes: [{ to: 'a', share: 100, rework: true }] },
    ]
    m.sources[0].routes = [{ to: 'a', share: 100 }]
    expect(validateNetwork(m).map((i) => i.message).join()).toMatch(/can never reach an exit/)
  })

  it('rejects a rework route to an exit', () => {
    const m = ok()
    m.steps[0].routes[0].rework = true
    expect(validateNetwork(m).map((i) => i.message).join()).toMatch(/rework route must go to a step/)
  })
})

describe('network: queueing benchmarks (Jackson networks)', () => {
  it('tandem M/M/1 -> M/M/2 matches theory at each step and end to end', () => {
    const lambda = 0.5
    const model: NetworkModel = {
      sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 'a', share: 100 }] }],
      steps: [
        { id: 'a', servers: 1, service: exponential(1.6), routes: [{ to: 'b', share: 100 }] },
        { id: 'b', servers: 2, service: exponential(3), routes: [{ to: 'done', share: 100 }] },
      ],
      exits: ['done'],
    }
    const ta = mmc(1, lambda, 1 / 1.6)
    const tb = mmc(2, lambda, 1 / 3)
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: DURATION, warmup: WARMUP, seed })
      return {
        waitA: r.steps.a.meanWait, waitB: r.steps.b.meanWait,
        utilA: r.steps.a.utilisation, utilB: r.steps.b.utilisation,
        total: r.meanTimeInNetwork,
      }
    }, REPS)
    expectClose(sim.waitA, ta.meanWait)
    expectClose(sim.waitB, tb.meanWait)
    expectClose(sim.utilA, ta.utilisation)
    expectClose(sim.utilB, tb.utilisation)
    expectClose(sim.total, ta.meanTimeInSystem + tb.meanTimeInSystem)
  })

  it('a 70/30 percentage split gives two independent M/M/1 queues', () => {
    const lambda = 0.5
    const model: NetworkModel = {
      sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 'a', share: 70 }, { to: 'b', share: 30 }] }],
      steps: [
        { id: 'a', servers: 1, service: exponential(2), routes: [{ to: 'done', share: 100 }] },
        { id: 'b', servers: 1, service: exponential(4), routes: [{ to: 'done', share: 100 }] },
      ],
      exits: ['done'],
    }
    const ta = mmc(1, 0.35, 0.5) // rho 0.7
    const tb = mmc(1, 0.15, 0.25) // rho 0.6
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: DURATION, warmup: WARMUP, seed })
      return { waitA: r.steps.a.meanWait, waitB: r.steps.b.meanWait, shareA: r.steps.a.arrived / r.arrived }
    }, REPS)
    expectClose(sim.waitA, ta.meanWait)
    expectClose(sim.waitB, tb.meanWait)
    expectClose(sim.shareA, 0.7)
  })

  it('M/M/1 with 40% rework feedback matches Jackson theory and Little\'s Law', () => {
    // External rate 0.3, rework p = 0.4 => effective rate 0.5, rho 0.5.
    const lambda = 0.3, p = 0.4, mu = 1
    const model: NetworkModel = {
      sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 's', share: 100 }] }],
      steps: [
        { id: 's', servers: 1, service: exponential(1 / mu), routes: [{ to: 'done', share: 60 }, { to: 's', share: 40, rework: true }] },
      ],
      exits: ['done'],
    }
    const eff = mmc(1, lambda / (1 - p), mu)
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: DURATION, warmup: WARMUP, seed })
      return {
        util: r.steps.s.utilisation, wait: r.steps.s.meanWait, L: r.steps.s.meanNumberInSystem,
        W: r.meanTimeInNetwork, rework: r.meanReworkPerItem,
      }
    }, REPS)
    expectClose(sim.util, eff.utilisation) // 0.5
    expectClose(sim.wait, eff.meanWait) // 1.0 per visit
    expectClose(sim.L, eff.meanNumberInSystem) // 1.0
    expectClose(sim.W, eff.meanNumberInSystem / lambda) // Little: 3.33 end to end
    expectClose(sim.rework, p / (1 - p)) // 0.667 loops per item
  })
})

describe('network: invariants and queue order', () => {
  const model: NetworkModel = {
    sources: [{ id: 'in', interarrival: exponential(1), routes: [{ to: 'a', share: 100 }] }],
    steps: [
      { id: 'a', servers: 2, service: exponential(1.5), routes: [{ to: 'b', share: 90 }, { to: 'a', share: 10, rework: true }] },
      { id: 'b', servers: 1, service: exponential(0.8), routes: [{ to: 'done', share: 80 }, { to: 'a', share: 15, rework: true }, { to: 'esc', share: 5 }] },
    ],
    exits: ['done', 'esc'],
  }

  it('conserves work: arrived = exited + work in progress', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = runNetwork(model, { duration: 3_000, seed })
      const out = Object.values(r.exited).reduce((a, b) => a + b, 0)
      expect(r.arrived).toBe(out + r.workInProgressAtEnd)
      for (const s of Object.values(r.steps)) expect(s.arrived).toBe(s.completed + s.waitingAtEnd + s.inServiceAtEnd)
    }
  })

  it('is deterministic for a given seed', () => {
    expect(runNetwork(model, { duration: 5_000, seed: 7 })).toEqual(runNetwork(model, { duration: 5_000, seed: 7 }))
    expect(runNetwork(model, { duration: 5_000, seed: 7 })).not.toEqual(runNetwork(model, { duration: 5_000, seed: 8 }))
  })

  it('rework-first serves rework ahead of first-pass work', () => {
    const build = (queueOrder: 'oldest-first' | 'rework-first'): NetworkModel => ({
      sources: [{ id: 'in', interarrival: exponential(1 / 0.6), routes: [{ to: 's', share: 100 }] }],
      steps: [{ id: 's', servers: 1, service: exponential(1), queueOrder, routes: [{ to: 'done', share: 70 }, { to: 's', share: 30, rework: true }] }],
      exits: ['done'],
    })
    const r1 = runNetwork(build('rework-first'), { duration: DURATION, warmup: WARMUP, seed: 3 })
    expect(r1.steps.s.meanWaitRework).toBeLessThan(0.5 * r1.steps.s.meanWaitFirstPass)
    const r2 = runNetwork(build('oldest-first'), { duration: DURATION, warmup: WARMUP, seed: 3 })
    expect(r2.steps.s.meanWaitRework / r2.steps.s.meanWaitFirstPass).toBeGreaterThan(0.8)
    expect(r2.steps.s.meanWaitRework / r2.steps.s.meanWaitFirstPass).toBeLessThan(1.25)
    // Queue order changes who waits, not how busy the step is.
    expect(r1.steps.s.utilisation).toBeCloseTo(r2.steps.s.utilisation, 1)
  })
})

describe('network: reference claims scenario v0.1 (Auto PD, synthetic)', () => {
  // Confluence "Reference Scenario — Claims Assumptions v0.1": 80,000 Auto PD claims a
  // year, arriving 24/7 and staffed 24/7 here (rostered version in des-calendar.test.ts). Touch times use
  // triangular(easy, usual, hard). NIGO at FNOL 15% (callback, back to FNOL);
  // SIU referral 5% at triage. Handling touch time only; external waits come later.
  const perMinute = 80_000 / 365 / 1440
  const model: NetworkModel = {
    sources: [{
      id: 'channels', interarrival: exponential(1 / perMinute),
      routes: [{ to: 'fnol', share: 100 }],
    }],
    steps: [
      { id: 'fnol', servers: 6, service: triangular(10, 20, 45), queueOrder: 'rework-first',
        routes: [{ to: 'triage', share: 85 }, { to: 'fnol', share: 15, rework: true }] },
      { id: 'triage', servers: 3, service: triangular(5, 10, 20),
        routes: [{ to: 'assignment', share: 95 }, { to: 'siu-referral', share: 5 }] },
      { id: 'assignment', servers: 2, service: triangular(1, 5, 15), routes: [{ to: 'handling', share: 100 }] },
      { id: 'handling', servers: 50, service: triangular(90, 210, 600), routes: [{ to: 'payment', share: 100 }] },
      { id: 'payment', servers: 3, service: triangular(5, 10, 30), routes: [{ to: 'closed', share: 100 }] },
    ],
    exits: ['closed', 'siu-referral'],
  }
  const meanTouch: Record<string, number> = { fnol: 25, triage: 35 / 3, assignment: 7, handling: 300, payment: 15 }
  const DAY = 1440

  it('traffic equations give the expected visit rates', () => {
    const rates = trafficRates(model, { channels: 1 / perMinute })
    expect(rates.fnol).toBeCloseTo(perMinute / 0.85, 10)
    expect(rates.triage).toBeCloseTo(perMinute, 10)
    expect(rates.handling).toBeCloseTo(perMinute * 0.95, 10)
  })

  it('utilisation, exits and rework match the assumptions', () => {
    const rates = trafficRates(model, { channels: 1 / perMinute })
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 60 * DAY, warmup: 5 * DAY, seed })
      const out = r.exited.closed + r.exited['siu-referral']
      return {
        fnol: r.steps.fnol.utilisation, triage: r.steps.triage.utilisation,
        handling: r.steps.handling.utilisation, payment: r.steps.payment.utilisation,
        siuShare: r.exited['siu-referral'] / out, rework: r.meanReworkPerItem,
      }
    }, 10)
    for (const id of ['fnol', 'triage', 'handling', 'payment'] as const) {
      const cfg = model.steps.find((s) => s.id === id)!
      expectClose(sim[id], (rates[id] * meanTouch[id]) / cfg.servers!)
    }
    expectClose(sim.siuShare, 0.05)
    expectClose(sim.rework, 0.15 / 0.85)
  })
})
