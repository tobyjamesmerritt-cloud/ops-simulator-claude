/** SIM-140 (REQ-049, REQ-036): "Limit new work" on the box of a sub-process. */
import { describe, expect, it } from 'vitest'
import { toFlowElements } from '../src/canvas/flow-elements'
import { fixOverflow, setBoxLimit, setNewWorkLimit } from '../src/canvas/overflow'
import { addWayOut, turnIntoSubProcess } from '../src/canvas/sub-process-edit'
import { addNode, connect, emptyWorkflow, removeConnections, splitStep, updateNode } from '../src/canvas/workflow-edit'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import type { NewWorkLimit, Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { firstStepInside, NEW_WORK_LIMIT, overflowProblem, paramsOf } from '../src/utils/new-work-limit'
import { unreachedSteps } from '../src/utils/reach'
import { openMap, waysOutOf, withOpenMap } from '../src/utils/sub-process'
import { reopen } from './fixtures/reopen'

const line = (w: Workflow, from: string, port: string, to: string): Workflow => {
  const r = connect(w, from, port, to, 'claims')
  if (!r.ok) throw new Error(r.reason)
  return r.workflow
}

/** Notice, 30 a day -> Intake -> Claim Work (5 people, green to Done, amber back to Intake) */
function plain(): Workflow {
  let w = emptyWorkflow({ granularity: 'day', speed: 1, runDuration: 20, startDate: '2027-01-04', shrinkagePercent: 10 })
  for (const [type, label] of [['input', 'Notice'], ['processor', 'Intake'], ['processor', 'Claim Work'], ['endpoint', 'Done']] as const) {
    const added = addNode(w, type, { x: 0, y: 0 })
    w = updateNode(added.workflow, added.id, { label, ...(type === 'processor' && { params: { staffCount: 5 } }) })
  }
  w = updateNode(splitStep(updateNode(w, 'input-1', { params: { demandRate: 30 } }), 'step-2'), 'step-2', { params: { igoRate: 0.9, nigoRate: 0.1, escalationRate: 0 } })
  return line(line(line(line(w, 'input-1', 'claims', 'step-1'), 'step-1', 'igo', 'step-2'), 'step-2', 'igo', 'end-1'), 'step-2', 'nigo', 'step-1')
}
const boxed = (): Workflow => turnIntoSubProcess(plain(), 'step-2')
const outside: NewWorkLimit = { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' }
const box = (w: Workflow) => w.nodes.find((n) => n.id === 'step-2')!
const inside = (w: Workflow, edit: (m: Workflow) => Workflow): Workflow => withOpenMap(w, edit(openMap(w, 'step-2')))
const dots = (w: Workflow): string[] => waysOutOf(box(w)).map((o) => o.id)
const problems = (w: Workflow) => compileWorkflow(w).errors

describe('the limit of a sub-process', () => {
  it('is the limit of the first step inside, and shows on the box', () => {
    const w = setBoxLimit(boxed(), 'step-2', NEW_WORK_LIMIT)
    expect(paramsOf(firstStepInside(box(w))).newWorkLimit).toEqual(NEW_WORK_LIMIT)
    expect(toFlowElements(w).nodes.find((n) => n.id === 'step-2')!.data).toMatchObject({ limit: NEW_WORK_LIMIT, overflowProblem: false })
    expect(compileWorkflow(w)).toMatchObject({ errors: [], limits: { 'step-2.step-1': { count: 10 } } })
    expect(box(setBoxLimit(w, 'step-2', undefined)).inside!.connections).toEqual(box(boxed()).inside!.connections)
    expect(reopen(w)).toEqual(w)
  })

  it('sending extra work outside takes two choices and one fix, without opening the box', async () => {
    const w = setBoxLimit(boxed(), 'step-2', outside)
    expect(dots(w)).toEqual(['igo', 'nigo', 'overflow'])
    expect(overflowProblem(w, 'step-2')).toMatch(/there’s no vendor step/)
    expect(toFlowElements(w).nodes.find((n) => n.id === 'step-2')!.data.overflowProblem).toBe(true)
    const view = buildResultsView(await runWorkflow(w, {}, inThreadExecutor))
    expect(view).toMatchObject({ kind: 'invalid', fixes: ['step-2'], errors: [expect.stringMatching(/^Sub-process "Claim Work": .*no vendor step/)] })

    const fixed = fixOverflow(w, 'step-2')
    expect(fixed.connections.slice(-2)).toMatchObject([
      { fromNode: 'step-2', fromPort: 'overflow', toNode: 'outside-1' }, { fromNode: 'outside-1', fromPort: 'igo', toNode: 'end-1' },
    ])
    expect(overflowProblem(fixed, 'step-2')).toBeNull()
    expect([...unreachedSteps(fixed)]).toEqual([])
    expect(compileWorkflow(fixed)).toMatchObject({ errors: [], warnings: [] })
    expect(reopen(fixed)).toEqual(fixed)
  })

  it('gives the results of the same limit on a plain step', async () => {
    const done = async (w: Workflow) => {
      const o = await runWorkflow(w, { replications: 3 }, inThreadExecutor)
      if (o.status !== 'done') throw new Error(o.errors.map((e) => e.message).join())
      return o.summary
    }
    const [a, b] = [
      await done(fixOverflow(setNewWorkLimit(plain(), 'step-2', outside), 'step-2')),
      await done(fixOverflow(setBoxLimit(boxed(), 'step-2', outside), 'step-2')),
    ]
    expect(b.exited).toEqual(a.exited)
    expect(b.steps['step-2.step-1']).toEqual(a.steps['step-2'])
    expect(a.steps['step-2'].diverted.p50).toBeGreaterThan(0)
  })

  it('another choice takes away the purple dot with its lines, but not a way out that was never connected', () => {
    const fixed = fixOverflow(setBoxLimit(boxed(), 'step-2', outside), 'step-2')
    for (const limit of [NEW_WORK_LIMIT, undefined]) {
      const w = setBoxLimit(fixed, 'step-2', limit)
      expect(dots(w)).toEqual(['igo', 'nigo'])
      expect(w.connections.some((c) => c.fromPort === 'overflow')).toBe(false)
      expect(problems(w)).toEqual([])
    }
    const spare = inside(boxed(), (m) => addWayOut(m, 'overflow', { x: 0, y: 0 }).workflow)
    expect(dots(setBoxLimit(spare, 'step-2', NEW_WORK_LIMIT))).toContain('overflow')
    // That way out is used, and not a second one.
    expect(openMap(setBoxLimit(spare, 'step-2', outside), 'step-2').nodes).toHaveLength(openMap(spare, 'step-2').nodes.length)
  })

  it('leaves a vendor inside alone', () => {
    const w = inside(boxed(), (m) => fixOverflow(setNewWorkLimit(m, 'step-2.step-1', outside), 'step-2.step-1'))
    expect(overflowProblem(w, 'step-2')).toBeNull()
    const more = setBoxLimit(w, 'step-2', { ...outside, perPerson: 3 })
    expect(dots(more)).toEqual(['igo', 'nigo'])
    expect(fixOverflow(more, 'step-2')).toEqual(more)
    expect(problems(more)).toEqual([])
  })

  it('fixes a limit that was set inside and never connected', () => {
    const w = inside(boxed(), (m) => setNewWorkLimit(m, 'step-2.step-1', { ...outside, costPerItem: NaN }))
    expect(overflowProblem(w, 'step-2')).toMatch(/inside the sub-process the purple dot of “Claim Work” isn’t connected/)
    const fixed = fixOverflow(w, 'step-2')
    expect(problems(fixed)).toEqual([])
    expect(paramsOf(firstStepInside(box(fixed))).newWorkLimit!.costPerItem).toBe(50)
  })

  it('has no limit to set while the way in leads to no step of our own', () => {
    const w = inside(boxed(), (m) => removeConnections(m, m.connections.filter((c) => c.fromNode === 'step-2.in').map((c) => c.id)))
    expect(firstStepInside(box(w))).toBeUndefined()
    expect(setBoxLimit(w, 'step-2', outside)).toBe(w)
    expect(fixOverflow(w, 'step-2')).toBe(w)
  })
})
