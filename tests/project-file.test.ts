/**
 * SIM-50: one saved file holds the whole project (REQ-064), and storage can be swapped (REQ-062).
 */
import { describe, it, expect } from 'vitest'
import v1Example from './fixtures/v1-reference-auto-pd.workflow.json'
import example from '../examples/reference-auto-pd.project.json'
import { emptyProject, currentWorkflow, withCurrentWorkflow, type Project } from '../src/project/project'
import { isOlderFile, parseProject, ProjectFileError, projectNotices, serializeProject } from '../src/project/project-file'
import { fromFileName, toFileName, type ProjectStorage, type StoredFile } from '../src/project/storage'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { useWorkflowStore } from '../src/store/workflowStore'
import type { Workflow } from '../src/types'
import { updateNode } from '../src/canvas/workflow-edit'

/** A project that uses every part of the format. Synthetic. */
function fullProject(): Project {
  const p = parseProject(JSON.stringify(example))
  return {
    ...p,
    name: 'Auto claims – “test” é',
    teams: [
      { id: 't1', name: 'Adjusters', headcount: 106, shrinkagePercent: 21, shifts: [{ days: ['mon', 'fri'], start: '08:30', end: '16:30' }] },
      { id: 't2', name: 'Night desk', headcount: 4, shrinkagePercent: 30, shifts: [{ days: ['sat', 'sun'], start: '21:00', end: '24:00' }, { days: ['mon'], start: '22:00', end: '06:00' }] },
    ],
    workTypes: [
      { id: 'w1', name: 'Short', sharePercent: 33.3, touches: 2, touchTime: { type: 'lognormal', mean: 95, cv: 0.8 }, target: { halfClosedDays: 14, mostClosedDays: 40 } },
      { id: 'w2', name: 'Long', sharePercent: 66.7, touches: 2.4, touchTime: { type: 'histogram', bins: [{ from: 0, to: 60, share: 100 }] } },
    ],
    closedWithoutPayment: { sharePercent: 20, touchTime: { type: 'constant', value: 20 }, stepId: 'triage', endId: 'closed' },
    futureStates: [{ id: 'f1', name: 'Fewer hand-offs', changes: [{ kind: 'example', step: 'triage', to: 5 }] }],
  }
}

type Raw = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
/** The full project's file, edited, then opened. Returns the refusal message. */
function refusal(edit: (file: Raw) => void): string {
  const file = JSON.parse(serializeProject(fullProject())) as Raw
  edit(file)
  try {
    parseProject(JSON.stringify(file))
  } catch (e) {
    expect(e).toBeInstanceOf(ProjectFileError)
    return (e as Error).message
  }
  throw new Error('the file was accepted')
}

describe('save, close, reopen (REQ-064)', () => {
  it('gives an identical project with every part filled in', () => {
    const p = fullProject()
    expect(parseProject(serializeProject(p))).toEqual(p)
  })

  it('saving a reopened project gives the same text', () => {
    const text = serializeProject(fullProject())
    expect(serializeProject(parseProject(text))).toBe(text)
  })

  it('keeps an empty number box empty', () => {
    const p = fullProject()
    const w = updateNode(currentWorkflow(p), 'triage', { params: { staffCount: NaN } })
    const saved = withCurrentWorkflow(p, w)
    const reopened = parseProject(serializeProject(saved))
    expect(reopened).toEqual(saved)
    expect(reopened.currentState.nodes.find((n) => n.id === 'triage')?.params?.staffCount).toBeNaN()
  })

  it('keeps fields this version does not know, for example from a later one', () => {
    const file = JSON.parse(serializeProject(fullProject())) as Raw
    file.currentState.milestones = [{ id: 'm1' }]
    file.teams[0].payPerYear = 78000
    expect(JSON.parse(serializeProject(parseProject(JSON.stringify(file))))).toEqual(file)
  })
})

describe('version 1.0 files', () => {
  const v1 = JSON.stringify(v1Example)

  it('open as a project, with the map and settings unchanged', () => {
    const p = parseProject(v1, 'My shop')
    expect(p.name).toBe('My shop')
    expect(p.currentState).toEqual({ nodes: v1Example.nodes, connections: v1Example.connections })
    expect(p.settings).toEqual(v1Example.settings)
    expect([p.teams, p.workTypes, p.futureStates]).toEqual([[], [], []])
    // Nothing to fix, but the hours people work are new since that version (SIM-112).
    expect(projectNotices(p)).toEqual([expect.stringMatching(/saved before working hours .* 8 hours a day, Mon to Fri/)])
  })

  it('give the same results as before the change', async () => {
    const { version: _version, ...before } = v1Example
    const options = { replications: 5, baseSeed: 1 }
    const run = (w: Workflow) => runWorkflow(w, options, inThreadExecutor)
    expect(await run(currentWorkflow(parseProject(v1)))).toEqual(await run(before as Workflow))
  })

  it('are checked like new ones after the migration', () => {
    expect(() => parseProject(JSON.stringify({ version: '1.0', nodes: [] }))).toThrow(/connections must be a list; settings must be an object/)
  })
})

