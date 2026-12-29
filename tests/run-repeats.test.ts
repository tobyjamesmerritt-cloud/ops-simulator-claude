/** SIM-58 (REQ-037): the number of repeats and the random seed are visible, saved settings. */
import { describe, it, expect } from 'vitest'
import {
  DEFAULT_SEED, FEW_REPEATS, MAX_REPEATS, MAX_SEED, MIN_REPEATS,
  repeatsIssue, repeatsNote, runRepeats, runSeed, seedIssue, withPeriod, withRepeats,
} from '../src/utils/run-period'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { buildResultsView } from '../src/results/results-view'
import { parseProject, serializeProject } from '../src/project/project-file'
import { currentWorkflow } from '../src/project/project'
import { DEFAULT_REPLICATIONS } from '../src/simulation/des/run-summary'
import simple from '../examples/simple.project.json'

const project = () => {
  const p = parseProject(JSON.stringify(simple))
  p.settings = withPeriod(p.settings, '2027-03-01', 2)
  return p
}

async function run(settings: ReturnType<typeof project>['settings'], options = {}) {
  const p = project()
  p.settings = settings
  const outcome = await runWorkflow(currentWorkflow(p), options, inThreadExecutor)
  if (outcome.status !== 'done') throw new Error('expected a finished run')
  return outcome
}

describe('repeats and seed (SIM-58)', () => {
  it('defaults to 30 repeats from seed 1 when the file has neither (older files)', () => {
    const s = project().settings
    expect(s.replications).toBeUndefined()
    expect(s.seed).toBeUndefined()
    expect(runRepeats(s)).toBe(DEFAULT_REPLICATIONS)
    expect(DEFAULT_REPLICATIONS).toBe(30)
    expect(runSeed(s)).toBe(DEFAULT_SEED)
  })

  it('refuses a single run, fractions, empty boxes and numbers out of range (hard constraint 3)', () => {
    expect(repeatsIssue(MIN_REPEATS)).toBeNull()
    expect(repeatsIssue(MAX_REPEATS)).toBeNull()
    for (const n of [1, 0, -5, 2.5, NaN, MAX_REPEATS + 1]) expect(repeatsIssue(n)).toMatch(/whole number from 2 to 500/)
    expect(seedIssue(0)).toBeNull()
    expect(seedIssue(MAX_SEED)).toBeNull()
    for (const n of [-1, 1.5, NaN, MAX_SEED + 1]) expect(seedIssue(n)).toMatch(/whole number from 0 to 999999/)
  })

  it('warns that a few repeats give rough ranges, without refusing them', () => {
    expect(repeatsNote(MIN_REPEATS)).toMatch(/rough/)
    expect(repeatsNote(FEW_REPEATS - 1)).toMatch(/rough/)
    expect(repeatsNote(FEW_REPEATS)).toBeNull()
    expect(repeatsNote(1)).toBeNull() // refused instead
  })

  it('the saved repeats and seed are what runs, and the results say so', async () => {
    const outcome = await run(withRepeats(project().settings, 4, 77))
    expect(outcome.summary.replications).toBe(4)
    expect(outcome.summary.baseSeed).toBe(77)
    const view = buildResultsView(outcome)
    expect(view.kind === 'done' && view.period).toBe(
      'Simulated 2 days: Mon, Mar 1, 2027 to Tue, Mar 2, 2027. Repeated 4 times, from seed 77, to show how much results vary.',
    )
  })

  it('the same seed gives the same results, and another seed gives other luck', async () => {
    const a = await run(withRepeats(project().settings, 3, 5))
    const b = await run(withRepeats(project().settings, 3, 5))
    const c = await run(withRepeats(project().settings, 3, 6))
    expect(b.summary).toEqual(a.summary)
    expect(c.summary.arrived).not.toEqual(a.summary.arrived)
  })

  it('a run asked for in code (tests, comparisons) still overrides the saved choice', async () => {
    const outcome = await run(withRepeats(project().settings, 4, 77), { replications: 2, baseSeed: 9 })
    expect(outcome.summary.replications).toBe(2)
    expect(outcome.summary.baseSeed).toBe(9)
  })

  it('the file keeps them, and refuses a file with values that cannot run', () => {
    const p = project()
    p.settings = withRepeats(p.settings, 50, 1234)
    expect(parseProject(serializeProject(p)).settings).toEqual(p.settings)

    const bad = (patch: Record<string, unknown>) => {
      const q = project()
      Object.assign(q.settings, patch)
      return () => parseProject(serializeProject(q))
    }
    expect(bad({ replications: 1 })).toThrow(/replications as a whole number from 2 to 500/)
    expect(bad({ replications: '30' })).toThrow(/replications as a whole number/)
    expect(bad({ seed: -3 })).toThrow(/seed as a whole number from 0 to 999999/)
    expect(bad({ seed: 2.5 })).toThrow(/seed as a whole number/)
  })
})
