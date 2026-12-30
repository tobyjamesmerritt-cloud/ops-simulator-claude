/** SIM-141 (REQ-042, REQ-049): a purple way out that nothing leads to says how to use it, and can set it up. */
import { beforeEach, describe, expect, it } from 'vitest'
import { toFlowElements } from '../src/canvas/flow-elements'
import { fixOverflow, fixOverflowAnywhere, putWayOutToUse, setNewWorkLimit } from '../src/canvas/overflow'
import { addWayOut, turnIntoSubProcess } from '../src/canvas/sub-process-edit'
import { addNode, connect, emptyWorkflow, removeConnections, updateNode } from '../src/canvas/workflow-edit'
import { useWorkflowStore } from '../src/store/workflowStore'
import type { NewWorkLimit, Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { NEW_WORK_LIMIT, overflowProblem, unusedWayOut } from '../src/utils/new-work-limit'
import { openMap, withOpenMap } from '../src/utils/sub-process'

const line = (w: Workflow, from: string, port: string, to: string): Workflow => {
  const r = connect(w, from, port, to, 'claims')
  if (!r.ok) throw new Error(r.reason)
  return r.workflow
}
const inside = (w: Workflow, edit: (m: Workflow) => Workflow): Workflow => withOpenMap(w, edit(openMap(w, 'step-1')))
const outside: NewWorkLimit = { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' }

/** Notice -> Claim Work (a sub-process: Assess -> Close, and a purple way out nobody uses) -> Done */
function map(): Workflow {
  let w = emptyWorkflow({ granularity: 'day', speed: 1, runDuration: 20, startDate: '2027-01-04', shrinkagePercent: 10 })
  for (const [type, label] of [['input', 'Notice'], ['processor', 'Claim Work'], ['endpoint', 'Done']] as const) {
    const added = addNode(w, type, { x: 0, y: 0 })
    w = updateNode(added.workflow, added.id, { label })
  }
  w = turnIntoSubProcess(line(line(w, 'input-1', 'claims', 'step-1'), 'step-1', 'igo', 'end-1'), 'step-1')
  return inside(w, (m) => {
    let next = updateNode(m, 'step-1.step-1', { label: 'Assess' })
    const added = addNode(removeConnections(next, ['step-1.step-1.igo->step-1.out-igo.claims']), 'processor', { x: 0, y: 0 })
    next = updateNode(added.workflow, added.id, { label: 'Close' })
    next = line(line(next, 'step-1.step-1', 'igo', added.id), added.id, 'igo', 'step-1.out-igo')
    return addWayOut(next, 'overflow', { x: 0, y: 0 }).workflow
  })
}
const unusedOnMap = (w: Workflow): boolean => toFlowElements(openMap(w, 'step-1'), w).nodes.some((n) => n.data.unused)

describe('a purple way out without a line', () => {
  beforeEach(() => useWorkflowStore.getState().setWorkflow(emptyWorkflow(map().settings), { description: 'start' }))

  it('says so, and one click takes extra work all the way to a vendor', () => {
    const w = map()
    expect(unusedOnMap(w)).toBe(true)
    expect(unusedWayOut(w, 'step-1')).toMatchObject({ stepId: 'step-1.step-1', why: expect.stringMatching(/no step in here does that/) })
    const done = putWayOutToUse(w, 'step-1.step-1')
    expect(unusedOnMap(done)).toBe(false)
    expect(unusedWayOut(done, 'step-1')).toBeNull()
    expect(compileWorkflow(done)).toMatchObject({ errors: [], warnings: [], limits: { 'step-1.step-1': { perPerson: 2, whenFull: 'sendOutside' } } })
    expect(done.connections.map((c) => [c.fromNode, c.fromPort, c.toNode])).toContainEqual(['step-1', 'overflow', 'outside-1'])
  })

  it('keeps the numbers of a limit that is there', () => {
    const w = inside(map(), (m) => setNewWorkLimit(m, 'step-1.step-1', { perPerson: 7, per: 'week', whenFull: 'hold', costPerItem: 80 }))
    expect(compileWorkflow(putWayOutToUse(w, 'step-1.step-1')).limits['step-1.step-1']).toMatchObject({ perPerson: 7, per: 'week', costPerItem: 80 })
  })

  it('points at a later step that already sends work outside', () => {
    const w = inside(map(), (m) => setNewWorkLimit(m, 'step-1.step-2', outside))
    expect(unusedWayOut(w, 'step-1')).toMatchObject({ stepId: 'step-1.step-2', why: expect.stringMatching(/“Close” sends extra work outside/) })
    expect(overflowProblem(openMap(w, 'step-1'), 'step-1.step-2')).toMatch(/isn’t connected to the way out/)
    const fixed = fixOverflowAnywhere(w, 'step-1.step-2')
    expect(compileWorkflow(fixed)).toMatchObject({ errors: [], warnings: [] })
    expect(openMap(fixed, 'step-1').nodes).toHaveLength(openMap(w, 'step-1').nodes.length)
  })

  it('says it can be deleted when extra work goes to a vendor inside', () => {
    const vendorFirst = inside(map(), (m) => {
      const without = { ...m, nodes: m.nodes.filter((n) => n.id !== 'step-1.out-overflow') }
      return addWayOut(fixOverflow(setNewWorkLimit(without, 'step-1.step-1', outside), 'step-1.step-1'), 'overflow', { x: 0, y: 0 }).workflow
    })
    const unused = unusedWayOut(vendorFirst, 'step-1')!
    expect(unused.why).toMatch(/you can delete this/)
    expect(unused.stepId).toBeUndefined()
  })

  it('asks for a first step when there is none', () => {
    const w = inside(map(), (m) => removeConnections(m, ['step-1.in.claims->step-1.step-1.claims']))
    expect(unusedWayOut(w, 'step-1')).toEqual({ why: expect.stringMatching(/First draw a line from the way in/) })
  })

  it('one undo takes it all back', () => {
    const { setWorkflow, undo } = useWorkflowStore.getState()
    const w = map()
    setWorkflow(w, { description: 'map' })
    setWorkflow(putWayOutToUse(w, 'step-1.step-1'), { description: 'set up', map: 'step-1' })
    undo()
    expect(useWorkflowStore.getState().workflow.nodes).toEqual(w.nodes)
    expect(useWorkflowStore.getState().workflow.connections).toEqual(w.connections)
    expect(useWorkflowStore.getState().openBoxId).toBe('step-1')
  })
})
