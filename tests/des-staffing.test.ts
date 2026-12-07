import { describe, it, expect } from 'vitest'
import { exponential, triangular } from '../src/simulation/des/distributions'
import { runNetwork, trafficRates, type NetworkModel } from '../src/simulation/des/network'
import { summarise } from '../src/simulation/des/replications'
import { mmc } from '../src/simulation/des/queueing-theory'
import {
  estimateMean, offeredLoads, searchStaffing, validateStaffingSearch,
  type StaffingSearchConfig, type StaffingTarget,
} from '../src/simulation/des/staffing'
import { AUTO_CLAIMS_PER_MINUTE, AUTO_PD_ARRIVALS, DAY, MEAN_TOUCH, referenceAutoPd } from './fixtures/reference-auto-pd'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

const single = (lambda: number, meanHandle: number, servers = 1): NetworkModel => ({
  sources: [{ id: 'in', interarrival: exponential(1 / lambda), routes: [{ to: 'work', share: 100 }] }],
  steps: [{ id: 'work', servers, service: exponential(meanHandle), routes: [{ to: 'done', share: 100 }] }],
  exits: ['done'],
  defaultShrinkage: NO_SHRINKAGE,
})

/** Smallest c whose M/M/c mean wait is within the target (Erlang C). */
function erlangMinimum(lambda: number, meanHandle: number, maxWait: number): number {
  for (let c = Math.floor(lambda * meanHandle) + 1; ; c++) {
    if (mmc(c, lambda, 1 / meanHandle).meanWait <= maxWait) return c
  }
}

describe('staffing search: input checks', () => {
  it('rejects unknown steps, rostered steps, bad targets and no targets', () => {
    const m = single(1, 8)
    m.steps.push({
      id: 'rostered', shifts: [{ name: 'day', start: '09:00', end: '17:00', days: ['mon'], headcount: 2 }],
      service: exponential(1), routes: [{ to: 'done', share: 100 }],
    })
    const run = { duration: 1000 }
    const msgs = validateStaffingSearch(m, {
      run,
      targets: { nope: { maxMeanWait: 1 }, rostered: { maxMeanWait: 1 }, work: { maxMeanWait: -1, maxUtilisation: 1.5 } },
      replications: 0,
    }).join(' | ')
    expect(msgs).toMatch(/targets.nope: unknown step/)
    expect(msgs).toMatch(/targets.rostered: rostered steps/)
    expect(msgs).toMatch(/maxMeanWait must be a number >= 0/)
    expect(msgs).toMatch(/maxUtilisation must be in/)
    expect(msgs).toMatch(/replications must be a positive integer/)
    expect(validateStaffingSearch(m, { run, targets: {} }).join()).toMatch(/at least one step/)
    expect(() => searchStaffing(m, { run, targets: {} })).toThrow(/Invalid staffing search/)
  })
})

describe('staffing search: offered load', () => {
  it('estimates sampler means deterministically', () => {
    expect(estimateMean(triangular(5, 10, 30))).toBeCloseTo(15, 0)
    expect(estimateMean(exponential(4))).toBe(estimateMean(exponential(4)))
  })

  it('matches traffic equations x mean handle time on the reference scenario', () => {
    const model = referenceAutoPd()
    const loads = offeredLoads(model)
    const rates = trafficRates(model, { channels: 1 / AUTO_CLAIMS_PER_MINUTE })
    for (const id of Object.keys(MEAN_TOUCH)) {
      expect(loads[id] / (rates[id] * MEAN_TOUCH[id])).toBeGreaterThan(0.98)
      expect(loads[id] / (rates[id] * MEAN_TOUCH[id])).toBeLessThan(1.02)
    }
  })

  it('works for a source with an arrival pattern (average volume, shape ignored)', () => {
    // Integration of SIM-43 (patterned sources have no interarrival sampler) with the search.
    const base = referenceAutoPd()
    const patterned: NetworkModel = {
      ...base,
      sources: [{ id: 'channels', pattern: AUTO_PD_ARRIVALS, routes: base.sources[0].routes }],
    }
    const loads = offeredLoads(patterned)
    const rates = trafficRates(patterned, { channels: DAY / AUTO_PD_ARRIVALS.perDay })
    for (const id of Object.keys(MEAN_TOUCH)) {
      expect(Number.isFinite(loads[id])).toBe(true)
      expect(loads[id] / (rates[id] * MEAN_TOUCH[id])).toBeGreaterThan(0.98)
      expect(loads[id] / (rates[id] * MEAN_TOUCH[id])).toBeLessThan(1.02)
    }
  })
})

