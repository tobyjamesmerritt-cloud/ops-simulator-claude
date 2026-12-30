/** SIM-118 (REQ-048): the people of a role split between two kinds of work, from the settings to the results. */
import { describe, it, expect } from 'vitest'
import { turnIntoSubProcess } from '../src/canvas/sub-process-edit'
import { addNode, connect, updateNode } from '../src/canvas/workflow-edit'
import { currentWorkflow, emptyProject, withCurrentWorkflow, type Team } from '../src/project/project'
import { parseProject, serializeProject } from '../src/project/project-file'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import type { Workflow } from '../src/types'
import { setShape } from '../src/utils/arrival-shape'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { addGroup, addRole, setStepRole, updateGroup, updateRole } from '../src/utils/roles'
import {
  addSplit, peopleOnDuty, roundsToNobody, setOneShare, setShare, setSplitStep, shareOutsideHours, splitColumns, splitIssue, splitSteps, updateSplit,
} from '../src/utils/split'
import { subProcessTimes } from '../src/utils/sub-process-times'
import { peopleNeeded } from '../src/utils/split-need'

/** Calls go to step-1 (10 minutes) and mail to step-2 (60 minutes). One role of 10 does both, 9 to 5, Monday to Friday. */
function office(): Workflow {
  let w: Workflow = { nodes: [], connections: [], settings: { granularity: 'day', speed: 1, runDuration: 21, startDate: '2027-01-04', shrinkagePercent: 10 } }
  for (const type of ['input', 'input', 'processor', 'processor', 'endpoint'] as const) w = addNode(w, type, { x: 0, y: 0 }).workflow
  w = updateNode(w, 'input-1', { params: { demandRate: 96 } })
  w = updateNode(w, 'input-2', { params: { demandRate: 24 } })
  w = updateNode(w, 'step-1', { label: 'Phones', params: { staffCount: 10, meanHandleTime: 10 } })
  w = updateNode(w, 'step-2', { label: 'Mail', params: { staffCount: 1, meanHandleTime: 60 } })
  for (const [from, port, to] of [['input-1', 'claims', 'step-1'], ['input-2', 'claims', 'step-2'], ['step-1', 'igo', 'end-1'], ['step-2', 'igo', 'end-1']] as const) {
    const r = connect(w, from, port, to, 'claims')
    if (!r.ok) throw new Error(r.reason)
    w = r.workflow
  }
  return setStepRole(addRole(w, 'step-1').workflow, 'step-2', 'role-1')
}
const role = (w: Workflow): Team => w.teams![0]
const split = (w = office()): Workflow => addSplit(w, role(w))
const run = async (w: Workflow) => {
  const o = await runWorkflow(w, { replications: 4 }, inThreadExecutor)
  if (o.status !== 'done') throw new Error(o.errors.map((e) => e.message).join())
  return o
}

describe('settings', () => {
  it('starts from the sketch, with the steps that go first as the first kind', () => {
    expect(role(split()).split).toMatchObject({ name: 'Calls', restName: 'Claims', steps: ['step-1'] })
    expect((role(split()).split!.percent as number[][]).map((d) => [d.length, d[9]])).toEqual([[24, 75], [24, 50], [24, 20], [24, 20], [24, 20], [24, 0], [24, 0]])
    expect(splitSteps(...((w) => [w, role(w)] as const)(split(updateRole(office(), 'role-1', { goesFirst: ['step-2'] }))))).toEqual(['step-2'])
  })

  it('changes a day, an hour, or the whole week', () => {
    const s = role(split()).split!
    expect(setShare(s, 1, null, 30)[1]).toEqual(Array(24).fill(30))
    const hour = setShare(s, 1, 9, 30)
    expect([hour[1][8], hour[1][9], hour[1][10], hour[2][9]]).toEqual([50, 30, 50, 20])
    expect(setOneShare(s, true)).toBe(40)
    expect(setOneShare({ ...s, percent: 40 }, false)).toEqual(Array(7).fill(Array(24).fill(40)))
  })

  it('needs a step on each side and shares from 0 to 100', () => {
    const w = split()
    const issue = (x: Workflow) => splitIssue(x, role(x))
    expect(issue(office())).toBeNull()
    expect(issue(w)).toBeNull()
    expect(issue(setSplitStep(w, role(w), 'step-1', false))).toBe('its split needs at least one step for Calls.')
    expect(issue(setSplitStep(w, role(w), 'step-2', true))).toBe('its split needs at least one step for Claims.')
    // A step that left the role no longer counts.
    expect(issue(setStepRole(w, 'step-1', undefined))).toBe('its split needs at least one step for Calls.')
    expect(issue(updateSplit(w, role(w), { percent: NaN }))).toBe('each share for Calls must be a number from 0 to 100.')
    expect(compileWorkflow(updateSplit(w, role(w), { percent: 120 })).errors.map((e) => e.message)).toEqual(['Role "New role": each share for Calls must be a number from 0 to 100.'])
  })
})

