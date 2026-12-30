/** SIM-57 (REQ-042): who work waits on, on the map, in the file and in the results. */
import { describe, expect, it } from 'vitest'
import { toFlowElements } from '../src/canvas/flow-elements'
import { addNode, connect, emptyWorkflow, updateNode } from '../src/canvas/workflow-edit'
import { currentWorkflow, emptyProject, withCurrentWorkflow } from '../src/project/project'
import { parseProject, serializeProject } from '../src/project/project-file'
import { buildResultsView, timeView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import type { WorkType } from '../src/project/project'
import type { Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { addParty, DEFAULT_PARTIES, partiesOf, removeParty, renameParty, usedBy } from '../src/utils/parties'
import { openMap, withOpenMap } from '../src/utils/sub-process'
import { subProcessTimes } from '../src/utils/sub-process-times'
import { removeWorkType } from '../src/utils/work-types'
import { turnIntoSubProcess } from '../src/canvas/sub-process-edit'

const constant = (value: number) => ({ handleTimeCurve: { type: 'constant', value }, meanHandleTime: value })
const type = (id: string, sharePercent: number): WorkType =>
  ({ id, name: id.toUpperCase(), sharePercent, touches: 1, touchTime: { type: 'constant', value: 10 } }) as WorkType

/** Notice -> Handle (plenty of people, all hours) -> Papers (outside) -> Done. */
function map(outside: Record<string, unknown> = {}, types: WorkType[] = []): Workflow {
  let w = emptyWorkflow({ granularity: 'day', speed: 1, runDuration: 30, startDate: '2027-01-04' })
  for (const [kind, label] of [['input', 'Notice'], ['processor', 'Handle'], ['outside', 'Papers'], ['endpoint', 'Done']] as const) {
    const added = addNode(w, kind, { x: 0, y: 0 })
    w = updateNode(added.workflow, added.id, { label })
  }
  const [, handle, papers] = w.nodes.map((n) => n.id)
  const always = { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], start: '00:00', end: '24:00' }
  w = updateNode(w, handle, { params: { staffCount: 50, workingHours: always, ...constant(60) } })
  w = updateNode(w, papers, { params: { ...constant(1000), ...outside } })
  const ids = w.nodes.map((n) => n.id)
  for (const [i, port] of (['claims', 'igo', 'igo'] as const).entries()) {
    const r = connect(w, ids[i], port, ids[i + 1], 'claims')
    if (!r.ok) throw new Error(r.reason)
    w = r.workflow
  }
  return types.length ? { ...w, workTypes: types } : w
}
const papersId = (w: Workflow): string => w.nodes.find((n) => n.label === 'Papers')!.id
const errors = (w: Workflow): string[] => compileWorkflow(w).errors.map((e) => e.message)
const run = async (w: Workflow) => {
  const outcome = await runWorkflow(w, { replications: 4 }, inThreadExecutor)
  if (outcome.status !== 'done') throw new Error(outcome.errors.map((e) => e.message).join('; '))
  return outcome
}
const file = (w: Workflow): string => serializeProject(withCurrentWorkflow(emptyProject(w.settings), w))

describe('the list of parties', () => {
  it('starts with the five in the reference scenario, and can be edited', () => {
    expect(DEFAULT_PARTIES.map((p) => p.name)).toEqual(['Us', 'Customer', 'Our vendor', "Vendor's supplier", 'Outside organization'])
    const added = addParty(renameParty(map(), 'customer', 'Policyholder'))
    expect(partiesOf(added.workflow).map((p) => p.name)).toContain('Policyholder')
    expect(partiesOf(removeParty(added.workflow, added.id))).toHaveLength(5)
  })

  it('keeps our own party and any that a step waits on', () => {
    const w = map({ waitingOn: 'customer' })
    expect(removeParty(w, 'us')).toBe(w)
    expect(removeParty(w, 'customer')).toBe(w)
    expect(usedBy(w, 'customer')).toEqual(['Papers'])
    expect(partiesOf(removeParty(w, 'supplier')).some((p) => p.id === 'supplier')).toBe(false)
  })

  it('is one list for the whole project, also when edited inside a sub-process', () => {
    const w = turnIntoSubProcess(map(), map().nodes[1].id)
    const edited = withOpenMap(w, renameParty(openMap(w, w.nodes[1].id), 'us', 'Claims team'))
    expect(partiesOf(edited)[0].name).toBe('Claims team')
  })
})

describe('the project file', () => {
  it('keeps the parties and the settings of an outside step', () => {
    const w = renameParty(map({ waitingOn: 'customer', pendingReason: 'Final papers', needsPercent: 30, needsByType: { a: 0 } }, [type('a', 40), type('b', 60)]), 'customer', 'Policyholder')
    const back = currentWorkflow(parseProject(file(w)))
    expect(back.parties).toEqual(w.parties)
    expect(back.nodes).toEqual(w.nodes)
  })

  it('has no list until it is changed, so older files stay the same', () => {
    expect(JSON.parse(file(map())).parties).toBeUndefined()
  })

  it.each([
    [{ waitingOn: 'nobody' }, /waits on "nobody"/],
    [{ pendingReason: 4 }, /pendingReason/],
    [{ needsPercent: 'all' }, /needsPercent/],
    [{ needsByType: { gone: 5 } }, /"gone", which is not a work type/],
  ])('refuses %j', (params, message) => {
    expect(() => parseProject(file(map(params as Record<string, unknown>)))).toThrow(message)
  })

  it('refuses a list without our own party', () => {
    expect(() => parseProject(file({ ...map(), parties: [{ id: 'vendor', name: 'V' }] }))).toThrow(/"us"/)
  })
})

describe('before a run', () => {
  it('asks for who the work waits on when that party is gone', () => {
    expect(errors({ ...map({ waitingOn: 'x' }) })).toEqual(['Outside step "Papers": choose who the work waits on.'])
  })
  it('reports a share outside 0 to 100 once, and names the work type when it is its own', () => {
    const types = [type('a', 40), type('b', 60)]
    expect(errors(map({ needsPercent: NaN }, types))).toEqual(['Outside step "Papers": how much of the work needs it must be between 0% and 100%.'])
    expect(errors(map({ needsByType: { b: 101 } }, types))).toEqual(['Outside step "Papers": how much of the work of "B" needs it must be between 0% and 100%.'])
  })
  it('forgets the share of a work type that is removed', () => {
    const w = removeWorkType(map({ needsByType: { a: 5, b: 6 } }, [type('a', 40), type('b', 60)]), 'a')
    expect((w.nodes[2].params as { needsByType: object }).needsByType).toEqual({ b: 6 })
  })
})

describe('the results', () => {
  it('put the time away under the party, with its reason', async () => {
    const view = timeView(await run(map({ waitingOn: 'customer', pendingReason: ' Final papers ' })))!
    expect(view.types).toEqual([])
    expect(view.rows.map((r) => r.label)).toEqual(['Touch time', 'Waiting on: Us', 'Waiting on: Customer', 'All waiting'])
    expect(view.rows[0].time.mid).toBe('60 min')
    expect(view.rows[2]).toMatchObject({ time: { mid: '16.7 h' }, share: { mid: '100%' }, reasons: [{ label: 'Final papers' }] })
  })

  it('use the name of the step when there is no reason, and the vendor when nobody was chosen', async () => {
    const row = timeView(await run(map()))!.rows[2]
    expect(row).toMatchObject({ label: 'Waiting on: Our vendor', reasons: [{ label: 'Papers' }] })
  })

  it('only make the work that needs a step wait for it', async () => {
    const { summary } = await run(map({ needsPercent: 30 }))
    const waited = summary.timeSplit.parties.find((p) => p.party === 'vendor')!.minutes.mean
    expect(waited).toBeGreaterThan(240)
    expect(waited).toBeLessThan(360)
  })

  it('show each work type with its own time and share', async () => {
    const w = map({ needsPercent: 100, needsByType: { b: 0 }, timeByType: { a: { type: 'constant', value: 90 }, c: 'touch' } }, [type('a', 40), type('b', 30), type('c', 30)])
    const view = timeView(await run(w))!
    expect(view.types).toEqual(['A', 'B', 'C'])
    expect(view.rows.find((r) => r.id === 'party vendor')!.byType.map((c) => c.mid)).toEqual(['90 min', '0 min', '16.7 h'])
  })

  it('leave the table out when nothing finished', async () => {
    const view = buildResultsView(await run(map({ ...constant(1e7) })))
    expect(view.kind === 'done' && view.time).toBeNull()
  })
})

describe('the map', () => {
  it('names the party on the box', () => {
    const w = map({ waitingOn: 'customer' })
    expect(toFlowElements(w).nodes.find((n) => n.id === papersId(w))!.data.waitsOn).toBe('Customer')
  })
  it('counts only the work that needs the step in the time of a closed sub-process', () => {
    const w = turnIntoSubProcess(map(), map().nodes[1].id)
    const box = w.nodes[1]
    const papers = { ...w.nodes[2], id: `${box.id}.outside-1`, params: { ...w.nodes[2].params, needsPercent: 25 } }
    const [first, ...rest] = box.inside!.connections.slice().reverse()
    const inside = { ...box.inside!, nodes: [...box.inside!.nodes, papers], connections: [...rest, { ...first, toNode: papers.id }, { ...first, id: 'last', fromNode: papers.id }] }
    const next = { ...w, nodes: w.nodes.map((n) => (n.id === box.id ? { ...n, inside } : n)) }
    expect(subProcessTimes(next, next.nodes[1])).toEqual({ work: 60, atLeast: 60 + 250 })
  })
})
