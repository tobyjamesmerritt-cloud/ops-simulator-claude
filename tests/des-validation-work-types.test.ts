/**
 * SIM-52 validation (REQ-038): several work types sharing one step, against queueing theory.
 *
 * One worker, random arrivals, two types with their own handle times. The queue sees the
 * mixture of the two, so its wait follows Pollaczek–Khinchine with the mean and spread of
 * the mixture. The mixture is more spread out than either type alone, which is why using
 * one average handle time for everything makes waits look too short.
 */
import { describe, it, expect } from 'vitest'
import { constant, exponential, lognormal, type Sampler } from '../src/simulation/des/distributions'
import { runNetwork, type NetworkModel } from '../src/simulation/des/network'
import { mg1, mmc } from '../src/simulation/des/queueing-theory'
import { replicate } from '../src/simulation/des/replications'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

function expectClose(sim: { mean: number; ci95: number }, theory: number): void {
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(Math.max(3 * sim.ci95, 0.05 * Math.abs(theory)))
}

interface TypeSpec { share: number; service: Sampler; mean: number; scv: number }

/** Mean and squared coefficient of variation of a mixture of handle times. */
function mixture(a: TypeSpec, b: TypeSpec): { mean: number; scv: number } {
  const pa = a.share / 100, pb = b.share / 100
  const mean = pa * a.mean + pb * b.mean
  const secondMoment = pa * a.mean ** 2 * (1 + a.scv) + pb * b.mean ** 2 * (1 + b.scv)
  return { mean, scv: secondMoment / mean ** 2 - 1 }
}

const oneStep = (a: TypeSpec, b: TypeSpec, lambda: number): NetworkModel => ({
  workTypes: ['a', 'b'],
  sources: [{
    id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 'step', share: 100 }],
    mix: [{ type: 'a', share: a.share }, { type: 'b', share: b.share }],
  }],
  // Type a uses the shared handle time, type b its own.
  steps: [{ id: 'step', servers: 1, service: a.service, byType: { b: { service: b.service } }, routes: [{ to: 'done', share: 100 }] }],
  exits: ['done'],
  defaultShrinkage: NO_SHRINKAGE,
})

function check(a: TypeSpec, b: TypeSpec, busy: number): void {
  const mix = mixture(a, b)
  const lambda = busy / mix.mean
  const theory = mg1(lambda, mix.mean, mix.scv)
  const sim = replicate((seed) => {
    const r = runNetwork(oneStep(a, b, lambda), { duration: 60_000 * mix.mean, warmup: 6_000 * mix.mean, seed })
    const t = r.workTypes!
    return {
      wait: r.steps.step.meanWait, busy: r.steps.step.utilisation,
      waitA: t.a.steps.step.meanWait, waitB: t.b.steps.step.meanWait,
      totalA: t.a.meanTimeInNetwork, totalB: t.b.meanTimeInNetwork,
      shareB: (100 * t.b.arrived) / r.arrived,
    }
  }, 30)
  expectClose(sim.busy, theory.utilisation)
  expectClose(sim.wait, theory.meanWait)
  // They share one queue, so both types wait equally long; only the work itself differs.
  expectClose(sim.waitA, theory.meanWait)
  expectClose(sim.waitB, theory.meanWait)
  expectClose(sim.totalA, theory.meanWait + a.mean)
  expectClose(sim.totalB, theory.meanWait + b.mean)
  expectClose(sim.shareB, b.share)
}

describe('two work types on one step match M/G/1 theory for the mixed handle times', () => {
  it('short and long random handle times (80/20, 5 and 20 minutes) at 80% busy', () => {
    check(
      { share: 80, service: exponential(5), mean: 5, scv: 1 },
      { share: 20, service: exponential(20), mean: 20, scv: 1 }, 0.8)
  })

  it('a fixed and a long-tailed handle time (60/40) at 75% busy', () => {
    check(
      { share: 60, service: constant(10), mean: 10, scv: 0 },
      { share: 40, service: lognormal(30, 0.8), mean: 30, scv: 0.64 }, 0.75)
  })
})

describe('work types with their own routes match Jackson theory', () => {
  it('each type loads only the steps it visits', () => {
    // a: first -> second -> done. b: first -> done. First sees 0.8 a minute, second 0.3.
    const model: NetworkModel = {
      workTypes: ['a', 'b'],
      sources: [{
        id: 'in', interarrival: exponential(1 / 0.8), routes: [{ to: 'first', share: 100 }],
        mix: [{ type: 'a', share: 37.5 }, { type: 'b', share: 62.5 }],
      }],
      steps: [
        { id: 'first', servers: 1, service: exponential(1), routes: [{ to: 'second', share: 100 }], byType: { b: { routes: [{ to: 'done', share: 100 }] } } },
        { id: 'second', servers: 1, service: exponential(2), routes: [{ to: 'done', share: 100 }] },
      ],
      exits: ['done'],
      defaultShrinkage: NO_SHRINKAGE,
    }
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 60_000, warmup: 6_000, seed })
      return { first: r.steps.first.meanWait, second: r.steps.second.meanWait, a: r.workTypes!.a.meanTimeInNetwork, b: r.workTypes!.b.meanTimeInNetwork }
    }, 30)
    const first = mmc(1, 0.8, 1), second = mmc(1, 0.3, 1 / 2)
    expectClose(sim.first, first.meanWait)
    expectClose(sim.second, second.meanWait)
    expectClose(sim.a, first.meanTimeInSystem + second.meanTimeInSystem)
    expectClose(sim.b, first.meanTimeInSystem)
  })
})
