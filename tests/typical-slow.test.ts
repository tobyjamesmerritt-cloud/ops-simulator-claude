/** REQ-038 (SIM-55): a time can be entered as "typical (slow)", such as 12 (40) days. */
import { beforeEach, describe, expect, it } from 'vitest'
import { addNode, updateNode } from '../src/canvas/workflow-edit'
import { choiceOf, curveForChoice, curveProblems, safeCurveMean, typicalSlowOf, unitName, unitOptions } from '../src/inspector/curve-edit'
import { previewShape } from '../src/inspector/CurvePreview'
import { emptyProject } from '../src/project/project'
import { parseProject, serializeProject } from '../src/project/project-file'
import { curveFromSpec, lognormalFromTypicalSlow, type CurveSpec } from '../src/simulation/des/curves'
import { createRng } from '../src/simulation/des/rng'
import { useWorkflowStore } from '../src/store/workflowStore'
import { compileWorkflow } from '../src/utils/compile-workflow'

const pair = (typical: number, slow: number, unitMinutes = 1): CurveSpec => lognormalFromTypicalSlow({ typical, slow, unitMinutes })

describe('typical and slow', () => {
  it.each([[12, 40, 1440], [12, 40, 480], [5, 6, 60], [1, 50, 1]])('%d (%d), %d minutes to the unit: draws give back both points', (typical, slow, unit) => {
    const n = 200_000
    const sample = curveFromSpec(pair(typical, slow, unit))
    const rng = createRng(11)
    let upToTypical = 0
    let upToSlow = 0
    for (let i = 0; i < n; i++) {
      const x = sample(rng)
      if (x <= typical * unit) upToTypical++
      if (x <= slow * unit) upToSlow++
    }
    // Four standard errors either side.
    expect(Math.abs(upToTypical / n - 0.5)).toBeLessThan(4 * Math.sqrt(0.25 / n))
    expect(Math.abs(upToSlow / n - 0.9)).toBeLessThan(4 * Math.sqrt(0.09 / n))
  })

  it('refuses a slow time that is not longer than the typical time', () => {
    expect(curveProblems(pair(12, 4))).toEqual(['the slow time (4) must be longer than the typical time (12)'])
    expect(curveProblems(pair(12, 12))).toEqual(['the slow time (12) must be longer than the typical time (12)'])
    expect(safeCurveMean(pair(12, 4))).toBeNaN()
  })

  it('says which time is missing or impossible', () => {
    expect(curveProblems(pair(NaN, 40))).toEqual(['the typical time must be a number above 0'])
    expect(curveProblems(pair(0, 40))).toEqual(['the typical time must be a number above 0'])
    expect(curveProblems(pair(12, NaN))).toEqual(['the slow time must be a number'])
    expect(curveProblems(pair(1e-300, 1e300))).toEqual(['the slow time is too far above the typical time'])
  })

  it('refuses a curve whose average no longer matches the pair', () => {
    expect(curveProblems({ ...pair(12, 40), mean: 99 }).join()).toMatch(/do not match/)
  })

  it('accepts two times that are almost the same', () => {
    const c = pair(12, 12.0000001)
    expect(curveProblems(c)).toEqual([])
    expect(curveFromSpec(c)(createRng(1))).toBeCloseTo(12, 5)
  })
})

