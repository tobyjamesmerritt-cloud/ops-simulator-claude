/** Work types in the project and in a run (REQ-038, REQ-028, REQ-065; SIM-54). */
import { describe, expect, it } from 'vitest'
import { removeNodes, updateNode } from '../src/canvas/workflow-edit'
import type { ClosedWithoutPayment, WorkType } from '../src/project/project'
import { createRng } from '../src/simulation/des/rng'
import { runNetwork } from '../src/simulation/des/network'
import type { Connection, StepTime, Workflow, WorkflowNode } from '../src/types'
import { compileWorkflow, MINUTES_PER_DAY } from '../src/utils/compile-workflow'
import { addWorkType, minutesPerTouch, removeWorkType, setClosedWithoutPayment, targetIssue, totalShare, updateWorkType, workTypesOf } from '../src/utils/work-types'
import { AROUND_THE_CLOCK } from '../src/utils/working-hours'

const at = { x: 0, y: 0 }
const step = (id: string, minutes: number, timeByType?: Record<string, StepTime>): WorkflowNode => ({
  id, type: 'processor', position: at, label: id,
  params: {
    staffCount: 200, handleTimeCurve: { type: 'constant', value: minutes }, igoRate: 1, nigoRate: 0, escalationRate: 0, reworkMultiplier: 1,
    ...(timeByType && { timeByType }),
  },
})
const line = (fromNode: string, fromPort: Connection['fromPort'], toNode: string): Connection =>
  ({ id: `${fromNode}.${fromPort}`, fromNode, fromPort, toNode, toPort: 'claims' })
const type = (id: string, sharePercent: number, touches: number, minutes: number): WorkType =>
  ({ id, name: id, sharePercent, touches, touchTime: { type: 'constant', value: minutes } })

/** Intake, then two adjuster touches, with plenty of people so nothing depends on queues. */
const workflow = (types: WorkType[], times?: Record<string, StepTime>, closed?: ClosedWithoutPayment): Workflow => ({
  nodes: [
    { id: 'in', type: 'input', position: at, label: 'in', params: { demandRate: 400, demandUnit: 'day' } },
    step('intake', 5), step('first', 60, times), step('second', 60, times),
    { id: 'done', type: 'endpoint', position: at, label: 'done' },
    { id: 'early', type: 'endpoint', position: at, label: 'early' },
  ],
  connections: [line('in', 'claims', 'intake'), line('intake', 'igo', 'first'), line('first', 'igo', 'second'), line('second', 'igo', 'done')],
  workTypes: types,
  ...(closed && { closedWithoutPayment: closed }),
  settings: { granularity: 'day', speed: 1, runDuration: 60, workingHours: AROUND_THE_CLOCK, shrinkagePercent: 10 },
})
const closing: ClosedWithoutPayment = { sharePercent: 20, touchTime: { type: 'constant', value: 20 }, stepId: 'first', endId: 'early' }
const compiled = (w: Workflow) => {
  const r = compileWorkflow(w)
  expect(r.errors).toEqual([])
  return r
}
const errors = (w: Workflow): string => compileWorkflow(w).errors.map((e) => e.message).join(' | ')
const notes = (w: Workflow): string => compiled(w).warnings.map((e) => e.message).join(' | ')

describe('editing work types', () => {
  const empty: Workflow = { nodes: [], connections: [], settings: { granularity: 'day', speed: 1, runDuration: 5 } }

  it('a new work type starts with 1 touch, 1.5 hours and 2 weeks, and the share still free', () => {
    const w = addWorkType(updateWorkType(addWorkType(empty), 'type-1', { sharePercent: 48 }))
    expect(workTypesOf(w).map((t) => t.sharePercent)).toEqual([48, 52])
    expect(workTypesOf(w)[1]).toMatchObject({ id: 'type-2', touches: 1, touchTime: { mean: 90 }, target: { halfClosedDays: 14 } })
  })

  it('two new work types do not share their default curve', () => {
    const [a, b] = workTypesOf(addWorkType(addWorkType(empty)))
    expect(a.touchTime).toEqual(b.touchTime)
    expect(a.touchTime).not.toBe(b.touchTime)
  })

  it('removing one also removes the times steps kept for it, and leaves the original alone', () => {
    const w = workflow([type('a', 50, 1, 10), type('b', 50, 1, 10)], { a: 'touch', b: 'touch' })
    const next = removeWorkType(w, 'a')
    expect(workTypesOf(next).map((t) => t.id)).toEqual(['b'])
    expect(next.nodes.map((n) => n.params?.timeByType).filter(Boolean)).toEqual([{ b: 'touch' }, { b: 'touch' }])
    expect(w.nodes[2].params?.timeByType).toEqual({ a: 'touch', b: 'touch' })
  })

  it('deleting the step that closes work forgets it, so a later step with the same id is not used', () => {
    const w = removeNodes(workflow([], undefined, closing), ['first'])
    expect(w.closedWithoutPayment).toEqual({ ...closing, stepId: '' })
    expect(removeNodes(w, ['early']).closedWithoutPayment?.endId).toBe('')
    expect(setClosedWithoutPayment(w, undefined)).not.toHaveProperty('closedWithoutPayment')
  })

  it('the five Auto work types can be entered as written, and average about 2 hours and 2.4 touches', () => {
    const auto = [type('drivable', 48, 2, 95), type('non-drivable', 10, 3, 160), type('total loss', 20, 3, 170), type('comprehensive', 19, 2, 90), type('theft', 3, 4, 240)]
    expect(totalShare(auto)).toBe(100)
    expect(auto.reduce((s, t) => s + (t.sharePercent * t.touches) / 100, 0)).toBeCloseTo(2.36)
    expect(auto.map(minutesPerTouch)[0]).toBe(47.5)
    expect(errors(workflow(auto, undefined, closing))).toBe('')
  })

  it('target days must be above 0 and in order; empty is allowed', () => {
    expect(targetIssue({ halfClosedDays: 40, mostClosedDays: 80 })).toBeNull()
    expect(targetIssue({ halfClosedDays: 14, mostClosedDays: NaN })).toBeNull()
    expect(targetIssue({ halfClosedDays: 80, mostClosedDays: 40 })).toMatch(/cannot be before/)
    expect(targetIssue({ halfClosedDays: 0, mostClosedDays: 40 })).toMatch(/more than 0/)
  })
})