describe('staffing search: queueing benchmarks', () => {
  const run = { duration: 50_000, warmup: 5_000 }

  it('finds the Erlang C headcount for a wait target (M/M/c)', () => {
    // lambda 1/min, handle 8 min: Erlang C wait is 5.2 min at 9, 1.6 at 10, 0.65 at 11.
    const lambda = 1
    const handle = 8
    for (const maxWait of [3, 1]) {
      const expected = erlangMinimum(lambda, handle, maxWait)
      const r = searchStaffing(single(lambda, handle), {
        run, replications: 10, targets: { work: { maxMeanWait: maxWait, percentile: 'p50' } },
      })
      expect(r.status).toBe('met')
      expect(r.steps.work.headcount).toBe(expected)
      expect(r.steps.work.minimumToKeepUp).toBe(9)
      expect(r.steps.work.meanWait.p50).toBeLessThanOrEqual(maxWait)
    }
    expect(erlangMinimum(lambda, handle, 3)).toBe(10)
    expect(erlangMinimum(lambda, handle, 1)).toBe(11)
  })

  it('meets a utilisation ceiling (80% at 10 people, 89% at 9)', () => {
    const r = searchStaffing(single(1, 8), {
      run, replications: 10, targets: { work: { maxMeanWait: Infinity, maxUtilisation: 0.85 } },
    })
    expect(r.steps.work.headcount).toBe(10)
    expect(r.steps.work.utilisation.p90).toBeLessThanOrEqual(0.85)
  })

  it('never recommends fewer people than can keep up, even with a lax target', () => {
    const r = searchStaffing(single(1, 8, 3), {
      run: { duration: 2_000 }, replications: 3, targets: { work: { maxMeanWait: 1e9 } },
    })
    expect(r.steps.work.headcount).toBe(9)
  })

  it('a p90 target needs at least as many people as a p50 target', () => {
    const cfg = (percentile: 'p50' | 'p90'): StaffingSearchConfig => ({
      run: { duration: 5_000, warmup: 500 }, replications: 20, targets: { work: { maxMeanWait: 1.4, percentile } },
    })
    const p50 = searchStaffing(single(1, 8), cfg('p50')).steps.work.headcount
    const p90 = searchStaffing(single(1, 8), cfg('p90')).steps.work.headcount
    expect(p90).toBeGreaterThanOrEqual(p50)
  })
})