describe('the picker', () => {
  it('switching to and from the plain long-tail curve keeps the curve', () => {
    const plain = curveForChoice('lognormal', pair(12, 40, 480)) as Extract<CurveSpec, { type: 'lognormal' }>
    expect(choiceOf(plain)).toBe('lognormal')
    expect(plain).not.toHaveProperty('typicalSlow')
    const back = curveForChoice('typicalSlow', plain)
    expect(typicalSlowOf(back)).toEqual({ typical: 5760, slow: 19200, unitMinutes: 1 })
    expect(safeCurveMean(back)).toBeCloseTo(plain.mean, 6)
  })

  it('starts close to the old average, and is always usable', () => {
    const c = curveForChoice('typicalSlow', { type: 'constant', value: 20 })
    expect(choiceOf(c)).toBe('typicalSlow')
    expect(Math.abs(safeCurveMean(c) - 20)).toBeLessThan(0.2)
    for (const from of [null, pair(12, 4), { type: 'lognormal', mean: 10, cv: 0.0001 } as const]) {
      expect(curveProblems(curveForChoice('typicalSlow', from))).toEqual([])
      expect(curveProblems(curveForChoice('lognormal', from))).toEqual([])
    }
  })

  it.each([0.0001, 0.004, 0.01, 0.5, 1, 3])('keeps the spread of a long-tail curve with cv %d', (cv) => {
    const c = curveForChoice('typicalSlow', { type: 'lognormal', mean: 10, cv }) as Extract<CurveSpec, { type: 'lognormal' }>
    expect(Math.abs(c.cv / cv - 1)).toBeLessThanOrEqual(0.01)
  })

  it('offers minutes, hours and days, and keeps the day length a time was entered with', () => {
    expect(unitOptions(480, 1).map(unitName)).toEqual(['minutes', 'hours', 'days of 8 hours'])
    expect(unitOptions(450, 480).map(unitName)).toEqual(['minutes', 'hours', 'days of 7.5 hours', 'days of 8 hours'])
    expect(unitOptions(NaN, 60)).toEqual([1, 60])
  })

  it('the preview reaches past the slow time and stays within its box', () => {
    for (const [typical, slow] of [[12, 40], [5, 5.1], [12, 12.0001], [1, 5000]]) {
      const { end, heights } = previewShape({ typical, slow, unitMinutes: 1 })
      expect(end).toBeGreaterThan(slow)
      expect(heights.every((p) => p.height >= 0 && p.height <= 1)).toBe(true)
      expect(Math.max(...heights.map((p) => p.height))).toBeCloseTo(1, 9)
      expect(heights.filter((p) => p.height > 0.05).length).toBeGreaterThan(8)
    }
  })
})

describe('in a project', () => {
  const store = () => useWorkflowStore.getState()
  const enter = (curve: CurveSpec, box?: string): void =>
    store().setWorkflow(updateNode(store().workflow, 'step-1', { params: { handleTimeCurve: curve } }), { description: 'Change handle time', box })
  const current = () => store().workflow.nodes[0].params?.handleTimeCurve

  beforeEach(() => {
    store().loadProject(emptyProject({ granularity: 'day', speed: 1, runDuration: 5 }))
    store().setWorkflow(addNode(store().workflow, 'processor', { x: 0, y: 0 }).workflow, { description: 'Add' })
  })

  it('undo and redo step through the times, with the numbers as typed', () => {
    enter(pair(12, 40))
    enter(pair(12, 40, 480))
    store().undo()
    expect(typicalSlowOf(current() as CurveSpec)).toEqual({ typical: 12, slow: 40, unitMinutes: 1 })
    store().redo()
    expect(typicalSlowOf(current() as CurveSpec)).toEqual({ typical: 12, slow: 40, unitMinutes: 480 })
  })

  it('survives Save and Open, also half finished', () => {
    for (const curve of [pair(12, 40, 480), pair(12, NaN, 480)]) {
      enter(curve)
      expect(parseProject(serializeProject(store().project), 'x').currentState.nodes[0].params?.handleTimeCurve).toEqual(curve)
    }
  })

  it('a file with a broken pair is refused', () => {
    enter({ ...pair(12, 40), typicalSlow: { typical: 12 } } as never)
    expect(() => parseProject(serializeProject(store().project), 'x')).toThrow(/typicalSlow needs slow as a number/)
  })

  it('a slow time that is too short stops the run with a clear message', () => {
    enter(pair(12, 4))
    expect(compileWorkflow(store().workflow).errors.map((e) => e.message).join()).toMatch(/slow time \(4\) must be longer than the typical time \(12\)/)
  })
})
