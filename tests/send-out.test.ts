/**
 * SIM-65 and SIM-137 (REQ-046): "Send work outside" on a step, from the map to the results: the
 * purple dot, an unconnected vendor, a vendor that isn't ready for calls, saving, and what a run says.
 */
import { describe, expect, it } from 'vitest'
import { toFlowElements } from '../src/canvas/flow-elements'
import { canSendTo, fixOverflowAnywhere, sendWorkTo, setBoxSendOut, setNewWorkLimit, setSendOut } from '../src/canvas/overflow'
import { turnIntoSubProcess } from '../src/canvas/sub-process-edit'
import { addNode, connect, emptyWorkflow, updateNode } from '../src/canvas/workflow-edit'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import type { SendOut, Workflow, WorkflowNode } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { NEW_WORK_LIMIT, overflowProblem, paramsOf } from '../src/utils/new-work-limit'
import { unreachedSteps } from '../src/utils/reach'
import { SEND_OUT, vendorOf, vendorProblem } from '../src/utils/send-out'
import { allNodes } from '../src/utils/sub-process'
import { AROUND_THE_CLOCK } from '../src/utils/working-hours'
import { removeWorkType } from '../src/utils/work-types'
import { reopen } from './fixtures/reopen'

const line = (w: Workflow, from: string, port: string, to: string): Workflow => {
  const r = connect(w, from, port, to, 'claims')
  if (!r.ok) throw new Error(r.reason)
  return r.workflow
}
const node = (w: Workflow, id: string): WorkflowNode => allNodes(w.nodes).find((n) => n.id === id)!
const CALL = { type: 'exponential', mean: 45 } as const
const calls = { id: 'group-2', name: 'Calls' }

/** Phone, 10 an hour -> FNOL intake (8 people, calls of 45 min) -> Claim work -> Done, and a vendor without lines. */
function map(vendor = true): Workflow {
  let w = emptyWorkflow({ granularity: 'day', speed: 1, runDuration: 14, startDate: '2027-01-04', shrinkagePercent: 10 })
  for (const [type, label, x] of [['input', 'Phone', 0], ['processor', 'FNOL intake', 300], ['processor', 'Claim work', 600], ['endpoint', 'Done', 900]] as const) {
    const added = addNode(w, type, { x, y: 0 })
    w = updateNode(added.workflow, added.id, { label })
  }
  w = updateNode(w, 'input-1', { params: { demandRate: 10, demandUnit: 'hour' } })
  w = updateNode(w, 'step-1', { params: { staffCount: 8, handleTimeCurve: CALL, meanHandleTime: 45 } })
  w = updateNode(w, 'step-2', { params: { staffCount: 60 } })
  w = line(line(line(w, 'input-1', 'claims', 'step-1'), 'step-1', 'igo', 'step-2'), 'step-2', 'igo', 'end-1')
  if (!vendor) return w
  const added = addNode(w, 'outside', { x: 320, y: 250 })
  return updateNode(added.workflow, added.id, { label: 'FNOL Overflow' })
}
const VENDOR = 'outside-1'

/** The same with calls that become claims at the intake, and inquiries that don't. */
function withGroups(w: Workflow): Workflow {
  const type = (id: string, sharePercent: number, groupId: string) => ({ id, name: id, sharePercent, touches: 3, touchTime: { type: 'exponential', mean: 60 } as const, groupId })
  const grouped: Workflow = {
    ...w,
    workTypes: [type('collision', 100, 'group-1'), type('fnol', 70, calls.id), type('inquiry', 30, calls.id)],
    workTypeGroups: [{ id: 'group-1', name: 'Claims' }, calls],
  }
  return updateNode(updateNode(grouped, 'input-1', { params: { groupId: calls.id } }), 'step-1', {
    params: { creates: { groupId: 'group-1', except: ['inquiry'], endId: '' }, timeByType: { inquiry: 'touch' } },
  })
}

/** Boxes with a warning. The touches of these made-up work types are not looked at here. */
const aboutTheMap = (w: Workflow): string[] => compileWorkflow(w).warnings.map((x) => x.id).filter((id) => id !== '')

