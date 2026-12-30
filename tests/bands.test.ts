/** Stages (REQ-036) and swimlanes (REQ-082): lines that divide the map and never change a run. */
import { beforeEach, describe, expect, it } from 'vitest'
import example from '../examples/simple.project.json'
import { addLine, applyDrag, middleOfWidestBand, MIN_BAND, moveLine, removeLine, renameBand, type BandKind } from '../src/canvas/bands'
import { currentWorkflow, withCurrentWorkflow } from '../src/project/project'
import { parseProject, serializeProject } from '../src/project/project-file'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { useWorkflowStore } from '../src/store/workflowStore'
import type { Workflow } from '../src/types'

const project = parseProject(JSON.stringify(example))
const plain = currentWorkflow(project)
const withLines = (kind: BandKind, ...at: number[]): Workflow =>
  at.reduce((w, x) => {
    const added = addLine(w, kind, x)
    if (!added) throw new Error(`no room at ${x}`)
    return added.workflow
  }, plain)
const shape = (w: Workflow, kind: BandKind = 'stages') => w[kind]?.map((b) => [b.name, b.from])

describe.each(['stages', 'lanes'] as const)('%s', (kind) => {
  const word = kind === 'stages' ? 'Stage' : 'Swimlane'

  it('the first line makes two bands', () => {
    expect(shape(withLines(kind, 100.4), kind)).toEqual([[`${word} 1`, undefined], [`${word} 2`, 100]])
    expect(plain[kind]).toBeUndefined()
  })

  it('a later line splits the band it lands in, and the part before it keeps the name', () => {
    expect(shape(withLines(kind, 300, 100), kind)).toEqual([[`${word} 1`, undefined], [`${word} 3`, 100], [`${word} 2`, 300]])
  })

  it('a moved line stops short of its neighbours', () => {
    const w = withLines(kind, 100, 300, 500)
    const id = w[kind]![2].id
    expect(moveLine(w, kind, id, 9999)[kind]![2].from).toBe(500 - MIN_BAND)
    expect(moveLine(w, kind, id, -9999)[kind]![2].from).toBe(100 + MIN_BAND)
    expect(moveLine(w, kind, id, 250)[kind]![2].from).toBe(250)
  })

  it('removing a line joins its band to the one before; removing the last leaves nothing behind', () => {
    const w = withLines(kind, 100, 300)
    const one = removeLine(w, kind, w[kind]![1].id)
    expect(shape(one, kind)).toEqual([[`${word} 1`, undefined], [`${word} 3`, 300]])
    expect(removeLine(one, kind, one[kind]![1].id)).toEqual(plain)
  })
})

describe('lines', () => {
  it('are refused where there is no room', () => {
    expect(addLine(withLines('stages', 100, 170), 'stages', 130)).toBeNull()
  })

  it('stay clear of a line they are dropped next to', () => {
    expect(shape(withLines('stages', 100, 101))).toEqual([['Stage 1', undefined], ['Stage 2', 100], ['Stage 3', 100 + MIN_BAND]])
  })

  it('the first band has no line to move or remove', () => {
    const w = withLines('stages', 100)
    expect(moveLine(w, 'stages', 'stage-1', 50)).toBe(w)
    expect(removeLine(w, 'stages', 'stage-1')).toBe(w)
  })

  it('a drag ends as an added, moved, removed or cancelled line', () => {
    const w = withLines('stages', 100)
    expect(shape(applyDrag(w, { kind: 'stages', id: null, at: 300 }))).toHaveLength(3)
    expect(applyDrag(w, { kind: 'stages', id: null, at: null })).toBe(w)
    expect(applyDrag(w, { kind: 'stages', id: 'stage-2', at: 150 }).stages![1].from).toBe(150)
    expect(applyDrag(w, { kind: 'stages', id: 'stage-2', at: null })).toEqual(plain)
  })

  it('added without dragging go in the middle of the widest band in view', () => {
    expect(middleOfWidestBand(undefined, 0, 400)).toBe(200)
    expect(middleOfWidestBand(withLines('stages', 100, 5000).stages, 0, 400)).toBe(250)
  })
})

it('a band can be renamed, but not to nothing', () => {
  const w = renameBand(withLines('lanes', 100), 'lanes', 'lane-1', '  Broker ')
  expect(w.lanes![0].name).toBe('Broker')
  expect(renameBand(w, 'lanes', 'lane-1', '  ')).toBe(w)
})

describe('in the project', () => {
  const divided = addLine(withLines('stages', 100, 300), 'lanes', 80)!.workflow

  it('are saved in the file and come back the same', () => {
    const saved = withCurrentWorkflow(project, divided)
    const opened = parseProject(serializeProject(saved))
    expect(opened).toEqual(saved)
    expect(currentWorkflow(opened)).toEqual(divided)
  })

  it('are gone from the project once the last line is removed', () => {
    expect(withCurrentWorkflow(withCurrentWorkflow(project, divided), plain)).toEqual(project)
  })

  it.each([
    ['not a list', {}, 'currentState.stages must be a list'],
    ['a first band with a line', [{ id: 'a', name: 'A', from: 5 }], 'must not have a from'],
    ['a later band without a line', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', from: null }], 'stages[2] needs from as a number'],
    ['lines out of order', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', from: 9 }, { id: 'c', name: 'C', from: 9 }], 'must start after the one before'],
    ['no name', [{ id: 'a' }], 'needs a name'],
  ])('a file with %s is refused', (_what, stages, message) => {
    const file = JSON.parse(serializeProject(project)) as { currentState: object }
    file.currentState = { ...file.currentState, stages }
    expect(() => parseProject(JSON.stringify(file))).toThrow(message)
  })

  it('never change a run', async () => {
    const run = (w: Workflow) => runWorkflow(w, { replications: 3 }, inThreadExecutor, 1)
    expect(await run(divided)).toEqual(await run(plain))
  })
})

describe('undo', () => {
  beforeEach(() => useWorkflowStore.getState().loadProject(project))

  it('takes back a line, and redo puts it in again', () => {
    const { setWorkflow, undo, redo } = useWorkflowStore.getState()
    const next = withLines('stages', 100)
    setWorkflow(next, { description: 'Add a stage line' })
    undo()
    expect(useWorkflowStore.getState().project).toEqual(project)
    redo()
    expect(useWorkflowStore.getState().workflow.stages).toEqual(next.stages)
  })
})
