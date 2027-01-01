/**
 * SIM-53, SIM-125 (REQ-012): a role is set up once and does many steps. Its people count once,
 * can start at different times, and take the oldest item unless some steps go first.
 */
import { describe, it, expect } from 'vitest'
import { joinNearest, neck, pad } from '../src/canvas/role-shape'
import { toFlowElements } from '../src/canvas/flow-elements'
import { turnIntoSubProcess } from '../src/canvas/sub-process-edit'
import { addNode, connect, removeNodes, updateNode } from '../src/canvas/workflow-edit'
import { emptyProject, currentWorkflow, withCurrentWorkflow } from '../src/project/project'
import { parseProject, serializeProject } from '../src/project/project-file'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { useWorkflowStore } from '../src/store/workflowStore'
import type { Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import {
  addGroup, addRole, goesFirst, peopleIn, removeGroup, removeRole, roleBehind, roleOf, setStepRole, stepsOfRole, updateGroup, updateRole,
} from '../src/utils/roles'
import { insideOf } from '../src/utils/sub-process'

/** Input, three steps in a row, end point. Each step has 2 people, and items take 20 minutes at each. */
function line(perDay = 60): Workflow {
  let w: Workflow = { nodes: [], connections: [], settings: { granularity: 'day', speed: 1, runDuration: 21, startDate: '2027-01-04', shrinkagePercent: 10 } }
  for (const type of ['input', 'processor', 'processor', 'processor', 'endpoint'] as const) w = addNode(w, type, { x: w.nodes.length * 300, y: 0 }).workflow
  w = updateNode(w, 'input-1', { params: { demandRate: perDay } })
  for (const id of ['step-1', 'step-2', 'step-3']) w = updateNode(w, id, { label: id, params: { staffCount: 2, meanHandleTime: 20 } })
  const ids = w.nodes.map((n) => n.id)
  for (let i = 1; i < ids.length; i++) {
    const r = connect(w, ids[i - 1], i === 1 ? 'claims' : 'igo', ids[i], 'claims')
    if (!r.ok) throw new Error(r.reason)
    w = r.workflow
  }
  return w
}
/** One role of 6 does all three steps. */
function shared(perDay?: number): Workflow {
  let w = addRole(line(perDay), 'step-1').workflow
  w = setStepRole(setStepRole(w, 'step-2', 'role-1'), 'step-3', 'role-1')
  return updateRole(updateGroup(w, w.teams![0], 0, { headcount: 6 }), 'role-1', { name: 'Adjuster' })
}
const run = async (w: Workflow) => {
  const o = await runWorkflow(w, { replications: 4 }, inThreadExecutor)
  if (o.status !== 'done') throw new Error(o.errors.map((e) => e.message).join())
  return o
}
const messages = (w: Workflow): string[] => compileWorkflow(w).errors.map((e) => e.message)

describe('a role in a run (SIM-53)', () => {
  it('made from a step gives the results that the step had with its own people', async () => {
    const w = line()
    const before = await run(w)
    const after = await run(addRole(w, 'step-2').workflow)
    const { teams, ...rest } = after.summary
    expect(rest).toEqual(before.summary)
    expect(teams!['role-1'].utilisation).toEqual(before.summary.steps['step-2'].utilisation)
  })

  it('that no step uses changes nothing', () => {
    const w = line()
    const made = setStepRole(addRole(w, 'step-2').workflow, 'step-2', undefined)
    expect(made.teams).toHaveLength(1)
    // Handle times are functions, so compare what surrounds them.
    expect(JSON.stringify(compileWorkflow(made).model)).toBe(JSON.stringify(compileWorkflow(w).model))
  })

  it('counts its people once and shares their time over its steps', async () => {
    const { summary } = await run(shared())
    const team = summary.teams!['role-1']
    const steps = Object.values(summary.steps).reduce((n, s) => n + s.utilisation.mean, 0)
    expect(steps).toBeCloseTo(team.utilisation.mean, 9)
    expect(compileWorkflow(shared()).model!.teams).toMatchObject([{ id: 'role-1', shifts: [{ headcount: 6, start: '09:00', end: '17:00' }] }])
  })

  it('turns groups into staggered shifts (SIM-125)', () => {
    let w = shared()
    w = updateGroup(w, w.teams![0], 0, { start: '08:00', end: '16:00' })
    w = addGroup(w, w.teams![0])
    w = updateGroup(w, w.teams![0], 1, { headcount: 4 })
    expect(w.teams![0]).toMatchObject({ headcount: 10, shifts: [{ start: '08:00', end: '16:00', headcount: 6 }, { start: '12:00', end: '20:00', headcount: 4 }] })
    expect(compileWorkflow(w).model!.teams![0].shifts).toMatchObject([{ start: '08:00', headcount: 6 }, { start: '12:00', end: '20:00', headcount: 4 }])
    expect(peopleIn(removeGroup(w, w.teams![0], 0).teams![0])).toBe(4)
  })

  it('reads a role without a headcount for each shift as everyone working each of them', () => {
    const w = updateRole(shared(), 'role-1', {
      headcount: 5, shifts: [{ days: ['mon'], start: '08:00', end: '12:00' }, { days: ['tue'], start: '12:00', end: '20:00' }],
    })
    expect(peopleIn(w.teams![0])).toBe(5)
    expect(compileWorkflow(w).model!.teams![0].shifts!.map((s) => s.headcount)).toEqual([5, 5])
  })

  it('gives work at the steps that go first a shorter wait', async () => {
    const w = shared(130)
    const first = (await run(updateRole(w, 'role-1', { goesFirst: ['step-1'] }))).summary.steps['step-1'].meanWait.p50
    expect(first).toBeLessThan((await run(w)).summary.steps['step-1'].meanWait.p50)
  })

  it('counts everyone in the role for a limit on new work per person', () => {
    const w = updateNode(shared(), 'step-1', { params: { newWorkLimit: { perPerson: 2, per: 'day', whenFull: 'hold', costPerItem: 0 } } })
    expect(compileWorkflow(w).limits['step-1'].count).toBe(12)
  })

  it('says once what is wrong with a role, by its name', () => {
    const w = shared()
    const wrong = updateRole(updateGroup(w, w.teams![0], 0, { headcount: NaN, days: [] }), 'role-1', { shrinkagePercent: 100 })
    expect(messages(wrong)).toEqual([
      'Role "Adjuster": "People" must be a whole number, 1 or more, at each start time.',
      'Role "Adjuster": Choose at least one working day.',
      expect.stringMatching(/^Role "Adjuster": shrinkage must be .*below 100%/),
    ])
    expect(messages({ ...w, teams: [] })).toEqual(['step-1', 'step-2', 'step-3'].map((s) => `Step "${s}": choose who's working this.`))
    expect(compileWorkflow(updateRole(w, 'role-1', { shrinkagePercent: 0 })).warnings.map((x) => x.message).join()).toMatch(/^Shrinkage of role "Adjuster" is 0%/)
  })
})

describe('results of a role', () => {
  it('has a row for the role, and says when it is short of time', async () => {
    const busy = buildResultsView(await run(shared(300)))
    if (busy.kind !== 'done') throw new Error('invalid')
    expect(busy.roles).toHaveLength(1)
    expect(busy.roles[0]).toMatchObject({ label: 'Adjuster', people: '6 people', steps: ['step-1', 'step-2', 'step-3'], overload: { level: 'yes' } })
    expect(busy.roles[0].overload.text).toMatch(/^Yes: needs [\d.,]+ h a day, has [\d.,]+ h$/)
    expect(busy.headline).toMatch(/Adjuster needs [\d.,]+ h a day, has [\d.,]+ h\./)
    expect(busy.steps[0].overload.text).toBe('Yes: not enough time left in Adjuster')
    expect(busy.assumptions).toMatch(/^Assumes Adjuster: 6 people work 8 hours a day, Mon to Fri, from 09:00, less 10% shrinkage/)

    const calm = buildResultsView(await run(shared(30)))
    if (calm.kind !== 'done') throw new Error('invalid')
    expect(calm.roles[0].overload).toEqual({ level: 'no', text: 'No', detail: '' })
    expect(buildResultsView(await run(line()))).toMatchObject({ roles: [] })
  })

  it('says whose time a shared step is a part of, and how busy the role is', async () => {
    const view = buildResultsView(await run(shared(300)))
    const own = buildResultsView(await run(line()))
    if (view.kind !== 'done' || own.kind !== 'done') throw new Error('invalid')
    expect(view.steps[0].busyOf).toBe(`of Adjuster's time (role is ${view.roles[0].utilisation.mid} busy)`)
    expect(own.steps[0].busyOf).toBeNull()
  })

  it('does not blame a role with time left for a step that only passed its backlog limit', async () => {
    const o = await run(shared(30))
    const { overload } = o.summary.steps['step-1']
    overload.runsFallingBehind = 0
    overload.runsOverloaded = o.summary.replications
    const view = buildResultsView(o)
    if (view.kind !== 'done') throw new Error('invalid')
    expect(view.roles[0].overload.level).toBe('no')
    expect(view.steps[0].overload).toMatchObject({ level: 'yes', text: 'Yes: its backlog passed the limit' })
  })
})

describe('editing roles', () => {
  it('gives the steps back their own people when the role goes', () => {
    const w = removeRole(shared(), 'role-1')
    expect(w.teams).toEqual([])
    expect(w.nodes).toEqual(line().nodes)
  })

  it('names and numbers each new role apart', () => {
    const w = addRole(addRole(line(), 'step-1').workflow, 'step-2').workflow
    expect(w.teams!.map((r) => [r.id, r.name])).toEqual([['role-1', 'New role'], ['role-2', 'New role 2']])
  })

  it('leaves steps that are gone, or no longer in the role, out of what goes first', () => {
    const w = updateRole(shared(), 'role-1', { goesFirst: ['step-2', 'step-1', 'step-3'] })
    const left = setStepRole(w, 'step-1', undefined)
    expect(goesFirst(left, left.teams![0])).toEqual(['step-2', 'step-3'])
    const model = compileWorkflow(left).model!
    expect(model.teams![0].priority).toEqual(['step-2', 'step-3'])
    expect(goesFirst(removeNodes(w, ['step-2']), w.teams![0])).toEqual(['step-1', 'step-3'])
  })

  it('keeps a step in its role, and in its place, when it becomes a sub-process', () => {
    const w = turnIntoSubProcess(updateRole(shared(), 'role-1', { goesFirst: ['step-2'] }), 'step-2')
    const inner = insideOf(w.nodes.find((n) => n.id === 'step-2')!).find((n) => n.type === 'processor')!
    expect(roleOf(w, inner)?.name).toBe('Adjuster')
    expect(goesFirst(w, w.teams![0])).toEqual([inner.id])
    expect(stepsOfRole(w, 'role-1')).toHaveLength(3)
    expect(compileWorkflow(w).errors).toEqual([])
  })

  it('can be changed from inside a sub-process, and undone', () => {
    const store = useWorkflowStore.getState()
    store.loadProject(withCurrentWorkflow(emptyProject(line().settings), turnIntoSubProcess(shared(), 'step-2')))
    store.openBox('step-2')
    const { workflow, map } = useWorkflowStore.getState()
    expect(map.teams).toBe(workflow.teams)
    store.setMap(updateNode(map, map.nodes[1].id, { label: 'Estimate' }), { description: 'Rename' })
    expect(useWorkflowStore.getState().project.teams).toBe(workflow.teams)
    store.setWorkflow(removeRole(useWorkflowStore.getState().workflow, 'role-1'), { description: 'Delete role' })
    expect(useWorkflowStore.getState()).toMatchObject({ openBoxId: 'step-2', project: { teams: [] } })
    store.undo()
    expect(useWorkflowStore.getState().map.teams).toHaveLength(1)
  })

  it('survives saving and opening', () => {
    const project = withCurrentWorkflow(emptyProject(line().settings), updateRole(shared(), 'role-1', { goesFirst: ['step-3'] }))
    expect(currentWorkflow(parseProject(serializeProject(project)))).toEqual(currentWorkflow(project))
  })
})

describe('the shape behind the steps', () => {
  it('shows a sub-process with the role that does all the work inside', () => {
    const w = turnIntoSubProcess(shared(), 'step-2')
    const box = w.nodes.find((n) => n.id === 'step-2')!
    expect(roleBehind(box)).toBe('role-1')
    const inner = insideOf(box).find((n) => n.type === 'processor')!.id
    expect(roleBehind(setStepRole(w, inner, undefined).nodes.find((n) => n.id === 'step-2')!)).toBeUndefined()
  })

  it('joins every box once, to the nearest', () => {
    const box = (x: number) => ({ x, y: 0, width: 10, height: 10 })
    expect(joinNearest([])).toEqual([])
    expect(joinNearest([box(0), box(200), box(100)])).toEqual([[box(0), box(100)], [box(100), box(200)]])
  })

  it('draws a pad that covers its whole box, and a neck that is thinner in the middle', () => {
    const points = (d: string) => d.slice(1, -1).split('L').map((p) => p.split(' ').map(Number))
    const box = { x: 0, y: 0, width: 180, height: 82 }
    for (let i = 0; i < 6; i++) {
      // No point of the outline is inside the box.
      expect(points(pad(box, i)).filter(([x, y]) => x > 0 && x < 180 && y > 0 && y < 82)).toEqual([])
    }
    const line = points(neck(box, { ...box, x: 500 }))
    const width = (at: number) => Math.abs(line[at][1] - line[line.length - 1 - at][1])
    expect(width(12)).toBeCloseTo(60, 0)
    expect(width(0)).toBeGreaterThan(100)
    expect(neck(box, box)).toBe('')
  })

  it('puts the name of the role on its steps', () => {
    const { nodes } = toFlowElements(setStepRole(shared(), 'step-3', undefined))
    expect(nodes.filter((n) => n.type === 'processor').map((n) => n.data.role)).toEqual(['Adjuster', 'Adjuster', undefined])
  })
})