describe('sending work outside: the map', () => {
  it('is off by default, and has a purple dot once a reason is on', () => {
    const dot = (s?: SendOut): unknown => toFlowElements(setSendOut(map(), 'step-1', s)).nodes.find((n) => n.id === 'step-1')!.data.overflow ?? false
    expect([undefined, { ...SEND_OUT, afterHours: false, longestWait: undefined }, { ...SEND_OUT, longestWait: undefined }, { ...SEND_OUT, afterHours: false }].map(dot)).toEqual([false, false, true, true])
    expect(compileWorkflow(map(false)).model!.steps.every((s) => s.sendAway === undefined)).toBe(true)
  })

  it('says on the box what goes outside, and when', () => {
    const text = (s: SendOut): unknown => toFlowElements(setSendOut(map(), 'step-1', s)).nodes.find((n) => n.id === 'step-1')!.data.sendOut
    expect(text(SEND_OUT)).toBe('after hours or after 3 min')
    expect(text({ ...SEND_OUT, afterHours: false, byType: { a: 3, b: 'never' } })).toBe('after 3 min')
    expect(text({ ...SEND_OUT, byType: { a: 10 } })).toBe('after hours or after a wait')
  })

  it('keeps the purple line while either setting needs it', () => {
    let w = fixOverflowAnywhere(setSendOut(map(false), 'step-1', SEND_OUT), 'step-1')
    w = setNewWorkLimit(w, 'step-1', { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' })
    const purple = (x: Workflow): number => x.connections.filter((c) => c.fromPort === 'overflow').length
    expect(purple(setSendOut(w, 'step-1', undefined))).toBe(1)
    expect(purple(setNewWorkLimit(w, 'step-1', undefined))).toBe(1)
    expect(purple(setSendOut(setNewWorkLimit(w, 'step-1', undefined), 'step-1', undefined))).toBe(0)
  })
})

describe('a vendor that nothing leads to', () => {
  it('is put to use from the vendor itself, with one click', () => {
    const w = withGroups(map())
    expect([...unreachedSteps(w)]).toEqual([VENDOR])
    expect(canSendTo(w, VENDOR).map((n) => n.id)).toEqual(['step-1', 'step-2'])
    const ready = sendWorkTo(w, null, 'step-1', VENDOR)
    expect([...unreachedSteps(ready)]).toEqual([])
    expect(paramsOf(node(ready, 'step-1')).sendOut).toEqual(SEND_OUT)
    // The vendor works on calls now: the same time as here, and its calls become claims too.
    expect(paramsOf(node(ready, VENDOR))).toMatchObject({
      handleTimeCurve: CALL, meanHandleTime: 45, creates: { groupId: 'group-1', except: ['inquiry'] },
      timeByType: { inquiry: { type: 'exponential', mean: 20 } },
    })
    expect(ready.connections.filter((c) => c.fromNode === VENDOR).map((c) => c.toNode)).toEqual(['step-2'])
    expect(compileWorkflow(ready).errors).toEqual([])
    expect(aboutTheMap(ready)).toEqual([])
    expect(reopen(ready)).toEqual(ready)
  })

  it('keeps settings that are already there, and moves the purple line', () => {
    const own = { ...SEND_OUT, afterHours: false, longestWait: 7 }
    const first = fixOverflowAnywhere(setSendOut(map(false), 'step-1', own), 'step-1')
    const second = addNode(first, 'outside', { x: 0, y: 600 })
    const w = sendWorkTo(second.workflow, null, 'step-1', second.id)
    expect(paramsOf(node(w, 'step-1')).sendOut).toEqual(own)
    expect(vendorOf(w, 'step-1')!.id).toBe(second.id)
  })
})

describe('a step without a vendor that is ready', () => {
  it('stops the run with the fix, which adds a vendor with the time of the step', () => {
    const w = setSendOut(map(false), 'step-1', { ...SEND_OUT, costPerItem: NaN })
    expect(compileWorkflow(w).errors.find((e) => e.fixOverflow)).toMatchObject({ id: 'step-1' })
    const fixed = fixOverflowAnywhere(w, 'step-1')
    expect(compileWorkflow(fixed)).toMatchObject({ errors: [], warnings: [] })
    expect(paramsOf(node(fixed, 'step-1')).sendOut!.costPerItem).toBe(50)
    expect(paramsOf(vendorOf(fixed, 'step-1')).meanHandleTime).toBe(45)
  })

  it('warns when the vendor still has the days it starts with, or loses the claims', () => {
    let w = setSendOut(withGroups(map()), 'step-1', SEND_OUT)
    w = line(line(w, 'step-1', 'overflow', VENDOR), VENDOR, 'igo', 'step-2')
    const problem = vendorProblem(w, 'step-1')!
    expect(problem.why).toMatch(/typically 5 days away.*creates Claims/)
    expect(toFlowElements(w).nodes.find((n) => n.id === 'step-1')!.data.vendorProblem).toBe(true)
    expect(aboutTheMap(w)).toEqual([VENDOR])
    // A time somebody chose is theirs.
    const own = updateNode(w, VENDOR, { params: { handleTimeCurve: { type: 'constant', value: 9000 }, creates: { groupId: 'group-1', except: [], endId: '' } } })
    expect(vendorProblem(own, 'step-1')).toBeNull()
  })

  it('leaves the time of a vendor for claims alone', () => {
    const w = fixOverflowAnywhere(setNewWorkLimit(map(false), 'step-1', { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' }), 'step-1')
    expect(vendorProblem(w, 'step-1')).toBeNull()
    expect(paramsOf(vendorOf(w, 'step-1')).meanHandleTime).toBeGreaterThan(1440)
  })
})

describe('inside a sub-process', () => {
  it('works from the box and from the step inside, all the way to a vendor on the main map', () => {
    const boxed = turnIntoSubProcess(map(false), 'step-1')
    const inner = 'step-1.step-1'
    const fromBox = fixOverflowAnywhere(setBoxSendOut(boxed, 'step-1', SEND_OUT), 'step-1')
    expect(paramsOf(node(fromBox, inner)).sendOut).toEqual(SEND_OUT)
    expect(overflowProblem(fromBox, 'step-1')).toBeNull()
    expect(paramsOf(vendorOf(fromBox, inner)).meanHandleTime).toBe(45)
    expect(compileWorkflow(fromBox)).toMatchObject({ errors: [], warnings: [], sendOut: { [inner]: { to: VENDOR } } })
    const vendorFirst = sendWorkTo(turnIntoSubProcess(map(), 'step-1'), null, 'step-1', VENDOR)
    expect(compileWorkflow(vendorFirst)).toMatchObject({ errors: [], warnings: [], sendOut: { [inner]: { to: VENDOR } } })
    const off = setBoxSendOut(fromBox, 'step-1', undefined)
    expect(node(off, 'step-1').inside!.nodes.map((n) => n.type)).not.toContain('overflow')
    expect(compileWorkflow(off).errors).toEqual([])
  })
})

describe('what the engine gets', () => {
  const ready = (s: SendOut): Workflow => sendWorkTo(setSendOut(withGroups(map()), 'step-1', s), null, 'step-1', VENDOR)
  const step = (w: Workflow) => compileWorkflow(w).model!.steps.find((x) => x.id === 'step-1')!

  it('opening hours are the hours people are on duty', () => {
    const s = step(ready(SEND_OUT)).sendAway!
    expect(s.openHours).toEqual([{ name: 'Hours 1', days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '09:00', end: '17:00' }])
    expect(s.afterWait!({ next: () => 0.5 } as never)).toBe(3)
    expect(s).toMatchObject({ routes: [{ to: VENDOR, share: 100 }], costPerItem: 50 })
  })

  it('has its own wait for a type, or none at all', () => {
    const s = step(ready({ ...SEND_OUT, longestWait: undefined, afterHours: false, byType: { fnol: 5, inquiry: 'never' } }))
    expect(s.sendAway).toBeUndefined()
    expect(s.byType!.fnol.sendAway!.afterWait!({ next: () => 0.5 } as never)).toBe(5)
    expect(s.byType!.inquiry.sendAway).toBeNull()
  })

  it('says so when nobody is ever off duty, and refuses numbers that are missing', () => {
    const w = updateNode(ready(SEND_OUT), 'step-1', { params: { workingHours: AROUND_THE_CLOCK } })
    expect(compileWorkflow(w).warnings.map((x) => x.message).join()).toContain('around the clock')
    expect(step(w).sendAway!.openHours).toBeUndefined()
    const bad = compileWorkflow(ready({ ...SEND_OUT, longestWait: NaN, byType: { fnol: -1 } })).errors.map((e) => e.message)
    expect(bad).toHaveLength(2)
    expect(bad[1]).toContain('of "fnol"')
  })

  it('forgets a work type that is removed', () => {
    const w = removeWorkType(ready({ ...SEND_OUT, byType: { fnol: 5, inquiry: 'never' } }), 'inquiry')
    expect(paramsOf(node(w, 'step-1')).sendOut!.byType).toEqual({ fnol: 5 })
  })
})

describe('results', () => {
  it('count what went outside, why, and the cost, and every call that should becomes a claim', async () => {
    const w = sendWorkTo(withGroups(map()), null, 'step-1', VENDOR)
    const outcome = await runWorkflow(w, { replications: 5 }, inThreadExecutor)
    const view = buildResultsView(outcome)
    if (view.kind !== 'done' || outcome.status !== 'done') throw new Error('no run')
    const s = outcome.summary.steps['step-1']
    // Open 40 of the 168 hours, with calls around the clock.
    expect(s.sentWhenClosed!.mean / outcome.summary.arrived.mean).toBeCloseTo(128 / 168, 1)
    expect(s.leftAfterWait!.mean).toBeGreaterThan(10)
    expect(view.sentOut).toMatchObject([{ label: 'FNOL intake', to: 'FNOL Overflow' }])
    expect(view.headline).toMatch(/FNOL intake sent work to FNOL Overflow: [\d,]+ after hours and [\d,]+ after waiting too long, at a cost of \$/)
    // About 70% of the calls create a claim, wherever they are answered.
    const claims = outcome.summary.steps['step-2'].arrived.mean / outcome.summary.arrived.mean
    expect(claims).toBeGreaterThan(0.66)
    expect(claims).toBeLessThan(0.74)
  })
})