describe('staffing search: networks', () => {
  // Intake (with 20% rework back to itself) -> review -> done.
  const tandem = (): NetworkModel => ({
    sources: [{ id: 'in', interarrival: exponential(2), routes: [{ to: 'intake', share: 100 }] }],
    steps: [
      { id: 'intake', servers: 1, service: exponential(5), routes: [{ to: 'review', share: 80 }, { to: 'intake', share: 20, rework: true }] },
      { id: 'review', servers: 1, service: triangular(5, 10, 30), routes: [{ to: 'done', share: 100 }] },
    ],
    exits: ['done'],
    defaultShrinkage: NO_SHRINKAGE,
  })
  const targets: Record<string, StaffingTarget> = { intake: { maxMeanWait: 2 }, review: { maxMeanWait: 5 } }
  const cfg: StaffingSearchConfig = { run: { duration: 20_000, warmup: 2_000 }, replications: 8, targets }

  /** p90 mean wait at each step for the given headcounts, on the search's seeds. */
  function p90Waits(heads: Record<string, number>): Record<string, number> {
    const m = tandem()
    for (const s of m.steps) s.servers = heads[s.id]
    const runs = Array.from({ length: cfg.replications as number }, (_, i) => runNetwork(m, { ...cfg.run, seed: 1 + i }))
    return Object.fromEntries(m.steps.map((s) => [s.id, summarise(runs.map((r) => r.steps[s.id].meanWait)).p90]))
  }

  it('meets every target, and one fewer at any step breaks a target', () => {
    const r = searchStaffing(tandem(), cfg)
    expect(r.status).toBe('met')
    const heads = { intake: r.steps.intake.headcount, review: r.steps.review.headcount }
    const ok = p90Waits(heads)
    expect(ok.intake).toBeLessThanOrEqual(2)
    expect(ok.review).toBeLessThanOrEqual(5)
    for (const id of Object.keys(heads) as (keyof typeof heads)[]) {
      const fewer = { ...heads, [id]: heads[id] - 1 }
      const keepUp = r.steps[id].minimumToKeepUp
      if (fewer[id] < keepUp) continue
      const w = p90Waits(fewer)
      expect(w.intake > 2 || w.review > 5).toBe(true)
    }
    // The returned model carries the recommendation and runs as is.
    expect(r.model.steps.map((s) => s.servers)).toEqual([heads.intake, heads.review])
  })

  it('a high starting point is trimmed down to the same answer', () => {
    const base = searchStaffing(tandem(), cfg)
    const high = searchStaffing(tandem(), { ...cfg, start: { intake: 12, review: 12 } })
    expect(high.steps.intake.headcount).toBe(base.steps.intake.headcount)
    expect(high.steps.review.headcount).toBe(base.steps.review.headcount)
  })

  it('only sizes the steps given a target', () => {
    const r = searchStaffing(tandem(), { ...cfg, targets: { review: targets.review } })
    expect(Object.keys(r.steps)).toEqual(['review'])
    expect(r.model.steps[0].servers).toBe(1)
  })

  it('reports when a step cannot meet its target within the cap', () => {
    const r = searchStaffing(tandem(), { ...cfg, maxHeadcount: 3 })
    expect(r.status).toBe('cap-reached')
    expect(r.steps.review.meetsTarget).toBe(false)
    expect(r.steps.review.headcount).toBeLessThanOrEqual(3)
  })

  it('is reproducible: same seeds and model give the same answer', () => {
    const a = searchStaffing(tandem(), cfg)
    const b = searchStaffing(tandem(), cfg)
    expect(b).toEqual({ ...a, model: b.model })
    expect(b.model.steps.map((s) => s.servers)).toEqual(a.model.steps.map((s) => s.servers))
  })

  it('does not change the model it is given', () => {
    const m = tandem()
    searchStaffing(m, cfg)
    expect(m.steps.map((s) => s.servers)).toEqual([1, 1])
  })
})

describe('staffing search: reference Auto PD (synthetic)', () => {
  it('sizes every step for an average wait of at most 1 hour in 9 runs out of 10', () => {
    const hour: StaffingTarget = { maxMeanWait: 60 }
    const r = searchStaffing(referenceAutoPd(), {
      run: { duration: 120 * DAY, warmup: 30 * DAY },
      replications: 10,
      targets: { fnol: hour, triage: hour, assignment: hour, handling: hour, payment: hour },
    })
    expect(r.status).toBe('met')
    for (const s of Object.values(r.steps)) {
      expect(s.headcount).toBeGreaterThanOrEqual(s.minimumToKeepUp)
      expect(s.meanWait.p90).toBeLessThanOrEqual(60)
    }
    // Handling: 95% of 80,000 claims a year x 300 minutes is about 43.4 people busy around the clock.
    expect(r.steps.handling.offeredLoad).toBeGreaterThan(42.5)
    expect(r.steps.handling.offeredLoad).toBeLessThan(44.5)
    expect(r.steps.handling.headcount).toBeGreaterThanOrEqual(44)
    expect(r.steps.handling.headcount).toBeLessThanOrEqual(50)
  })
})