describe('the bars', () => {
  it('count who is on duty at each hour, also past midnight and for part of an hour', () => {
    let w = updateGroup(office(), role(office()), 0, { headcount: 6, start: '08:00', end: '16:00' })
    w = addGroup(w, role(w))
    w = updateGroup(w, role(w), 1, { headcount: 4 })
    const monday = peopleOnDuty(role(w))[0]
    expect([7, 8, 11, 12, 15, 16, 19, 20].map((h) => monday[h])).toEqual([0, 6, 6, 10, 10, 4, 4, 0])
    expect(peopleOnDuty(role(w))[5].every((n) => n === 0)).toBe(true)
    const night = peopleOnDuty({ ...role(w), shifts: [{ days: ['sun'], start: '22:30', end: '02:00', headcount: 2 }] })
    expect([night[6][22], night[6][23], night[0][0], night[0][1], night[0][2]]).toEqual([1, 2, 2, 2, 0])
  })

  it('show the people the first kind needs, by hand', () => {
    const w = split()
    // 96 a day is 4 an hour, at 10 minutes each: 40 minutes of work, and 90% of a person's time is there.
    expect(peopleNeeded(w, role(w))![2][10]).toBeCloseTo(4 * 10 / 60 / 0.9, 9)
    const curve = setShape(setShape(w, 'input-1', 'hourly', Array.from({ length: 24 }, (_, h) => (h === 10 ? 3 : h === 7 ? 1 : 0))), 'input-1', 'weekly', [2, 1, 1, 1, 1, 1, 0])
    const need = peopleNeeded(curve, role(curve))!
    // 672 a week, 2 of 7 parts on Monday, 3 of 4 of that at 10.
    expect(need[0][10]).toBeCloseTo((672 * (2 / 7) * 0.75 * 10) / 60 / 0.9, 9)
    // A quarter comes in at 7, and the 6th day of work is Saturday, when nobody is there.
    expect(shareOutsideHours(role(curve), need)).toBeCloseTo(1 - 0.75 * (6 / 7), 9)
    expect(peopleNeeded(updateNode(w, 'step-1', { params: { meanHandleTime: NaN } }), role(w))).toBeNull()
  })

  it('have one column a day, or one an hour while someone is on duty', () => {
    const w = split()
    const week = splitColumns(role(w), null, null)
    expect(week.map((c) => [c.people, c.percent])).toEqual([[10, 75], [10, 50], [10, 20], [10, 20], [10, 20], [0, 0], [0, 0]])
    const changed = updateSplit(w, role(w), { percent: setShare(role(w).split!, 0, 9, 35) })
    expect(splitColumns(role(changed), null, null)[0]).toMatchObject({ percent: 70, varies: true })
    expect(splitColumns(role(changed), null, 0).map((c) => [c.at, c.percent])).toEqual([[9, 35], ...[10, 11, 12, 13, 14, 15, 16].map((h) => [h, 75])])
    expect([4, 5].map((percent) => roundsToNobody({ ...week[0], percent }))).toEqual([true, false])
  })
})

describe('a run', () => {
  it('gives the engine the split, and off gives the results from before', async () => {
    const w = split()
    expect(compileWorkflow(w).model!.teams![0].split).toMatchObject({ steps: ['step-1'] })
    expect(compileWorkflow(updateSplit(w, role(w), { percent: 40 })).model!.teams![0].split!.percent).toEqual(Array(7).fill(Array(24).fill(40)))
    const off = updateRole(w, 'role-1', { split: undefined })
    expect((await run(off)).summary).toEqual((await run(office())).summary)
  })

  it('shows the first kind of work hour by hour, and which side is short', async () => {
    const w = updateSplit(split(), role(split()), { percent: 10 })
    const view = buildResultsView(await run(w))
    if (view.kind !== 'done') throw new Error('not done')
    const [s] = view.splits
    expect([s.label, s.name, s.days.map((d) => d.label)]).toEqual(['New role', 'Calls', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']])
    expect(s.days[0].rows.map((r) => r.label)).toEqual(Array.from({ length: 8 }, (_, i) => expect.stringMatching(new RegExp(`^${(i + 8) % 12 + 1} [ap]m to`))))
    // 1 of 10 people for 16 hours of calls a day.
    expect(view.roles[0].overload.text).toMatch(/^Yes: Calls needs .+ h a day, has .+ h$/)
    expect(view.assumptions).toContain('split between Calls and Claims')
    const plain = buildResultsView(await run(office()))
    expect(plain.kind === 'done' && plain.splits).toEqual([])
  })
})

describe('the file', () => {
  const project = (w: Workflow) => withCurrentWorkflow(emptyProject(w.settings), w)

  it('keeps a split, with an empty box', () => {
    for (const percent of [40, NaN, setShare(role(split()).split!, 2, 9, NaN)]) {
      const w = updateSplit(split(), role(split()), { percent })
      expect(currentWorkflow(parseProject(serializeProject(project(w)), 'x.json')).teams).toEqual(w.teams)
    }
  })

  it('refuses a split of the wrong shape', () => {
    for (const change of [{ percent: [1, 2] }, { percent: 'half' }, { steps: 'step-1' }, { name: 3 }]) {
      const w = updateSplit(split(), role(split()), change as never)
      expect(() => parseProject(serializeProject(project(w)), 'x.json')).toThrow(/split/)
    }
  })

  it('follows a step into a sub-process', () => {
    const w = turnIntoSubProcess(split(), 'step-1')
    expect(splitSteps(w, role(w))).toEqual(['step-1.step-1'])
    expect(compileWorkflow(w).errors).toEqual([])
    // The closed box still knows its times, with only one side of the split inside it.
    expect(subProcessTimes(w, w.nodes.find((n) => n.id === 'step-1')!)).toEqual({ work: 10, atLeast: 10 })
    expect(peopleNeeded(w, role(w))![0][10]).toBeCloseTo(4 * 10 / 60 / 0.9, 9)
  })
})