describe('a bad file is refused and the message says why', () => {
  it.each([
    ['not JSON', 'hello', /not valid JSON/],
    ['another kind of JSON', '[1, 2]', /not a project file/],
    ['null', 'null', /not a project file/],
    ['no version', '{"a": 1}', /no format or version/],
    ['another app', '{"format": "other", "schemaVersion": 2}', /format is "other"/],
    ['unknown old version', '{"version": "0.3"}', /version "0.3" is not known/],
  ])('%s', (_name, text, message) => {
    expect(() => parseProject(text)).toThrow(message)
  })

  it.each<[string, (f: Raw) => void, RegExp]>([
    ['a newer version', (f) => { f.schemaVersion = 3 }, /newer version of the app \(file version 3; this app reads up to 2\)/],
    ['a version that is not a whole number', (f) => { f.schemaVersion = 2.5 }, /version "2.5" is not known/],
    ['no name', (f) => { delete f.name }, /the project needs a name/],
    ['no teams list', (f) => { delete f.teams }, /teams must be a list/],
    ['a team with text for headcount', (f) => { f.teams[0].headcount = '5' }, /teams\[1\] needs headcount as a number/],
    ['a shift with text for headcount', (f) => { f.teams[0].shifts[0].headcount = '5' }, /teams\[1\]\.shifts\[1\] needs headcount as a number/],
    ['a team whose order is not a list', (f) => { f.teams[0].goesFirst = 'triage' }, /teams\[1\]\.goesFirst must be a list of step ids/],
    ['a step done by an unknown team', (f) => { f.currentState.nodes[1].params.teamId = 'nobody' }, /is done by "nobody", which is not in the list of teams/],
    ['a shift on an unknown day', (f) => { f.teams[0].shifts[0].days = ['Monday'] }, /teams\[1\]\.shifts\[1\] needs days from mon/],
    ['a shift with a bad time', (f) => { f.teams[0].shifts[0].end = '25:00' }, /start and a different end/],
    ['two work types with one id', (f) => { f.workTypes[1].id = 'w1' }, /workTypes\[2\] repeats the id "w1"/],
    ['a target that is not two numbers', (f) => { f.workTypes[0].target = { halfClosedDays: 'soon' } }, /workTypes\[1\]\.target needs halfClosedDays as a number/],
    ['closed work without a curve', (f) => { delete f.closedWithoutPayment.touchTime }, /closedWithoutPayment\.touchTime must be a curve/],
    ['a step time for a work type that is not there', (f) => { f.currentState.nodes[1].params.timeByType = { w9: 'touch' } }, /timeByType names "w9", which is not a work type/],
    ['a step time that is not a curve', (f) => { f.currentState.nodes[1].params.timeByType = { w1: 5 } }, /timeByType\.w1 must be a curve/],
    ['a mix for a work type that is not there', (f) => { f.currentState.nodes[0].params.workTypeMix = { w9: 100 } }, /workTypeMix names "w9", which is not a work type/],
    ['a mix with text for a share', (f) => { f.currentState.nodes[0].params.workTypeMix = { w1: 'all' } }, /workTypeMix needs w1 as a number/],
    ['a mix that is a list', (f) => { f.currentState.nodes[0].params.workTypeMix = [100] }, /workTypeMix must be an object/],
    ['an unknown curve', (f) => { f.workTypes[0].touchTime = { type: 'bell' } }, /workTypes\[1\]\.touchTime must be a curve/],
    ['a curve with bins that are not a list', (f) => { f.workTypes[1].touchTime.bins = 7 }, /needs bins/],
    ['a map without nodes', (f) => { delete f.currentState.nodes }, /currentState\.nodes must be a list/],
    ['an unknown box type', (f) => { f.currentState.nodes[0].type = 'toString' }, /unknown type "toString"/],
    ['a box with no position', (f) => { delete f.currentState.nodes[0].position }, /needs a position/],
    ['a step with text for staff', (f) => { f.currentState.nodes[1].params.staffCount = 'six' }, /needs staffCount as a number/],
    ['a connection to a missing step', (f) => { f.currentState.connections[0].toNode = 'ghost' }, /goes to "ghost", which is not on the map/],
    ['a connection from a wrong port', (f) => { f.currentState.connections[0].fromPort = 'igo' }, /by "igo", which an input does not have/],
    ['a future state with no changes list', (f) => { delete f.futureStates[0].changes }, /futureStates\[1\] needs a list of changes/],
    ['working hours with no end', (f) => { delete f.settings.workingHours.end }, /settings\.workingHours needs a start and a different end/],
    ['a step with working hours on an unknown day', (f) => { f.currentState.nodes[1].params.workingHours = { days: ['Monday'], start: '09:00', end: '17:00' } }, /workingHours needs days from mon/],
    ['settings with a run length of 0', (f) => { f.settings.runDuration = 0 }, /runDuration as a number above 0/],
  ])('%s', (_name, edit, message) => {
    expect(refusal(edit)).toMatch(message)
  })

  it('counts the problems it does not spell out', () => {
    expect(refusal((f) => { f.teams = f.workTypes = f.futureStates = f.settings = f.currentState = 1 })).toMatch(/; and 2 more$/)
  })
})

