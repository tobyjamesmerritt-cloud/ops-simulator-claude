/**
 * SIM-45: shrinkage is a run setting saved in the project file, default 10%
 * (PO decision 2026-12-13), and the run states what it assumed.
 */
import { describe, it, expect } from 'vitest'
import type { Connection, Workflow, WorkflowNode } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import {
  ABSENCE_SHARE, DEFAULT_SHRINKAGE_PERCENT, shrinkageFromPercent, shrinkagePercentIssue,
} from '../src/utils/shrinkage-setting'
import { NO_SHRINKAGE, shrinkageTotals } from '../src/simulation/des/shrinkage'
import { AROUND_THE_CLOCK } from '../src/utils/working-hours'
import { reopen } from './fixtures/reopen'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { buildResultsView } from '../src/results/results-view'

const at = { x: 0, y: 0 }
const nodes: WorkflowNode[] = [
  { id: 'in', type: 'input', position: at, label: 'In', params: { demandRate: 20, demandUnit: 'hour', demandProfile: 'flat', startTime: 0 } },
  { id: 's', type: 'processor', position: at, label: 'Step', params: { staffCount: 3, meanHandleTime: 6, handleTimeDist: 'flat', igoRate: 1, nigoRate: 0, escalationRate: 0, reworkMultiplier: 1 } },
  { id: 'out', type: 'endpoint', position: at, label: 'Out' },
]
const connections: Connection[] = [
  { id: 'a', fromNode: 'in', fromPort: 'claims', toNode: 's', toPort: 'claims' },
  { id: 'b', fromNode: 's', fromPort: 'igo', toNode: 'out', toPort: 'claims' },
]
const wf = (shrinkagePercent?: number): Workflow => ({
  nodes, connections,
  settings: { granularity: 'day', speed: 1, runDuration: 7, ...(shrinkagePercent === undefined ? {} : { shrinkagePercent }) },
})

describe('shrinkage setting (SIM-45)', () => {
  it('defaults to 10% when the file has no setting', () => {
    expect(DEFAULT_SHRINKAGE_PERCENT).toBe(10)
    const r = compileWorkflow(wf())
    expect(r.shrinkagePercent).toBe(10)
    expect(shrinkageTotals(r.model!.defaultShrinkage!).totalPercent).toBeCloseTo(10, 9)
  })

  it('uses the saved percentage', () => {
    const r = compileWorkflow(wf(30))
    expect(r.shrinkagePercent).toBe(30)
    expect(shrinkageTotals(r.model!.defaultShrinkage!).totalPercent).toBeCloseTo(30, 9)
  })

  it('splits the total like the engine default: 4/7 absence, 3/7 off-work', () => {
    expect(ABSENCE_SHARE).toBeCloseTo(12 / 21, 12)
    const t = shrinkageTotals(shrinkageFromPercent(21))
    expect(t.absencePercent).toBeCloseTo(12, 6)
    expect(t.offWorkPercent).toBeCloseTo(9, 6)
    for (const p of [0.5, 10, 17.3, 35, 99]) expect(shrinkageTotals(shrinkageFromPercent(p)).totalPercent).toBeCloseTo(p, 6)
  })

  it('survives Save and Open', () => {
    expect(reopen(wf(25)).settings.shrinkagePercent).toBe(25)
  })

  it('rejects impossible values instead of guessing', () => {
    for (const bad of [-1, 100, 150, NaN]) expect(shrinkagePercentIssue(bad)).not.toBeNull()
    const saved = reopen(wf(NaN))
    expect(compileWorkflow(saved).errors.map((e) => e.message).join()).toMatch(/shrinkage must be a number/)
    expect(compileWorkflow(wf(100)).errors.map((e) => e.message).join()).toMatch(/below 100%/)
  })

  it('0% is allowed only as an explicit choice, and is warned about once (hard constraint 7)', () => {
    const r = compileWorkflow(wf(0))
    expect(r.errors).toEqual([])
    expect(r.model!.defaultShrinkage).toEqual(NO_SHRINKAGE)
    expect(r.warnings.filter((w) => /Shrinkage is 0%/.test(w.message))).toHaveLength(1)
  })

  it('warns once when low, not at 10%', () => {
    expect(compileWorkflow(wf(5)).warnings.map((w) => w.message).join()).toMatch(/only 5%/)
    expect(compileWorkflow(wf(10)).warnings.filter((w) => /hrinkage/.test(w.message))).toEqual([])
  })

  it('more shrinkage makes the same team busier', async () => {
    const opts = { replications: 6, baseSeed: 7 }
    // Round the clock, so there is spare time to lose: a flooded step is 100% busy either way.
    const busy = async (p: number): Promise<number> => {
      const o = await runWorkflow({ ...wf(p), settings: { ...wf(p).settings, workingHours: AROUND_THE_CLOCK } }, opts, inThreadExecutor)
      if (o.status !== 'done') throw new Error('did not run')
      return o.summary.steps.s.utilisation.p50
    }
    const low = await busy(0)
    const high = await busy(30)
    expect(high).toBeGreaterThan(low)
  })

  it('results say what shrinkage was assumed', async () => {
    const o = await runWorkflow(wf(), { replications: 3, baseSeed: 1 }, inThreadExecutor)
    const v = buildResultsView(o)
    expect(v.kind === 'done' && v.assumptions).toContain('less 10% shrinkage (paid time not available for work)')
  })
})
