/** SIM-136 (REQ-038, REQ-048): groups of work types, and a step that ends work of one group and creates work of another. */
import { describe, it, expect } from 'vitest'
import { turnIntoSubProcess } from '../src/canvas/sub-process-edit'
import { toFlowElements } from '../src/canvas/flow-elements'
import { addNode, connect, removeNodes, updateNode } from '../src/canvas/workflow-edit'
import { currentWorkflow, emptyProject, withCurrentWorkflow } from '../src/project/project'
import { parseProject, projectNotices, serializeProject } from '../src/project/project-file'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import type { CreatesWork, Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { subProcessTimes } from '../src/utils/sub-process-times'
import { bringIn, createAt, groupGuide } from '../src/utils/group-guide'
import {
  addGroup, groupsByStep, newCreates, removeGroup, renameGroup, scaleShares, typesAt, typesInGroup, whyKeepGroup,
} from '../src/utils/work-groups'
import { addWorkType, removeWorkType, setClosedWithoutPayment, updateWorkType } from '../src/utils/work-types'

/**
 * Calls (input-1) go to the phones (step-1, 5 minutes): 80% straight to claim work (step-2, 30
 * minutes), 20% through a fix (step-3) first. Notices (input-2) go to claim work. One end point.
 */
function drawn(): Workflow {
  let w: Workflow = { nodes: [], connections: [], settings: { granularity: 'day', speed: 1, runDuration: 28, startDate: '2027-01-04', shrinkagePercent: 10 } }
  for (const type of ['input', 'input', 'processor', 'processor', 'processor', 'endpoint'] as const) w = addNode(w, type, { x: 0, y: 0 }).workflow
  w = updateNode(w, 'input-1', { params: { demandRate: 40, demandUnit: 'day' } })
  w = updateNode(w, 'input-2', { params: { demandRate: 10, demandUnit: 'day' } })
  w = updateNode(w, 'step-1', { label: 'Phones', params: { staffCount: 3, meanHandleTime: 5, igoRate: 0.8, nigoRate: 0.2, escalationRate: 0 } })
  w = updateNode(w, 'step-2', { label: 'Claim work', params: { staffCount: 6, meanHandleTime: 30 } })
  w = updateNode(w, 'step-3', { label: 'Fix', params: { staffCount: 2, meanHandleTime: 10 } })
  for (const [from, port, to] of [
    ['input-1', 'claims', 'step-1'], ['input-2', 'claims', 'step-2'], ['step-1', 'igo', 'step-2'], ['step-1', 'nigo', 'step-3'],
    ['step-3', 'igo', 'step-2'], ['step-2', 'igo', 'end-1'],
  ] as const) {
    const r = connect(w, from, port, to, 'claims')
    if (!r.ok) throw new Error(r.reason)
    w = r.workflow
  }
  return w
}

/** type-1 and type-2 are claims (75/25), type-3 and type-4 calls (60/40). type-4, an inquiry, creates nothing. */
function office(creates: Partial<CreatesWork> | null = {}): Workflow {
  let w = addWorkType(addWorkType(drawn()))
  w = updateWorkType(updateWorkType(w, 'type-1', { name: 'Drivable', sharePercent: 75 }), 'type-2', { name: 'Total loss', sharePercent: 25 })
  w = addWorkType(addWorkType(addGroup(w), 'group-2'), 'group-2')
  w = updateWorkType(updateWorkType(w, 'type-3', { name: 'FNOL call', sharePercent: 60 }), 'type-4', { name: 'Inquiry call', sharePercent: 40 })
  w = updateNode(w, 'input-1', { params: { groupId: 'group-2' } })
  return creates ? updateNode(w, 'step-1', { params: { creates: { groupId: 'group-1', except: ['type-4'], endId: '', ...creates } } }) : w
}
const run = async (w: Workflow) => {
  const o = await runWorkflow(w, { replications: 4 }, inThreadExecutor)
  if (o.status !== 'done') throw new Error(o.errors.map((e) => e.message).join())
  return o
}
const errors = (w: Workflow): string[] => compileWorkflow(w).errors.map((e) => e.message)

describe('groups', () => {
  it('the types there already become the first group, and each group starts from its own 100%', () => {
    const w = addWorkType(addGroup(addWorkType(drawn())), 'group-2')
    expect(w.workTypeGroups).toEqual([{ id: 'group-1', name: 'Claims' }, { id: 'group-2', name: 'Calls' }])
    expect(w.workTypes!.map((t) => [t.groupId, t.sharePercent])).toEqual([['group-1', 100], ['group-2', 100]])
    expect(renameGroup(w, 'group-2', 'Phone').workTypeGroups![1].name).toBe('Phone')
    expect(addGroup(w).workTypeGroups![2]).toEqual({ id: 'group-3', name: 'New group' })
  })

  it('each group must total 100% before a run and when a file opens', () => {
    const w = updateWorkType(office(), 'type-4', { sharePercent: 30 })
    expect(errors(w)).toEqual(['Work type shares in "Calls" must total exactly 100% (they total 90%).'])
    expect(projectNotices(withCurrentWorkflow(emptyProject(w.settings), w)).join()).toContain('Work type shares in "Calls"')
  })

  it('scales the shares of one group to exactly 100, one decimal', () => {
    let w = addWorkType(office(), 'group-2')
    for (const id of ['type-3', 'type-4', 'type-5']) w = updateWorkType(w, id, { sharePercent: 25 })
    const s = scaleShares(w, 'group-2')
    expect(typesInGroup(s, 'group-2').map((t) => t.sharePercent)).toEqual([33.4, 33.3, 33.3])
    expect(typesInGroup(s, 'group-1')).toEqual(typesInGroup(w, 'group-1'))
    expect(errors(s)).toEqual([])
  })

  it('keeps a group that is used, and goes back to no groups when one is left', () => {
    expect(whyKeepGroup(office(), 'group-2')).toBe('Move or remove its work types first.')
    const empty = removeWorkType(removeWorkType(office(), 'type-3'), 'type-4')
    expect(empty.nodes.find((n) => n.id === 'step-1')!.params!.creates).toMatchObject({ except: [] })
    expect(whyKeepGroup(empty, 'group-2')).toBe('Used by New input.')
    expect(errors(empty)).toEqual(['Input "New input" brings in Calls, which has no work types. Add one on the Work types screen.'])
    const one = removeGroup(updateNode(empty, 'input-1', { params: { groupId: 'group-1' } }), 'group-2')
    expect(JSON.stringify(one)).not.toMatch(/groupId|creates|workTypeGroups/)
    expect(errors(one)).toEqual([])
  })

  it('removing the first group leaves everything else in the group it was in', () => {
    let w = addWorkType(addGroup(office(null)), 'group-3')
    w = updateNode(removeWorkType(removeWorkType(w, 'type-1'), 'type-2'), 'input-2', { params: { groupId: 'group-3' } })
    const next = removeGroup(w, 'group-1')
    expect(next.workTypeGroups!.map((g) => g.id)).toEqual(['group-2', 'group-3'])
    expect(errors(next)).toEqual([])
  })
})

describe('what gets where', () => {
  it('follows the lines from the inputs, and changes where a step creates other work', () => {
    const at = groupsByStep(office())
    expect(Object.fromEntries(['step-1', 'step-2', 'step-3'].map((id) => [id, [...at.get(id)!]]))).toEqual({
      'step-1': ['group-2'], 'step-2': ['group-1'], 'step-3': ['group-1'],
    })
    expect(typesAt(office(), 'step-1').map((t) => t.name)).toEqual(['FNOL call', 'Inquiry call'])
    expect(typesAt(office(), 'step-2').map((t) => t.name)).toEqual(['Drivable', 'Total loss'])
    // Without it, calls reach the claim work, as in the PO's first test map.
    expect(typesAt(office(null), 'step-2')).toHaveLength(4)
  })

  it('shows every type at a step that no work reaches yet, and at any step without groups', () => {
    expect(typesAt(addNode(office(), 'processor', { x: 0, y: 0 }).workflow, 'step-4')).toHaveLength(4)
    expect(typesAt(addWorkType(drawn()), 'step-2')).toHaveLength(1)
  })

  it('a step starts by creating the group that does not get there', () => {
    expect(newCreates(office(null), 'step-1')).toEqual({ groupId: 'group-1', except: [], endId: '' })
    expect(toFlowElements(office()).nodes.map((n) => n.data.group ?? n.data.creates)).toEqual(['Calls', 'Claims', 'Claims', undefined, undefined, undefined])
  })
})

describe('a call that creates a claim', () => {
  it('compiles: calls end at the step, inquiries leave, and claims go down its lines', () => {
    const { model } = compileWorkflow(office())
    const { byType } = model!.steps.find((s) => s.id === 'step-1')!
    const into = [{ type: 'type-1', share: 75 }, { type: 'type-2', share: 25 }]
    expect(byType).toEqual({
      'type-3': { routes: [{ to: 'step-2', share: 80, turnsInto: into }, { to: 'step-3', share: 20, turnsInto: into }] },
      'type-4': { routes: [{ to: 'end-1', share: 100 }] },
    })
    expect(model!.sources.map((s) => s.mix!.map((m) => m.type))).toEqual([['type-3', 'type-4'], ['type-1', 'type-2']])
  })

  it('compares the touches of created work with what the map gives it', () => {
    const touches = (n: number): string[] => {
      const w = updateNode(updateWorkType(office(), 'type-1', { touches: n }), 'step-2', { params: { timeByType: { 'type-1': 'touch' } } })
      return compileWorkflow(w).warnings.map((x) => x.message).filter((m) => m.startsWith('Work type "Drivable"'))
    }
    // Every claim gets to the claim work once, whether it came by notice or from a call.
    expect(touches(1)).toEqual([])
    expect(touches(2)).toEqual([expect.stringContaining('has 2 touches, but on this map it gets about 1 on average')])
  })

  it('work is conserved: calls in, calls ended and claims created add up, in the same run', async () => {
    const o = await run(office())
    const [claims, calls] = o.groups
    expect([claims.name, calls.name]).toEqual(['Claims', 'Calls'])
    expect(calls.arrived.mean).toBeCloseTo(calls.turnedInto.mean + calls.finished.mean + calls.open.mean, 6)
    expect(claims.created.mean).toBeCloseTo(calls.turnedInto.mean, 6)
    expect(claims.arrived.mean + claims.created.mean).toBeCloseTo(claims.finished.mean + claims.open.mean, 6)
    const [fnol, inquiry] = calls.types
    expect([fnol.finished.mean, inquiry.turnedInto.mean]).toEqual([0, 0])
    expect(inquiry.finished.mean).toBeGreaterThan(0)
    // About 40 calls a day, 60% of them a new claim.
    expect(claims.created.mean / 28).toBeGreaterThan(21)
    expect(claims.created.mean / 28).toBeLessThan(27)
    expect(o.summary.workInProgressAtEnd.mean).toBeCloseTo(claims.open.mean + calls.open.mean, 6)
  })

  it('claim lead time is given from the claim and from the start of the call', async () => {
    const o = await run(office())
    const [claims, calls] = o.groups
    expect(claims.timeFromStart.p50).toBeGreaterThan(claims.time.p50)
    expect(calls.timeFromStart).toEqual(calls.time)
    const view = buildResultsView(o)
    if (view.kind !== 'done') throw new Error('no results')
    expect(view.work.map((r) => [r.label, r.isGroup])).toEqual([
      ['Claims', true], ['Drivable', false], ['Total loss', false], ['Calls', true], ['FNOL call', false], ['Inquiry call', false],
    ])
    expect(view.totals.map((t) => t.label).join()).not.toContain('Time in the shop')
  })

  it('closed without payment is taken from claims, not from calls', async () => {
    const w = setClosedWithoutPayment(office(), { sharePercent: 20, touchTime: { type: 'constant', value: 5 }, stepId: 'step-2', endId: '' })
    const ids = compileWorkflow(w).model!.workTypes!
    expect(ids).toEqual(['type-1', 'type-1 (closed without payment)', 'type-2', 'type-2 (closed without payment)', 'type-3', 'type-4'])
    const { groups: [claims, calls] } = await run(w)
    expect(claims.created.mean).toBeCloseTo(calls.turnedInto.mean, 6)
    const moved = compileWorkflow({ ...w, closedWithoutPayment: { ...w.closedWithoutPayment!, stepId: 'step-1', groupId: 'group-2' } }).model!.workTypes!
    expect(moved).toEqual(['type-1', 'type-2', 'type-3', 'type-3 (closed without payment)', 'type-4', 'type-4 (closed without payment)'])
  })

  it('work sent back to the same step stays what it was', () => {
    let w = office({ except: [] })
    w = { ...w, connections: w.connections.map((c) => (c.fromPort === 'nigo' ? { ...c, toNode: 'step-1' } : c)) }
    const { model, errors: found } = compileWorkflow(w)
    expect(found).toEqual([])
    expect(model!.steps[0].byType!['type-4'].routes![1]).toEqual({ to: 'step-1', share: 20, rework: true })
  })

  it('asks for the end point when there are several, and forgets one that is deleted', () => {
    const two = addNode(office(), 'endpoint', { x: 0, y: 0 }).workflow
    expect(errors(two)).toEqual(['Step "Phones": choose the end point for work that creates nothing.'])
    const chosen = updateNode(two, 'step-1', { params: { creates: { groupId: 'group-1', except: ['type-4'], endId: 'end-2' } } })
    expect(errors(chosen)).toEqual([])
    expect(removeNodes(chosen, ['end-2']).nodes.find((n) => n.id === 'step-1')!.params!.creates).toMatchObject({ endId: '' })
  })

  it('works inside a sub-process, and the closed box knows the times of the work that gets there', () => {
    const phones = turnIntoSubProcess(office(), 'step-1')
    expect(errors(phones)).toEqual([])
    expect(subProcessTimes(phones, phones.nodes.find((n) => n.id === 'step-1')!)).toEqual({ work: 5, atLeast: 5 })
    let w = updateNode(office(), 'step-2', { params: { timeByType: { 'type-1': { type: 'constant', value: 100 }, 'type-2': { type: 'constant', value: 20 } } } })
    w = turnIntoSubProcess(w, 'step-2')
    expect(subProcessTimes(w, w.nodes.find((n) => n.id === 'step-2')!)!.work).toBeCloseTo(80)
  })
})

describe('the screen says how each group moves', () => {
  it('in words, with where it comes in, what it creates and what just ends', () => {
    expect(groupGuide(office(), 'group-2')).toMatchObject({
      arrives: ['Comes in at New input.'],
      creates: [{ text: 'At Phones, each finished FNOL call creates one new item in Claims, and Inquiry call just ends.' }],
      canCreateAt: [],
    })
    expect(groupGuide(office(), 'group-1')).toMatchObject({
      arrives: ['Comes in at New input.', 'Created at Phones, from finished Calls.'],
      creates: [],
    })
  })

  it('what is missing can be set from there, and the run warns about it', () => {
    const missing = updateNode(office(null), 'input-1', { params: { groupId: undefined } })
    expect(groupGuide(missing, 'group-2')).toEqual({ arrives: [], created: false, creates: [], canCreateAt: [] })
    const warned = (w: Workflow): boolean => compileWorkflow(w).warnings.some((x) => x.message.startsWith('Nothing on the map brings in Calls'))
    expect(warned(missing)).toBe(true)
    const w = bringIn(missing, 'input-1', 'group-2')
    expect(warned(w)).toBe(false)
    expect(groupGuide(w, 'group-2').canCreateAt.map((n) => n.id)).toContain('step-1')
    expect(groupGuide(createAt(w, 'step-1'), 'group-2').creates[0].text).toBe('At Phones, each finished FNOL call or Inquiry call creates one new item in Claims.')
  })
})

describe('older files', () => {
  const plain = (): Workflow => {
    const w = addWorkType(addWorkType(drawn()))
    return updateWorkType(updateWorkType(w, 'type-1', { sharePercent: 75 }), 'type-2', { sharePercent: 25 })
  }

  it('open with one group and nothing about groups', async () => {
    const text = serializeProject(withCurrentWorkflow(emptyProject(drawn().settings), plain()))
    expect(text).not.toMatch(/group/i)
    const opened = currentWorkflow(parseProject(text))
    expect(groupsByStep(opened).size).toBe(0)
    expect((await run(opened)).groups).toEqual([])
  })

  it('give the same results after a second group is added that nothing uses', async () => {
    const before = await run(plain())
    const w = addWorkType(addGroup(plain()), 'group-2')
    const after = await run(w)
    const { timeSplitByType: a, ...rest } = after.summary
    const { timeSplitByType: b, ...old } = before.summary
    expect(rest).toEqual(old)
    expect(a).toMatchObject(b!)
  })

  it('a file with groups opens as it was saved, and one that names a missing group is refused', () => {
    const w = office()
    const text = serializeProject(withCurrentWorkflow(emptyProject(w.settings), w))
    expect(currentWorkflow(parseProject(text))).toEqual(w)
    expect(() => parseProject(text.replace('"groupId": "group-2"', '"groupId": "group-9"'))).toThrow(/group-9/)
    expect(() => parseProject(text.replace(/"except": \[[^\]]*\]/, '"except": ["nope"]'))).toThrow(/nope/)
  })
})