describe('what stops a run', () => {
  it.each([
    ['shares under 100%', workflow([type('a', 50, 1, 10), type('b', 49.9, 1, 10)]), /must total exactly 100% \(they total 99.9%\)/],
    ['an empty share', workflow([type('a', NaN, 1, 10)]), /"a": the share of volume/],
    ['no touches', workflow([type('a', 100, 0, 10)]), /"a": touches must be more than 0/],
    ['no touch time', workflow([type('a', 100, 1, 0)]), /"a", touch time: the average must be more than 0/],
    ['a step time that is not finished', workflow([type('a', 100, 1, 10)], { a: { type: 'constant', value: NaN } }), /Step "first", time for "a": value must be/],
    ['a closed share over 100%', workflow([], undefined, { ...closing, sharePercent: 120 }), /Closed without payment: the share/],
    ['no step chosen to close work', workflow([], undefined, { ...closing, stepId: '' }), /choose the step that closes it/],
    ['no end point chosen for closed work', workflow([], undefined, { ...closing, endId: 'gone' }), /choose the end point it leaves by/],
  ])('%s', (_name, w, message) => expect(errors(w)).toMatch(message))
})

describe('work types in a run', () => {
  const types = [type('short', 75, 2, 40), type('long', 25, 2, 200)]
  const run = (w: Workflow) => runNetwork(compiled(w).model!, { duration: 60 * MINUTES_PER_DAY, seed: 7 })

  it('without work types the engine model has none', () => {
    const { model } = compiled(workflow([]))
    expect(model).not.toHaveProperty('workTypes')
    expect(model!.sources[0]).not.toHaveProperty('mix')
  })

  it('work types that no step treats differently give the same totals as none', () => {
    const r = run(workflow(types))
    expect(r.workTypes!.short.arrived / r.arrived).toBeCloseTo(0.75, 1)
    expect(compiled(workflow(types)).model!.steps.every((s) => s.byType === undefined)).toBe(true)
  })

  it('a step takes one touch, its own time or the handle time, by work type', () => {
    const { model } = compiled(workflow(types, { short: 'touch', long: { type: 'constant', value: 7 } }))
    const rng = createRng(1)
    const first = model!.steps[1]
    expect(first.byType!.short.service!(rng)).toBe(20)
    expect(first.byType!.long.service!(rng)).toBe(7)
    expect(model!.steps[0].byType).toBeUndefined()
  })

  it('closes the chosen share of every work type at the chosen step, in its own time', () => {
    const w = workflow(types, { short: 'touch', long: 'touch' }, closing)
    const { model } = compiled(w)
    const total = model!.sources[0].mix!.reduce((s, m) => s + m.share, 0)
    expect(total).toBeCloseTo(100, 10)
    const r = run(w)
    expect(r.exited.early / (r.exited.early + r.exited.done)).toBeCloseTo(0.2, 1)
    // Closed work goes through intake and the first touch only.
    expect(r.steps.second.arrived).toBeLessThan(r.steps.first.arrived * 0.85)
    const rng = createRng(1)
    for (const [id, own] of Object.entries(model!.steps[1].byType!)) {
      if (id.includes('closed')) expect([own.service!(rng), own.routes]).toEqual([20, [{ to: 'early', share: 100 }]])
    }
  })

  it('work can close without payment when there are no work types', () => {
    const r = run(workflow([], undefined, closing))
    expect(r.exited.early / (r.exited.early + r.exited.done)).toBeCloseTo(0.2, 1)
  })

  it('needs no choice when the map has one step and one end point', () => {
    const w = removeNodes(workflow([], undefined, { ...closing, stepId: '', endId: '' }), ['second', 'intake', 'early'])
    const joined: Workflow = { ...w, connections: [line('in', 'claims', 'first'), line('first', 'igo', 'done')] }
    expect(errors(joined)).toBe('')
  })
})

describe('notes about touches', () => {
  it('says when no step uses the touch time of a work type', () => {
    const w = workflow([type('a', 50, 2, 40), type('b', 50, 2, 40)], { a: 'touch' })
    expect(notes(w)).toMatch(/"b": no step uses its touch time/)
    expect(notes(w)).not.toMatch(/"a"/)
  })

  it('says when the map gives more or fewer touches than the work type has', () => {
    const w = workflow([type('two', 50, 2, 40), type('three', 50, 3, 40)], { two: 'touch', three: 'touch' })
    expect(notes(w)).toMatch(/"three" has 3 touches, but on this map it gets about 2 /)
    expect(notes(w)).not.toMatch(/"two"/)
  })

  it('counts work that comes back, and leaves out work closed without payment', () => {
    const w = workflow([type('two', 100, 2, 40)], { two: 'touch' }, closing)
    expect(notes(w)).toBe('')
    const back = updateNode({ ...w, connections: [...w.connections, line('second', 'nigo', 'second')] }, 'second', { params: { igoRate: 0.5, nigoRate: 0.5 } })
    expect(notes(back)).toMatch(/gets about 3 on average, so people spend more/)
  })
})