describe('an unfinished project opens, and says what is left', () => {
  it('a routing split that does not total 100% (hard constraint 5)', () => {
    const p = fullProject()
    const w = updateNode(currentWorkflow(p), 'triage', { params: { igoRate: 0.8 } })
    const reopened = parseProject(serializeProject(withCurrentWorkflow(p, w)))
    expect(projectNotices(reopened).join()).toMatch(/Step "Triage": the percentages .* add up to exactly 100%/)
  })

  it('work type shares that do not total 100%, and empty boxes', () => {
    const p = fullProject()
    p.workTypes[0].sharePercent = 30
    const notices = projectNotices(p).join('\n')
    expect(notices).toMatch(/shares must total exactly 100% \(they total 96.7%\)/)
  })

  it('a role with an empty number of people, once a step uses it (SIM-53)', () => {
    const p = fullProject()
    expect(projectNotices(p)).toEqual([])
    p.teams[0].headcount = NaN
    const w = updateNode(currentWorkflow(p), 'triage', { params: { teamId: 't1' } })
    const reopened = parseProject(serializeProject(withCurrentWorkflow(p, w)))
    expect(projectNotices(reopened).join('\n')).toMatch(/Role "Adjusters": "People" must be a whole number/)
  })

  it('has nothing to say about a new project', () => {
    expect(projectNotices(emptyProject({ granularity: 'day', speed: 1, runDuration: 5 }))).toEqual([])
  })
})

describe('storage (REQ-062)', () => {
  it('the project survives any storage that keeps text', async () => {
    const kept: StoredFile[] = []
    const memory: ProjectStorage = {
      canSaveAgain: () => true,
      open: async () => (kept[0] ? { file: kept[0], place: { label: 'memory' } } : null),
      save: async (f) => { kept[0] = f },
      saveAs: async (f) => { kept[0] = f; return { label: 'memory' } },
    }
    expect(await memory.open()).toBeNull()
    const p = fullProject()
    await memory.saveAs({ name: p.name, text: serializeProject(p) }, null)
    expect(parseProject((await memory.open())!.file.text)).toEqual(p)
  })

  it('tells a file from an older version apart, so Save does not change its format unasked (SIM-127)', () => {
    expect(isOlderFile(JSON.stringify(v1Example))).toBe(true)
    expect(isOlderFile(serializeProject(fullProject()))).toBe(false)
  })

  it('makes file names every system accepts', () => {
    expect(toFileName('Auto claims')).toBe('Auto claims.project.json')
    expect(toFileName('A/B: "x" ')).toBe('A-B- -x-.project.json')
    expect(toFileName(' .. ')).toBe('project.project.json')
    expect(fromFileName('Auto claims.project.json')).toBe('Auto claims')
    expect(fromFileName('old.workflow.json')).toBe('old')
  })
})

describe('the store', () => {
  it('editing the map leaves teams, work types and future states alone', () => {
    const p = fullProject()
    const store = useWorkflowStore.getState()
    store.loadProject(p)
    store.setWorkflow(updateNode(useWorkflowStore.getState().workflow, 'triage', { label: 'Sort' }), { description: 'Rename' })
    store.setProjectName('Renamed')
    const s = useWorkflowStore.getState()
    expect(s.project.currentState.nodes.find((n) => n.id === 'triage')?.label).toBe('Sort')
    expect(s.workflow).toEqual(currentWorkflow(s.project))
    expect(s.project).toEqual({ ...p, name: 'Renamed', currentState: s.project.currentState })
  })
})
