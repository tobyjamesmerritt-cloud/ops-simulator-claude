/**
 * SIM-137 validation (REQ-012): work that leaves a queue after waiting too long, against the
 * formulas for call centres. With random patience it is Erlang A; when nobody waits at all it is
 * Erlang B. Both for a step with its own workers and for one that shares a team.
 */
import { describe, it, expect } from 'vitest'
import { constant, exponential, type Sampler } from '../src/simulation/des/distributions'
import { runNetwork, type NetworkModel } from '../src/simulation/des/network'
import { erlangA, mmc } from '../src/simulation/des/queueing-theory'
import { replicate } from '../src/simulation/des/replications'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const MU = 1 / 5

function expectClose(sim: { mean: number; ci95: number }, theory: number): void {
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(Math.max(3 * sim.ci95, 0.03 * Math.abs(theory)))
}

function model(servers: number, lambda: number, afterWait: Sampler, shared: boolean): NetworkModel {
  const sendAway = { afterWait, routes: [{ to: 'lost', share: 100 }] }
  const step = (id: string) => ({
    id, service: exponential(1 / MU), routes: [{ to: 'done', share: 100 }], sendAway, ...(shared ? { team: 'team' } : { servers }),
  })
  // Shared: half of the arrivals go to each of two steps, which act as one pooled queue.
  const ids = shared ? ['a', 'b'] : ['a']
  return {
    sources: ids.map((id) => ({ id: `in-${id}`, interarrival: exponential(ids.length / lambda), routes: [{ to: id, share: 100 }] })),
    ...(shared ? { teams: [{ id: 'team', servers }] } : {}),
    steps: ids.map(step),
    exits: ['done', 'lost'],
    defaultShrinkage: NO_SHRINKAGE,
  }
}

function measure(m: NetworkModel) {
  return replicate((seed) => {
    const r = runNetwork(m, { duration: 40_000, seed })
    const steps = Object.values(r.steps)
    const left = steps.reduce((n, s) => n + s.leftAfterWait!, 0)
    const started = steps.reduce((n, s) => n + s.arrived - s.leftAfterWait! - s.waitingAtEnd, 0)
    const waited = steps.reduce((n, s) => n + (s.leftAfterWait ? s.leftAfterWait * s.meanWaitBeforeLeaving! : 0) + (s.arrived - s.leftAfterWait! - s.waitingAtEnd) * s.meanWait, 0)
    return { lost: left / r.arrived, wait: waited / (started + left), busy: r.teams?.team.utilisation ?? r.steps.a.utilisation }
  }, 20, 1)
}

describe('Erlang A formula', () => {
  it('has Erlang B and Erlang C at its ends', () => {
    // Erlang B, one worker: a / (1 + a).
    expect(erlangA(1, 0.5, 1, 1e9).probAbandon).toBeCloseTo(1 / 3, 6)
    expect(erlangA(4, 0.6, MU, 1e-9).meanWait).toBeCloseTo(mmc(4, 0.6, MU).meanWait, 4)
    // Patience equal to the handle time makes the number in the system Poisson with mean a.
    const a = 3
    const pois = (n: number): number => { let p = Math.exp(-a); for (let k = 1; k <= n; k++) p *= a / k; return p }
    let queue = 0
    for (let n = 5; n < 60; n++) queue += (n - 4) * pois(n)
    expect(erlangA(4, a * MU, MU, MU).meanWait).toBeCloseTo(queue / (a * MU), 9)
  })

  it('stays finite for a big team far over its capacity', () => {
    const r = erlangA(800, 400, MU, 1 / 3)
    // Work nobody has time for has to leave: 1 - 160 / 400.
    expect(r.probAbandon).toBeCloseTo(0.6, 3)
    expect(r.utilisation).toBeCloseTo(1, 6)
  })
})

describe('leaving after a wait, against queueing theory (REQ-012)', () => {
  const cases = [
    { name: 'calm', servers: 4, lambda: 0.6, patience: 3 },
    { name: 'busy', servers: 4, lambda: 0.8, patience: 10 },
    { name: 'far too much work', servers: 4, lambda: 1.4, patience: 3 },
  ]
  for (const shared of [false, true]) {
    const who = shared ? 'a shared team' : 'own workers'
    for (const c of cases) {
      it(`matches Erlang A: ${who}, ${c.name}`, () => {
        const sim = measure(model(c.servers, c.lambda, exponential(c.patience), shared))
        const theory = erlangA(c.servers, c.lambda, MU, 1 / c.patience)
        expectClose(sim.lost, theory.probAbandon)
        expectClose(sim.wait, theory.meanWait)
        expectClose(sim.busy, theory.utilisation)
      })
    }

    it(`matches Erlang B when nobody waits: ${who}`, () => {
      const sim = measure(model(4, 0.8, constant(0), shared))
      // Erlang B for 4 workers and 4 erlangs of work.
      expectClose(sim.lost, 0.3107)
      expect(sim.wait.mean).toBe(0)
    })
  }
})
