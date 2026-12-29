/**
 * SIM-41 on the canvas: a step's handle time can be any curve from the library, or a
 * drawn one, saved in the project file and used by the run.
 */
import { AROUND_THE_CLOCK } from '../src/utils/working-hours'
import { describe, it, expect } from 'vitest'
import type { Connection, Workflow, WorkflowNode } from '../src/types'
import { compileWorkflow, BELL_HANDLE_TIME_CV } from '../src/utils/compile-workflow'
import { curveWithMean, stepHandleTimeCurve, safeCurveMean, curveProblems } from '../src/inspector/curve-edit'
import { CURVE_TYPES, curveMean, type CurveSpec } from '../src/simulation/des/curves'
import { createRng } from '../src/simulation/des/rng'
import { reopen } from './fixtures/reopen'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { NEW_STEP_PARAMS } from '../src/canvas/workflow-edit'

const at = { x: 0, y: 0 }
const wf = (step: Record<string, unknown>): Workflow => {
  const nodes: WorkflowNode[] = [
    { id: 'in', type: 'input', position: at, label: 'In', params: { demandRate: 4, demandUnit: 'hour', demandProfile: 'flat', startTime: 0 } },
    { id: 's', type: 'processor', position: at, label: 'Step', params: { ...NEW_STEP_PARAMS, ...step } },
    { id: 'out', type: 'endpoint', position: at, label: 'Out' },
  ]
  const connections: Connection[] = [
    { id: 'a', fromNode: 'in', fromPort: 'claims', toNode: 's', toPort: 'claims' },
    { id: 'b', fromNode: 's', fromPort: 'igo', toNode: 'out', toPort: 'claims' },
  ]
  return { nodes, connections, settings: { granularity: 'day', speed: 1, runDuration: 20, shrinkagePercent: 0, workingHours: AROUND_THE_CLOCK } }
}

describe('curve picker helpers', () => {
  it('switching shape keeps the average, for every curve in the library', () => {
    for (const type of CURVE_TYPES) {
      const c = curveWithMean(type, 12)
      expect(curveProblems(c)).toEqual([])
      expect(curveMean(c)).toBeCloseTo(12, 6)
    }
  })

  it('falls back to a usable average when the old one is missing', () => {
    expect(curveProblems(curveWithMean('triangular', NaN))).toEqual([])
  })

  it('reads older files: "bell" is log-normal, "flat" is exponential', () => {
    expect(stepHandleTimeCurve({ meanHandleTime: 8, handleTimeDist: 'bell' })).toEqual({ type: 'lognormal', mean: 8, cv: BELL_HANDLE_TIME_CV })
    expect(stepHandleTimeCurve({ meanHandleTime: 8, handleTimeDist: 'flat' })).toEqual({ type: 'exponential', mean: 8 })
    expect(stepHandleTimeCurve({ meanHandleTime: 8 })).toBeNull()
  })

  it('a step\'s own curve wins over the older settings', () => {
    const own: CurveSpec = { type: 'constant', value: 3 }
    expect(stepHandleTimeCurve({ meanHandleTime: 8, handleTimeDist: 'bell', handleTimeCurve: own })).toBe(own)
  })

  it('an invalid curve has no average', () => {
    expect(safeCurveMean({ type: 'uniform', min: 5, max: 2 })).toBeNaN()
  })
})

describe('compiling a step with a handle-time curve', () => {
  it('uses the curve to sample handle times', () => {
    const r = compileWorkflow(wf({ handleTimeCurve: { type: 'constant', value: 7 } }))
    expect(r.errors).toEqual([])
    const rng = createRng(1)
    expect(r.model!.steps[0].service(rng)).toBe(7)
  })

  it('a drawn curve samples inside its ranges with the right shares', () => {
    const bins = [{ from: 0, to: 5, share: 80 }, { from: 20, to: 40, share: 20 }]
    const r = compileWorkflow(wf({ handleTimeCurve: { type: 'histogram', bins } }))
    const rng = createRng(3)
    let slow = 0
    const n = 20000
    for (let i = 0; i < n; i++) {
      const x = r.model!.steps[0].service(rng)
      expect((x >= 0 && x < 5) || (x >= 20 && x < 40)).toBe(true)
      if (x >= 20) slow++
    }
    expect(slow / n).toBeGreaterThan(0.19)
    expect(slow / n).toBeLessThan(0.21)
  })

  it('rejects a bad curve with a readable error instead of running', () => {
    const msgs = compileWorkflow(wf({ handleTimeCurve: { type: 'histogram', bins: [{ from: 0, to: 5, share: 60 }] } })).errors.map((e) => e.message)
    expect(msgs.join()).toMatch(/total exactly 100%/)
    const zero = compileWorkflow(wf({ handleTimeCurve: { type: 'constant', value: 0 } })).errors.map((e) => e.message)
    expect(zero.join()).toMatch(/more than 0/)
  })

  it('files without a curve still run as before', () => {
    const r = compileWorkflow(wf({ handleTimeCurve: undefined, meanHandleTime: 10, handleTimeDist: 'bell' }))
    expect(r.errors).toEqual([])
  })

  it('survives Save and Open', () => {
    const w = wf({ handleTimeCurve: { type: 'triangular', min: 2, mode: 5, max: 20 } })
    expect(reopen(w)).toEqual(w)
  })

  it('a fixed curve and a long-tail curve with the same average differ in waiting (variability matters)', async () => {
    const wait = async (c: CurveSpec): Promise<number> => {
      const o = await runWorkflow(wf({ handleTimeCurve: c, staffCount: 1 }), { replications: 10, baseSeed: 5 }, inThreadExecutor)
      if (o.status !== 'done') throw new Error('did not run')
      return o.summary.steps.s.meanWait.p50
    }
    const fixed = await wait({ type: 'constant', value: 12 })
    const variable = await wait({ type: 'lognormal', mean: 12, cv: 1.5 })
    expect(variable).toBeGreaterThan(fixed)
  })
})
