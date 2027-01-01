/**
 * SIM-117 (REQ-049): the "Limit new work" setting on a step, from the map to the results:
 * the purple dot, the warning and its fix, saving, and what the results say.
 */
import { describe, it, expect } from 'vitest'
import { toFlowElements } from '../src/canvas/flow-elements'
import { fixOverflow, sendExtraOutside, setNewWorkLimit } from '../src/canvas/overflow'
import { addNode, connect, emptyWorkflow, joinExits, splitStep, stepSplits, updateNode } from '../src/canvas/workflow-edit'
import { parseProject, serializeProject } from '../src/project/project-file'
import { emptyProject, withCurrentWorkflow } from '../src/project/project'
import { buildResultsView, type ResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { useWorkflowStore } from '../src/store/workflowStore'
import type { NewWorkLimit, Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { NEW_WORK_LIMIT, newWorkLimitIssues, overflowProblem, stepLimit } from '../src/utils/new-work-limit'
import { reopen } from './fixtures/reopen'

const add = (w: Workflow, from: string, port: string, to: string): Workflow => {
  const r = connect(w, from, port, to, 'claims')
  if (!r.ok) throw new Error(r.reason)
  return r.workflow
}

/** 30 items a day into Intake, then Review with 5 people: 50 a week at 2 each a day. */
function map(limit?: NewWorkLimit): Workflow {
  let w = emptyWorkflow({ granularity: 'day', speed: 1, runDuration: 28, startDate: '2027-01-04', shrinkagePercent: 10 })
  for (const [type, x] of [['input', 0], ['processor', 200], ['processor', 400], ['endpoint', 600]] as const) w = addNode(w, type, { x, y: 0 }).workflow
  w = updateNode(w, 'input-1', { params: { demandRate: 30 } })
  w = updateNode(w, 'step-1', { label: 'Intake', params: { staffCount: 3 } })
  w = updateNode(w, 'step-2', { label: 'Review', params: { staffCount: 5 } })
  w = add(add(add(w, 'input-1', 'claims', 'step-1'), 'step-1', 'igo', 'step-2'), 'step-2', 'igo', 'end-1')
  return limit ? setNewWorkLimit(w, 'step-2', limit) : w
}
const withChoice = (whenFull: NewWorkLimit['whenFull']): Workflow => map({ ...NEW_WORK_LIMIT, whenFull })

async function results(w: Workflow): Promise<Extract<ResultsView, { kind: 'done' }>> {
  const view = buildResultsView(await runWorkflow(w, { replications: 5 }, inThreadExecutor))
  if (view.kind !== 'done') throw new Error(view.errors.join('; '))
  return view
}

describe('limit on new work: the map', () => {
  it('is off by default, and then the engine gets no limit', () => {
    expect(compileWorkflow(map()).model!.steps.every((s) => s.intakeLimit === undefined)).toBe(true)
    expect(compileWorkflow(map()).limits).toEqual({})
  })

  it('becomes one limit for everyone on the step', () => {
    const c = compileWorkflow(withChoice('hold'))
    expect(c.errors).toEqual([])
    expect(c.model!.steps[1].intakeLimit).toEqual({ count: 10, per: 'day', whenFull: 'hold', dayStart: 540 })
    expect(stepLimit({ perPerson: 0.29 }, 100)).toBe(29)
    expect(stepLimit({ perPerson: 1.5 }, 3)).toBe(4)
  })

  it('has a purple dot only when extra work is sent outside', () => {
    const dot = (w: Workflow): unknown => toFlowElements(w).nodes.find((n) => n.id === 'step-2')!.data.overflow ?? false
    expect([map(), withChoice('hold'), withChoice('shareOut'), withChoice('sendOutside')].map(dot)).toEqual([false, false, false, true])
    expect(connect(withChoice('hold'), 'step-2', 'overflow', 'end-1', 'claims').ok).toBe(false)
    expect(connect(withChoice('sendOutside'), 'step-2', 'overflow', 'end-1', 'claims').ok).toBe(true)
  })

  it('leaves the other exits alone', () => {
    const fixed = fixOverflow(withChoice('sendOutside'), 'step-2')
    expect(stepSplits(fixed, 'step-2')).toBe(false)
    const joined = joinExits(splitStep(fixed, 'step-2'), 'step-2')
    expect(joined.connections).toEqual(fixed.connections)
  })

  it('drops the purple line when another choice is made', () => {
    const fixed = fixOverflow(withChoice('sendOutside'), 'step-2')
    const held = setNewWorkLimit(fixed, 'step-2', NEW_WORK_LIMIT)
    expect(held.connections.some((c) => c.fromPort === 'overflow')).toBe(false)
    expect(compileWorkflow(held).errors).toEqual([])
  })

  it('says which numbers are missing', () => {
    expect(newWorkLimitIssues({ ...NEW_WORK_LIMIT, perPerson: NaN }, 5)).toHaveLength(1)
    expect(newWorkLimitIssues({ ...NEW_WORK_LIMIT, perPerson: 0.1 }, 5)).toHaveLength(1)
    expect(newWorkLimitIssues({ ...NEW_WORK_LIMIT, whenFull: 'sendOutside', costPerItem: NaN }, 5)).toHaveLength(1)
    expect(newWorkLimitIssues({ ...NEW_WORK_LIMIT, costPerItem: NaN }, 5)).toEqual([])
    expect(compileWorkflow(map({ ...NEW_WORK_LIMIT, perPerson: NaN })).model).toBeNull()
  })

  it('is saved with the project, empty boxes included', () => {
    const w = fixOverflow(withChoice('sendOutside'), 'step-2')
    expect(reopen(w)).toEqual(w)
    const text = serializeProject(withCurrentWorkflow(emptyProject(w.settings), w))
    expect(() => parseProject(text.replace('"sendOutside"', '"burn"'))).toThrow(/newWorkLimit needs whenFull/)
    expect(() => parseProject(text.replace('"per": "day"', '"per": "month"'))).toThrow(/newWorkLimit needs per/)
    expect(() => parseProject(text.replace('"outside": true', '"outside": "yes"'))).toThrow(/needs outside/)
  })
})

describe('limit on new work: warning and fix', () => {
  it('warns that there is no vendor step, and blocks the run with a fix', async () => {
    const w = withChoice('sendOutside')
    expect(overflowProblem(w, 'step-2')).toMatch(/there’s no vendor step/)
    const view = buildResultsView(await runWorkflow(w, {}, inThreadExecutor))
    expect(view).toMatchObject({ kind: 'invalid', fixes: ['step-2'] })
    expect(view.kind === 'invalid' && view.errors[0]).toMatch(/Review.*no vendor step/)
  })

  it('one fix adds a vendor, connects both ends, and the map runs', () => {
    const fixed = fixOverflow(withChoice('sendOutside'), 'step-2')
    expect(fixed.nodes[fixed.nodes.length - 1]).toMatchObject({ id: 'outside-1', type: 'processor', label: 'Vendor', params: { outside: true } })
    expect(fixed.connections.slice(-2)).toMatchObject([
      { fromNode: 'step-2', fromPort: 'overflow', toNode: 'outside-1' },
      { fromNode: 'outside-1', fromPort: 'igo', toNode: 'end-1' },
    ])
    expect(overflowProblem(fixed, 'step-2')).toBeNull()
    const c = compileWorkflow(fixed)
    expect(c.errors).toEqual([])
    expect(c.warnings).toEqual([])
    expect(c.model!.steps[1].intakeLimit).toMatchObject({ whenFull: 'divert', divertTo: 'outside-1', costPerItem: 50 })
    expect(c.model!.steps[2]).toMatchObject({ id: 'outside-1', unlimited: true })
  })

  it('uses a vendor that is already on the map, and says so', () => {
    const w = addNode(withChoice('sendOutside'), 'outside', { x: 0, y: 400 }).workflow
    expect(overflowProblem(w, 'step-2')).toMatch(/isn’t connected to “New outside step”/)
    const fixed = fixOverflow(w, 'step-2')
    expect(fixed.nodes).toHaveLength(w.nodes.length)
    expect(compileWorkflow(fixed).errors).toEqual([])
  })

  it('uses a vendor that no work reaches, also when its work goes somewhere else, and says where (SIM-142)', () => {
    const outside: NewWorkLimit = { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' }
    const vendor = (w: Workflow, label: string, x: number): { workflow: Workflow; id: string } => {
      const added = addNode(w, 'outside', { x, y: 400 })
      return { workflow: updateNode(added.workflow, added.id, { label }), id: added.id }
    }
    // Intake sends its work to Review; "Overflow" was drawn with a line to the end point.
    const far = vendor(setNewWorkLimit(map(), 'step-1', outside), 'Far away', 2000)
    const near = vendor(add(far.workflow, far.id, 'igo', 'end-1'), 'Overflow', 200)
    const w = add(near.workflow, near.id, 'igo', 'end-1')
    expect(overflowProblem(w, 'step-1')).toMatch(/isn’t connected to “Overflow”\. Its finished work goes to “.+”, not to “Review”/)
    const fixed = fixOverflow(w, 'step-1')
    expect(fixed.nodes).toHaveLength(w.nodes.length)
    expect(fixed.connections).toHaveLength(w.connections.length + 1)
    expect(fixed.connections).toContainEqual(expect.objectContaining({ fromNode: 'step-1', fromPort: 'overflow', toNode: near.id }))
    expect(compileWorkflow(fixed).errors).toEqual([])
    // One whose work goes where the step's own goes, or nowhere yet, is better than a nearer one.
    const ready = vendor(w, 'Ready', 1500)
    expect(overflowProblem(ready.workflow, 'step-1')).toMatch(/isn’t connected to “Ready”\.$/)
    // A wait on the customer is not a vendor, and neither is one that sends the work back.
    const waits = { ...w, nodes: w.nodes.map((n) => (n.type === 'processor' && n.id.startsWith('outside') ? { ...n, params: { ...n.params, waitingOn: 'customer' } } : n)) } as Workflow
    expect(fixOverflow(waits, 'step-1').nodes).toHaveLength(w.nodes.length + 1)
    const back = { ...w, connections: w.connections.map((c) => (c.fromNode.startsWith('outside') ? { ...c, toNode: 'step-1' } : c)) }
    expect(fixOverflow(back, 'step-1').nodes).toHaveLength(w.nodes.length + 1)
  })

  it('uses a vendor that no work reaches before one that another step uses (SIM-142)', () => {
    const outside: NewWorkLimit = { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' }
    let w = fixOverflow(setNewWorkLimit(map(outside), 'step-1', outside), 'step-1')
    const spare = addNode(w, 'outside', { x: 900, y: 900 })
    w = fixOverflow(spare.workflow, 'step-2')
    expect(w.nodes).toHaveLength(spare.workflow.nodes.length)
    expect(w.connections).toContainEqual(expect.objectContaining({ fromNode: 'step-2', fromPort: 'overflow', toNode: spare.id }))
  })

  it('adds a second vendor rather than one that would send the work back or past a step', () => {
    const outside: NewWorkLimit = { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' }
    for (const [first, second, target] of [['step-1', 'step-2', 'end-1'], ['step-2', 'step-1', 'step-2']]) {
      let w = setNewWorkLimit(map(outside), 'step-1', outside)
      w = fixOverflow(w, first)
      expect(overflowProblem(w, second)).toMatch(/no vendor on the map sends its work where this step does/)
      w = fixOverflow(w, second)
      expect(w.nodes.filter((n) => n.params && 'outside' in n.params).map((n) => n.label)).toEqual(['Vendor', 'Vendor 2'])
      expect(w.connections.find((c) => c.fromNode === 'outside-2')).toMatchObject({ toNode: target })
      expect(compileWorkflow(w)).toMatchObject({ errors: [], warnings: [] })
      // Taking the line away and fixing it again finds the same vendor.
      const again = fixOverflow({ ...w, connections: w.connections.filter((c) => c.fromNode !== second || c.fromPort !== 'overflow') }, second)
      expect(again.nodes).toHaveLength(w.nodes.length)
    }
  })

  it('puts the vendor where no box is', () => {
    const w = addNode(withChoice('sendOutside'), 'endpoint', { x: 460, y: 180 }).workflow
    const { position } = fixOverflow(w, 'step-2').nodes.find((n) => n.id === 'outside-1')!
    expect(position.y).toBeGreaterThanOrEqual(310)
  })

  it('one undo takes the whole fix back', () => {
    const { setWorkflow, undo } = useWorkflowStore.getState()
    const before = withChoice('sendOutside')
    setWorkflow(before, { description: 'start' })
    setWorkflow(fixOverflow(before, 'step-2'), { description: 'fix' })
    expect(useWorkflowStore.getState().workflow.nodes).toHaveLength(5)
    undo()
    expect(useWorkflowStore.getState().workflow.nodes).toEqual(before.nodes)
    expect(useWorkflowStore.getState().workflow.connections).toEqual(before.connections)
  })

  it('warns that work sent straight to an end point takes no time', () => {
    const w = add(withChoice('sendOutside'), 'step-2', 'overflow', 'end-1')
    const c = compileWorkflow(w)
    expect(c.errors).toEqual([])
    expect(c.warnings.map((x) => x.message).join()).toMatch(/straight to an end point/)
  })
})

describe('limit on new work: the results', () => {
  it('share it out: shows the work over the limit', async () => {
    const view = await results(withChoice('shareOut'))
    expect(view.limits).toMatchObject([{ label: 'Review', limit: '10 a day (2 each)', whenFull: 'Share it out anyway', extra: [{ label: 'Over the limit' }] }])
    expect(view.headline).toMatch(/Review took [\d,]+ over its limit\./)
  })

  it('hold: shows how much is held, where and for how long, and by day', async () => {
    const view = await results(withChoice('hold'))
    expect(view.limits[0].extra.map((x) => x.label)).toEqual(['Held at some point', 'Mean time held', 'Held at end, at Intake'])
    expect(view.headline).toMatch(/still held because Review was full\./)
    expect(view.caution).toMatch(/do not include time held/)
    expect(view.days.held).toEqual([{ id: 'step-2', label: 'Review' }])
    expect(view.days.rows[27].held[0]).toEqual(view.limits[0].extra[2].value)
  })

  it('hold: warns when the pile keeps growing, and says what to change', async () => {
    const view = await results(withChoice('hold'))
    expect(view.holding).toHaveLength(1)
    expect(view.holding[0]).toMatchObject({ stepId: 'step-2', title: 'Review is full, and work is piling up in front of it.' })
    expect(view.holding[0].facts).toMatch(/^Its limit is 10 new items a day \(2 for each person\)\. It let in 200 of [\d,]+, and [\d,]+ were still held at the end\.$/)
    expect(view.holding[0].advice).toMatch(/about [89] a day for each person\. The people on Review are \d+% busy/)
    expect(view.steps[1].overload).toMatchObject({ level: 'yes', text: 'Yes: its limit on new work is too low for what arrives' })
  })

  it('hold: says when the people have no time for a higher limit', async () => {
    const slow = updateNode(withChoice('hold'), 'step-2', { params: { meanHandleTime: 150 } })
    expect((await results(slow)).holding[0].advice).toMatch(/would not have time for that.*Add people, or send the extra work outside\.$/)
  })

  it('hold: does not warn when the limit keeps up, or when extra work goes elsewhere', async () => {
    const enough = await results(map({ ...NEW_WORK_LIMIT, perPerson: 12 }))
    expect(enough.holding).toEqual([])
    expect(enough.steps[1].overload.level).not.toBe('yes')
    expect((await results(withChoice('shareOut'))).holding).toEqual([])
  })

  it('sends the extra work outside with one edit, and then the warning is gone', async () => {
    const fixed = sendExtraOutside(withChoice('hold'), 'step-2')
    expect(overflowProblem(fixed, 'step-2')).toBeNull()
    expect((await results(fixed)).holding).toEqual([])
    expect(sendExtraOutside(fixed, 'gone')).toBe(fixed)
  })

  it('send outside: shows how many went and what they cost, and leaves the vendor out of the step table', async () => {
    const view = await results(fixOverflow(withChoice('sendOutside'), 'step-2'))
    const [sent, cost] = view.limits[0].extra.map((x) => Number(x.value.mid.replace(/[$,]/g, '')))
    expect(sent).toBeGreaterThan(100)
    expect(cost).toBe(50 * sent)
    expect(view.headline).toMatch(/Review sent [\d,]+ outside, at a cost of \$[\d,]+\./)
    expect(view.steps.map((s) => s.label)).toEqual(['Intake', 'Review'])
    expect(view.days.steps.map((s) => s.label)).toEqual(['Intake', 'Review'])
  })
})
