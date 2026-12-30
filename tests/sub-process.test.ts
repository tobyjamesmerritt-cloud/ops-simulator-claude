/** SIM-129 (REQ-036): a step that is a sub-process, with a map of its own one level deep. */
import { beforeEach, describe, expect, it } from 'vitest'
import { toFlowElements } from '../src/canvas/flow-elements'
import { fixOverflow, setNewWorkLimit } from '../src/canvas/overflow'
import { addFromPalette, choicesFor } from '../src/canvas/palette-choices'
import { addSubProcess, canHoldSteps, turnIntoSubProcess } from '../src/canvas/sub-process-edit'
import { addNode, connect, emptyWorkflow, moveNode, removeConnections, removeNodes, splitStep, updateNode } from '../src/canvas/workflow-edit'
import { emptyProject, withCurrentWorkflow } from '../src/project/project'
import { parseProject, projectNotices, serializeProject } from '../src/project/project-file'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { useWorkflowStore } from '../src/store/workflowStore'
import type { Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { NEW_WORK_LIMIT } from '../src/utils/new-work-limit'
import { flattenSubProcesses, openMap, withOpenMap } from '../src/utils/sub-process'
import { subProcessTimes } from '../src/utils/sub-process-times'
import { removeWorkType } from '../src/utils/work-types'
import { reopen } from './fixtures/reopen'

const line = (w: Workflow, from: string, port: string, to: string): Workflow => {
  const r = connect(w, from, port, to, 'claims')
  if (!r.ok) throw new Error(r.reason)
  return r.workflow
}
const constant = (value: number) => ({ handleTimeCurve: { type: 'constant', value }, meanHandleTime: value })

/** Notice -> Claim Work, which splits: green to Done, amber back to Intake, red to Escalations. */
function map(): Workflow {
  let w = emptyWorkflow({ granularity: 'day', speed: 1, runDuration: 20, startDate: '2027-01-04' })
  for (const [type, label] of [['input', 'Notice'], ['processor', 'Intake'], ['processor', 'Claim Work'], ['processor', 'Escalations'], ['endpoint', 'Done']] as const) {
    const added = addNode(w, type, { x: 0, y: 0 })
    w = updateNode(added.workflow, added.id, { label, ...(type === 'processor' && { params: { staffCount: 4 } }) })
  }
  w = splitStep(w, 'step-2')
  for (const [from, port, to] of [
    ['input-1', 'claims', 'step-1'], ['step-1', 'igo', 'step-2'], ['step-2', 'igo', 'end-1'],
    ['step-2', 'nigo', 'step-1'], ['step-2', 'escalate', 'step-3'], ['step-3', 'igo', 'end-1'],
  ]) w = line(w, from, port, to)
  return w
}
const converted = (): Workflow => turnIntoSubProcess(map(), 'step-2')
/** Edits the inside of Claim Work. */
const inside = (w: Workflow, edit: (m: Workflow) => Workflow): Workflow => withOpenMap(w, edit(openMap(w, 'step-2')))
const run = async (w: Workflow) => {
  const outcome = await runWorkflow(w, { replications: 4 }, inThreadExecutor)
  if (outcome.status !== 'done') throw new Error(outcome.errors.map((e) => e.message).join('; '))
  return outcome
}
const errors = (w: Workflow): string[] => compileWorkflow(w).errors.map((e) => e.message)

describe('turning a step into a sub-process', () => {
  it('keeps the box, its lines and its place, and moves the settings inside', () => {
    const before = map()
    const after = turnIntoSubProcess(before, 'step-2')
    expect(after.connections).toEqual(before.connections)
    const box = after.nodes.find((n) => n.id === 'step-2')!
    expect(box).toMatchObject({ label: 'Claim Work', position: { x: 0, y: 0 } })
    expect(box.params).toBeUndefined()
    expect(box.inside!.nodes.map((n) => n.type)).toEqual(['wayin', 'processor', 'wayout', 'wayout', 'wayout'])
    expect(box.inside!.nodes[1].params).toEqual(before.nodes.find((n) => n.id === 'step-2')!.params)
  })

  it('gives exactly the same run as the step did, rework included', async () => {
    const [a, b] = [await run(map()), await run(converted())]
    const { 'step-2': old, ...rest } = a.summary.steps
    const { 'step-2.step-1': now, ...others } = b.summary.steps
    expect(now).toEqual(old)
    expect(others).toEqual(rest)
    expect({ ...b.summary, steps: null }).toEqual({ ...a.summary, steps: null })
    expect(a.summary.meanReworkPerItem.p50).toBeGreaterThan(0)
  })

  it('has one way out for a step with one exit, and works for a step that sends work outside', async () => {
    const plain = turnIntoSubProcess(map(), 'step-3')
    expect(plain.nodes.find((n) => n.id === 'step-3')!.inside!.nodes).toHaveLength(3)

    const limited = fixOverflow(setNewWorkLimit(map(), 'step-2', { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' }), 'step-2')
    const [a, b] = [await run(limited), await run(turnIntoSubProcess(limited, 'step-2'))]
    expect(a.summary.steps['step-2'].diverted.p50).toBeGreaterThan(0)
    expect(b.summary.steps['step-2.step-1'].diverted).toEqual(a.summary.steps['step-2'].diverted)
  })

  it('goes one level deep, and only for our own steps', () => {
    const w = converted()
    const m = openMap(w, 'step-2')
    expect(canHoldSteps(m, m.nodes[1])).toBe(false)
    expect(turnIntoSubProcess(w, 'step-2')).toBe(w)
    expect(choicesFor(m).map((c) => c.type)).toEqual(['processor', 'outside', 'out-overflow'])
    const outside = addNode(map(), 'outside', { x: 0, y: 0 })
    expect(canHoldSteps(outside.workflow, outside.workflow.nodes.slice(-1)[0])).toBe(false)
  })

  it('takes "closed at step" along to the step inside', () => {
    const closed = { sharePercent: 10, touchTime: { type: 'constant', value: 5 } as const, stepId: 'step-2', endId: 'end-1' }
    const w = turnIntoSubProcess({ ...map(), closedWithoutPayment: closed }, 'step-2')
    expect(w.closedWithoutPayment!.stepId).toBe('step-2.step-1')
    expect(errors(w)).toEqual([])
    expect(removeNodes(w, ['step-2']).closedWithoutPayment!.stepId).toBe('')
  })
})

describe('the inside', () => {
  /** Claim Work becomes: review 20 min -> repair shop 6 days -> 1 in 4 back to review -> settle 25 min. */
  const claim = (): Workflow => inside(converted(), (m) => {
    m = updateNode(m, 'step-2.step-1', { label: 'Review', params: { ...constant(20), igoRate: 1, nigoRate: 0, escalationRate: 0 } })
    m = removeConnections(m, m.connections.filter((c) => c.fromNode === 'step-2.step-1').map((c) => c.id))
    const shop = addNode(m, 'outside', { x: 0, y: 0 })
    const settle = addNode(shop.workflow, 'processor', { x: 0, y: 0 })
    m = updateNode(settle.workflow, shop.id, { label: 'Shop', params: { ...constant(6 * 1440), igoRate: 0.75, nigoRate: 0.25 } })
    m = updateNode(m, settle.id, { label: 'Settle', params: constant(25) })
    m = line(m, 'step-2.step-1', 'igo', shop.id)
    m = line(m, shop.id, 'igo', settle.id)
    m = line(m, shop.id, 'nigo', 'step-2.step-1')
    return line(m, settle.id, 'igo', 'step-2.out-igo')
  })

  it('gives new boxes ids that no other map uses', () => {
    const m = openMap(claim(), 'step-2')
    expect(m.nodes.map((n) => n.id)).toContain('step-2.outside-1')
    expect(m.nodes.map((n) => n.id)).toContain('step-2.step-2')
  })

  it('keeps work and start to finish apart, counting repeat visits', () => {
    const w = claim()
    const times = subProcessTimes(w, w.nodes.find((n) => n.id === 'step-2')!)!
    // 1 in 4 comes back each time, so 4/3 visits to review and the shop.
    expect(times.work).toBeCloseTo((4 / 3) * 20 + 25)
    expect(times.atLeast).toBeCloseTo((4 / 3) * (20 + 6 * 1440) + 25)
  })

  it('uses the time of each work type', () => {
    const curve = (value: number) => ({ type: 'constant', value }) as const
    let w: Workflow = { ...converted(), workTypes: [
      { id: 'a', name: 'A', sharePercent: 50, touches: 2, touchTime: curve(100) }, { id: 'b', name: 'B', sharePercent: 50, touches: 1, touchTime: curve(9) },
    ] }
    w = inside(w, (m) => updateNode(m, 'step-2.step-1', { params: { ...constant(10), timeByType: { a: 'touch' } } }))
    expect(subProcessTimes(w, w.nodes.find((n) => n.id === 'step-2')!)!.work).toBeCloseTo((50 + 10) / 2)
    expect(openMap(removeWorkType(w, 'a'), 'step-2').nodes[1].params!.timeByType).toEqual({})
  })

  it('shows its steps in the results under its name', async () => {
    const view = buildResultsView(await run(claim()))
    if (view.kind !== 'done') throw new Error('did not run')
    expect(view.steps.map((s) => s.label)).toEqual(['Intake', 'Claim Work › Review', 'Claim Work › Settle', 'Escalations'])
    // Nothing inside goes to amber or red any more, though both dots still have a line.
    expect(view.warnings.filter((m) => m.includes('nothing inside goes to that way out'))).toHaveLength(2)
  })

  it('takes the dot and its line away with a way out', () => {
    const w = inside(converted(), (m) => removeNodes(m, ['step-2.out-escalate', 'step-2.in']))
    expect(w.connections.some((c) => c.fromNode === 'step-2' && c.fromPort === 'escalate')).toBe(false)
    expect(openMap(w, 'step-2').nodes.some((n) => n.type === 'wayin')).toBe(true)
    expect(connect(w, 'step-2', 'escalate', 'step-3', 'claims')).toMatchObject({ ok: false })
    const back = inside(w, (m) => addFromPalette(m, 'out-escalate', { x: 0, y: 0 }).workflow)
    expect(connect(back, 'step-2', 'escalate', 'step-3', 'claims').ok).toBe(true)
  })

  it('says once, and in the words of the map, what is missing', () => {
    const noLineOut = removeConnections(converted(), ['step-2.igo->end-1.claims'])
    expect(errors(noLineOut)).toEqual(['Sub-process "Claim Work": some of its work leaves by the green dot, "In good order (IGO)", but that dot has no line. Drag a line from it to where that work goes next.'])
    const noWayIn = inside(converted(), (m) => removeConnections(m, ['step-2.in.claims->step-2.step-1.claims']))
    expect(errors(noWayIn)).toEqual(['Sub-process "Claim Work": its way in has no line. Open it and drag a line from the way in to the first step.'])
    expect(toFlowElements(noWayIn).nodes.find((n) => n.id === 'step-2')!.data.times).toBeNull()
  })

  it('leaves a map without sub-processes as it is', () => {
    const w = map()
    expect(flattenSubProcesses(w).workflow).toBe(w)
  })
})

describe('the file', () => {
  const file = (w: Workflow): string => serializeProject(withCurrentWorkflow(emptyProject(w.settings), w))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a file that is broken on purpose has no type
  type Loose = any
  /** Changes the box in a saved file, then opens it. */
  const broken = (change: (box: Loose, state: Loose) => void) => () => {
    const json = JSON.parse(file(converted()))
    change(json.currentState.nodes.find((n: Loose) => n.id === 'step-2'), json.currentState)
    return parseProject(JSON.stringify(json))
  }

  it('saves and opens a sub-process unchanged', () => {
    const w = converted()
    expect(reopen(w)).toEqual(w)
    expect(projectNotices(parseProject(file({ ...w, settings: { ...w.settings, workingHours: { days: ['mon'], start: '09:00', end: '17:00' } } })))).toEqual([])
  })

  it('refuses an inside of the wrong shape', () => {
    expect(broken((b) => { b.inside.nodes[1].inside = structuredClone(b.inside) })).toThrow('sub-process inside another one')
    expect(broken((b) => { b.inside.nodes.shift(); b.inside.connections.shift() })).toThrow('exactly one way in')
    expect(broken((b) => { b.inside.nodes[1].type = 'input' })).toThrow("can't be inside a sub-process")
    expect(broken((_b, s) => { s.nodes[0].type = 'wayin' })).toThrow("can't be on the main map")
    expect(broken((b) => { b.inside.nodes[1].id = 'step-1' })).toThrow('from another map')
    expect(broken((b) => { b.inside.nodes[3].params.port = 'igo' })).toThrow('repeats the way out')
    expect(broken((b) => { b.inside = 5 })).toThrow('must be an object')
    expect(broken((b) => { b.inside.nodes.pop(); b.inside.connections.pop() })).toThrow('has no such way out')
  })
})

describe('moving between the maps', () => {
  const store = useWorkflowStore
  beforeEach(() => store.getState().loadProject(withCurrentWorkflow(emptyProject(map().settings), converted())))

  it('edits the map on screen, and undo goes back to where the edit was made', () => {
    const { openBox, setMap, undo, redo } = store.getState()
    openBox('step-2')
    expect(store.getState().map.nodes).toHaveLength(5)
    setMap(moveNode(store.getState().map, 'step-2.step-1', { x: 5, y: 6 }), { description: 'Move' })
    expect(openMap(store.getState().workflow, 'step-2').nodes[1].position).toEqual({ x: 5, y: 6 })
    openBox(null)
    undo()
    expect(store.getState().openBoxId).toBe('step-2')
    expect(store.getState().map.nodes[1].position).not.toEqual({ x: 5, y: 6 })
    openBox(null)
    redo()
    expect(store.getState().openBoxId).toBe('step-2')
  })

  it('records nothing when an edit changes nothing', () => {
    store.getState().openBox('step-2')
    store.getState().setMap({ ...store.getState().map }, { description: 'Nothing' })
    expect(store.getState().history.done).toHaveLength(0)
  })

  it('goes to the main map when the sub-process is gone', () => {
    const { openBox, setMap, undo } = store.getState()
    const added = addSubProcess(store.getState().map, { x: 0, y: 0 })
    setMap(added.workflow, { description: 'Add' })
    openBox(added.id)
    expect(store.getState().openBoxId).toBe(added.id)
    undo()
    expect(store.getState().openBoxId).toBeNull()
    expect(store.getState().map).toBe(store.getState().workflow)
  })
})
