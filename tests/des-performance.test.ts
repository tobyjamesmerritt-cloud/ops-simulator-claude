/**
 * Performance budget (PRD §3): one simulated year of a 50-person shop × 30 replications
 * in under 10 seconds on a mid-range laptop.
 *
 * Two levels, because timings depend on the machine:
 * - Always on: a loose guard. One replication of the year must finish within 3× its
 *   share of the budget (10 s / 30 runs ≈ 333 ms → fail above 1 s). This catches a
 *   large slow-down (e.g. something that grows with the square of the backlog) on any
 *   machine, CI included, without flaking on a busy runner.
 * - Opt-in (`SIM_PERF=1`): the real budget, 30 full replications under 10 s, for the
 *   24/7 shop, a rostered shop and a run that also records a daily timeline. Run it on
 *   the laptop the prototype is judged on; see docs/performance.md.
 *
 * Test data: the synthetic Reference Auto PD scenario (80,000 work items a year, 64
 * workers of which 50 in handling). No engine code changes here.
 */
import { describe, expect, it } from 'vitest'
import { runNetwork, type NetworkModel, type NetworkResult, type NetworkRunConfig } from '../src/simulation/des/network'
import { compileRoster, WEEKDAYS, type ShiftTemplate } from '../src/simulation/des/calendar'
import { AUTO_CLAIMS_PER_YEAR, DAY, referenceAutoPd } from './fixtures/reference-auto-pd'

const BUDGET_MS = 10_000
const REPLICATIONS = 30
const YEAR = 365 * DAY
const PER_REPLICATION_BUDGET_MS = BUDGET_MS / REPLICATIONS
/** The always-on guard allows this multiple of the per-replication budget. */
const GUARD_SLACK = 3

// Read without Node typings (the project compiles against browser libs only).
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
const STRICT = env?.SIM_PERF === '1'

/**
 * The same shop and the same capacity on duty (50 in handling at any moment), but
 * handling works three 8-hour shifts a day, so the run also pays for shift changes and
 * shift-end cut-offs. (150 people rostered in handling; it is a timing case, not a
 * staffing proposal.)
 */
function rosteredShop(): NetworkModel {
  const model = referenceAutoPd()
  const shifts: ShiftTemplate[] = [
    { name: 'Night', start: '00:00', end: '08:00', days: WEEKDAYS, headcount: 50 },
    { name: 'Early', start: '08:00', end: '16:00', days: WEEKDAYS, headcount: 50 },
    { name: 'Late', start: '16:00', end: '24:00', days: WEEKDAYS, headcount: 50 },
  ]
  return {
    ...model,
    steps: model.steps.map((s) => (s.id === 'handling' ? { ...s, servers: undefined, shifts } : s)),
  }
}

function workers(model: NetworkModel): number {
  return model.steps.reduce((sum, s) => sum + (s.servers ?? 0), 0)
}

interface Timing {
  ms: number
  last: NetworkResult
}

function timeReplications(model: NetworkModel, replications: number, extra: Partial<NetworkRunConfig> = {}): Timing {
  let last: NetworkResult | undefined
  const t0 = performance.now()
  for (let seed = 1; seed <= replications; seed++) last = runNetwork(model, { duration: YEAR, seed, ...extra })
  return { ms: performance.now() - t0, last: last as NetworkResult }
}

/** Checks the run really simulated a year at full volume, so a fast time means something. */
function expectFullYear(result: NetworkResult): void {
  expect(result.arrived).toBeGreaterThan(AUTO_CLAIMS_PER_YEAR * 0.97)
  expect(result.arrived).toBeLessThan(AUTO_CLAIMS_PER_YEAR * 1.03)
  expect(result.steps.handling.completed).toBeGreaterThan(AUTO_CLAIMS_PER_YEAR * 0.9)
}

describe('performance budget: test shop', () => {
  it('is at least a 50-person shop with a year of volume', () => {
    expect(workers(referenceAutoPd())).toBeGreaterThanOrEqual(50)
    // The rostered variant keeps 50 handlers on duty around the clock.
    const handling = rosteredShop().steps.find((s) => s.id === 'handling')
    const roster = compileRoster(handling?.shifts ?? [])
    expect(roster.changes.every((c) => c.capacity === 50)).toBe(true)
    expect(roster.weeklyWorkerMinutes).toBe(50 * 7 * DAY)
  })
})

describe('performance budget: always-on guard', () => {
  it(`one simulated year finishes within ${GUARD_SLACK}× its share of the budget`, () => {
    const { ms, last } = timeReplications(referenceAutoPd(), 1)
    expectFullYear(last)
    expect(ms).toBeLessThan(PER_REPLICATION_BUDGET_MS * GUARD_SLACK)
  })

  it('a rostered year also finishes within the guard', () => {
    const { ms, last } = timeReplications(rosteredShop(), 1)
    expectFullYear(last)
    expect(ms).toBeLessThan(PER_REPLICATION_BUDGET_MS * GUARD_SLACK)
  })
})

describe.runIf(STRICT)('performance budget: PRD target (SIM_PERF=1)', () => {
  const cases: [string, () => NetworkModel, Partial<NetworkRunConfig>][] = [
    ['24/7 shop', referenceAutoPd, {}],
    ['rostered shop (3 shifts in handling)', rosteredShop, {}],
    ['24/7 shop with a daily timeline', referenceAutoPd, { bucketMinutes: DAY }],
  ]
  for (const [name, build, extra] of cases) {
    it(`${name}: ${REPLICATIONS} replications of a year in under ${BUDGET_MS / 1000} s`, () => {
      const { ms, last } = timeReplications(build(), REPLICATIONS, extra)
      expectFullYear(last)
      // Printed so the number can be recorded in docs/performance.md.
      console.log(`[perf] ${name}: ${(ms / 1000).toFixed(2)} s for ${REPLICATIONS} runs (${(ms / REPLICATIONS).toFixed(0)} ms each, ${((100 * ms) / BUDGET_MS).toFixed(0)}% of budget)`)
      expect(ms).toBeLessThan(BUDGET_MS)
    }, BUDGET_MS * 4)
  }
})
