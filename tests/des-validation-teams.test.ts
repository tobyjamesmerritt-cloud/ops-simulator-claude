/**
 * SIM-53 validation (REQ-012): steps that share one team, against queueing theory.
 *
 * Two streams of random work go to two steps done by the same people. The team never waits
 * while either step has work, so together the steps are one queue: the pooled wait follows
 * the formulas for one step with both streams. Two separate teams of half the size wait
 * much longer, which is why the pooling has to be real and not just a label.
 */
import { describe, it, expect } from 'vitest'
import { exponential, type Sampler } from '../src/simulation/des/distributions'
import { runNetwork, type NetworkModel } from '../src/simulation/des/network'
import { mg1, mmc } from '../src/simulation/des/queueing-theory'
import { replicate } from '../src/simulation/des/replications'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

function expectClose(sim: { mean: number; ci95: number }, theory: number): void {
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(Math.max(3 * sim.ci95, 0.05 * Math.abs(theory)))
}

const twoStreams = (servers: number, a: { rate: number; service: Sampler }, b: { rate: number; service: Sampler }): NetworkModel => ({
  sources: [
    { id: 'in-a', interarrival: exponential(1 / a.rate), routes: [{ to: 'a', share: 100 }] },
    { id: 'in-b', interarrival: exponential(1 / b.rate), routes: [{ to: 'b', share: 100 }] },
  ],
  teams: [{ id: 'team', servers }],
  steps: [
    { id: 'a', team: 'team', service: a.service, routes: [{ to: 'done', share: 100 }] },
    { id: 'b', team: 'team', service: b.service, routes: [{ to: 'done', share: 100 }] },
  ],
  exits: ['done'],
  defaultShrinkage: NO_SHRINKAGE,
})

function measure(model: NetworkModel, rateA: number, rateB: number) {
  return replicate((seed) => {
    const r = runNetwork(model, { duration: 60_000, warmup: 6_000, seed })
    return {
      // Each step's own mean wait, weighted by how much work it gets.
      wait: (rateA * r.steps.a.meanWait + rateB * r.steps.b.meanWait) / (rateA + rateB),
      waitA: r.steps.a.meanWait,
      waitB: r.steps.b.meanWait,
      busy: r.teams!.team.utilisation,
      busyA: r.steps.a.utilisation,
      busyB: r.steps.b.utilisation,
    }
  }, 30, 1)
}

describe('shared team against queueing theory (REQ-012)', () => {
  it('two steps with the same handle time act as one M/M/c queue', () => {
    const sim = measure(twoStreams(4, { rate: 0.1, service: exponential(10) }, { rate: 0.24, service: exponential(10) }), 0.1, 0.24)
    const theory = mmc(4, 0.34, 0.1)
    expectClose(sim.wait, theory.meanWait)
    // Oldest first across the steps, so neither step waits longer than the other.
    expectClose(sim.waitA, theory.meanWait)
    expectClose(sim.waitB, theory.meanWait)
    expectClose(sim.busy, 0.85)
    expectClose(sim.busyA, 0.25)
    expectClose(sim.busyB, 0.6)
  })

  it('one worker on two steps with different handle times waits as M/G/1', () => {
    // Half quick (mean 2), half slow (mean 8): second moment (2·4 + 2·64) / 2 = 68.
    const sim = measure(twoStreams(1, { rate: 0.08, service: exponential(2) }, { rate: 0.08, service: exponential(8) }), 0.08, 0.08)
    expectClose(sim.wait, mg1(0.16, 5, 68 / 25 - 1).meanWait)
    expectClose(sim.busy, 0.8)
  })

  it('a step with priority waits as Cobham says for work that goes first without interrupting (SIM-38)', () => {
    const load = { rate: 0.08, service: exponential(5) }
    const model = twoStreams(1, load, load)
    model.teams![0].priority = ['a']
    const sim = measure(model, load.rate, load.rate)
    // Time left on the item in hand: rate · E[S²] / 2 = 0.16 · 50 / 2. Each step brings a load of 0.4.
    const inHand = 4
    expectClose(sim.waitA, inHand / (1 - 0.4))
    expectClose(sim.waitB, inHand / ((1 - 0.4) * (1 - 0.8)))
    // The order does not change how much work there is, so neither the pooled wait.
    expectClose(sim.wait, mg1(0.16, 5, 1).meanWait)
  })

  it('a split team acts as two M/M/c queues that share nobody (SIM-118)', () => {
    const calls = { rate: 0.3, service: exponential(10) }
    const cases = { rate: 0.24, service: exponential(20) }
    const model = twoStreams(10, calls, cases)
    model.teams![0].split = { steps: ['a'], percent: Array.from({ length: 7 }, () => Array<number>(24).fill(40)) }
    const sim = measure(model, calls.rate, cases.rate)
    expectClose(sim.waitA, mmc(4, calls.rate, 1 / 10).meanWait)
    expectClose(sim.waitB, mmc(6, cases.rate, 1 / 20).meanWait)
  })
})
