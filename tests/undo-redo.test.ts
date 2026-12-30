/** Undo and redo (REQ-017, SIM-51): every edit can be stepped back and forward exactly. */
import { addGroup, addRole, removeRole } from '../src/utils/roles'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  addNode, connect, describeItems, joinExits, moveNode, reconnect, removeConnections, removeNodes, splitStep, updateNode,
} from '../src/canvas/workflow-edit'
import { undoKey } from '../src/project/history'
import { emptyProject, type Project } from '../src/project/project'
import { useWorkflowStore } from '../src/store/workflowStore'
import type { Workflow } from '../src/types'
import { withPeriod } from '../src/utils/run-period'
import { addWorkType, NEW_CLOSED_WITHOUT_PAYMENT, removeWorkType, setClosedWithoutPayment, updateWorkType } from '../src/utils/work-types'
import { AROUND_THE_CLOCK } from '../src/utils/working-hours'

const store = () => useWorkflowStore.getState()
const edit = (change: (w: Workflow) => Workflow, description = 'Edit', box?: string): void =>
  store().setWorkflow(change(store().workflow), { description, box })
const connected = (w: Workflow, ...ends: [string, string, string, string]): Workflow => {
  const result = connect(w, ...ends)
  if (!result.ok) throw new Error(result.reason)
  return result.workflow
}
const label = (id: string): string | undefined => store().workflow.nodes.find((n) => n.id === id)?.label

beforeEach(() => store().loadProject(emptyProject({ granularity: 'day', speed: 1, runDuration: 5 })))

/** One of every kind of edit the app makes. */
const EVERY_KIND: readonly [string, () => void][] = [
  ['add an input', () => edit((w) => addNode(w, 'input', { x: 0, y: 0 }).workflow)],
  ['add a step', () => edit((w) => addNode(w, 'processor', { x: 200, y: 0 }).workflow)],
  ['add an end point', () => edit((w) => addNode(w, 'endpoint', { x: 400, y: 0 }).workflow)],
  ['add a second end point', () => edit((w) => addNode(w, 'endpoint', { x: 400, y: 200 }).workflow)],
  ['connect the input', () => edit((w) => connected(w, 'input-1', 'claims', 'step-1', 'claims'))],
  ['connect the end point', () => edit((w) => connected(w, 'step-1', 'igo', 'end-1', 'claims'))],
  ['move a line', () => edit((w) => {
    const result = reconnect(w, w.connections[1].id, 'step-1', 'igo', 'end-2', 'claims')
    if (!result.ok) throw new Error(result.reason)
    return result.workflow
  })],
  ['move a step', () => edit((w) => moveNode(w, 'step-1', { x: 250, y: 50 }))],
  ['give an input its own mix', () => edit((w) => updateNode(w, 'input-1', { params: { workTypeMix: {} } }))],
  ['rename a step', () => edit((w) => updateNode(w, 'step-1', { label: 'Review' }))],
  ['change a setting', () => edit((w) => updateNode(w, 'step-1', { params: { staffCount: 4 } }))],
  ['give a step its own hours', () => edit((w) => updateNode(w, 'step-1', { params: { workingHours: AROUND_THE_CLOCK } }))],
  ['make a role', () => edit((w) => addRole(w, 'step-1').workflow)],
  ['add a start time to it', () => edit((w) => addGroup(w, w.teams![0]))],
  ['delete the role', () => edit((w) => removeRole(w, 'role-1'))],
  ['split the work', () => edit((w) => splitStep(w, 'step-1'))],
  ['connect a second exit', () => edit((w) => connected(w, 'step-1', 'nigo', 'end-1', 'claims'))],
  ['use one exit', () => edit((w) => joinExits(w, 'step-1'))],
  ['change the shared hours', () => edit((w) => ({ ...w, settings: { ...w.settings, workingHours: AROUND_THE_CLOCK } }))],
  ['change shrinkage', () => edit((w) => ({ ...w, settings: { ...w.settings, shrinkagePercent: 20 } }))],
  ['change the run period', () => edit((w) => ({ ...w, settings: withPeriod(w.settings, '2027-01-04', 14) }))],
  ['add a work type', () => edit(addWorkType)],
  ['change a work type', () => edit((w) => updateWorkType(w, 'type-1', { touches: 2 }))],
  ['give a step a time for it', () => edit((w) => updateNode(w, 'step-1', { params: { timeByType: { 'type-1': 'touch' } } }))],
  ['turn on closed without payment', () => edit((w) => setClosedWithoutPayment(w, { ...NEW_CLOSED_WITHOUT_PAYMENT, stepId: 'step-1' }))],
  ['remove a work type', () => edit((w) => removeWorkType(w, 'type-1'))],
  ['rename the project', () => store().setProjectName('Auto')],
  ['delete a line', () => edit((w) => removeConnections(w, [w.connections[0].id]))],
  ['delete a step and its lines', () => edit((w) => removeNodes(w, ['step-1']))],
]

describe('undo and redo', () => {
  it('after 10 edits, undo to edit 3 and redo to edit 10 match each point exactly', () => {
    const points: Project[] = [structuredClone(store().project)]
    for (const [, make] of EVERY_KIND.slice(0, 10)) {
      make()
      points.push(structuredClone(store().project))
    }
    for (let n = 9; n >= 3; n--) {
      store().undo()
      expect(store().project).toEqual(points[n])
    }
    for (let n = 4; n <= 10; n++) {
      store().redo()
      expect(store().project).toEqual(points[n])
    }
  })

  it('covers every kind of edit, one step each, all the way back and forward', () => {
    const points: Project[] = [structuredClone(store().project)]
    for (const [name, make] of EVERY_KIND) {
      make()
      expect(store().history.done.length, name).toBe(points.length)
      points.push(structuredClone(store().project))
    }
    for (let n = EVERY_KIND.length - 1; n >= 0; n--) {
      store().undo()
      expect(store().project, `undo: ${EVERY_KIND[n][0]}`).toEqual(points[n])
      expect(store().workflow.nodes).toBe(store().project.currentState.nodes)
    }
    for (let n = 1; n <= EVERY_KIND.length; n++) {
      store().redo()
      expect(store().project, `redo: ${EVERY_KIND[n - 1][0]}`).toEqual(points[n])
    }
  })

  it('does nothing at either end', () => {
    const start = store().project
    store().undo()
    store().redo()
    expect(store().project).toBe(start)
    expect(store().lastStep).toBeNull()
  })

  it('a new edit after an undo clears redo, and an edit that changes nothing does not', () => {
    edit((w) => addNode(w, 'input', { x: 0, y: 0 }).workflow)
    edit((w) => addNode(w, 'processor', { x: 0, y: 0 }).workflow)
    store().undo()
    edit((w) => moveNode(w, 'input-1', { x: 0, y: 0 }))
    expect(store().history.undone).toHaveLength(1)
    expect(store().history.done).toHaveLength(1)
    edit((w) => moveNode(w, 'input-1', { x: 5, y: 0 }))
    expect(store().history.undone).toHaveLength(0)
  })

  it('opening or starting a project starts a new history', () => {
    store().setProjectName('Old')
    store().loadProject(emptyProject(store().workflow.settings))
    expect(store().history.done).toHaveLength(0)
    store().undo()
    expect(store().project.name).toBe('Untitled project')
  })

  it('unselects a step that undo removes, and keeps the selection otherwise', () => {
    edit((w) => addNode(w, 'processor', { x: 0, y: 0 }).workflow)
    store().selectNode('step-1')
    edit((w) => updateNode(w, 'step-1', { label: 'Review' }))
    store().undo()
    expect(store().selectedNodeId).toBe('step-1')
    store().undo()
    expect(store().selectedNodeId).toBeNull()
  })
})

describe('typing', () => {
  const type = (text: string, box = 'step-1 name'): void =>
    edit((w) => updateNode(w, 'step-1', { label: text }), `Rename to “${text}”`, box)
  beforeEach(() => edit((w) => addNode(w, 'processor', { x: 0, y: 0 }).workflow))

  it('in one box is one edit, named after the final text', () => {
    for (const text of ['R', 'Re', 'Rev']) type(text)
    expect(store().history.done).toHaveLength(2)
    expect(store().history.done[1].description).toBe('Rename to “Rev”')
    store().undo()
    expect(label('step-1')).toBe('New step')
    store().redo()
    expect(label('step-1')).toBe('Rev')
  })

  it('is a new edit after leaving the box, in another box, or after an undo', () => {
    type('A')
    store().endTyping()
    type('AB')
    type('ABC', 'another box')
    expect(store().history.done).toHaveLength(4)
    store().undo()
    type('ABD', 'another box')
    store().undo()
    expect(label('step-1')).toBe('AB')
  })

  it('back to the starting text leaves no edit behind', () => {
    type('New ste')
    type('New step')
    expect(store().history.done).toHaveLength(1)
    type('New steps')
    store().undo()
    expect(label('step-1')).toBe('New step')
  })

  it('an emptied number box counts as one value, although it is stored as NaN', () => {
    const people = (n: number): void => edit((w) => updateNode(w, 'step-1', { params: { staffCount: n } }))
    people(NaN)
    people(NaN)
    expect(store().history.done).toHaveLength(2)
  })
})

describe('what each edit records', () => {
  it('its time and a short description, ready for a history list', () => {
    const before = Date.now()
    edit((w) => addNode(w, 'processor', { x: 0, y: 0 }).workflow, 'Add step “New step”')
    const [made] = store().history.done
    expect(made.description).toBe('Add step “New step”')
    expect(Date.parse(made.at)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(made.at)).toBeLessThanOrEqual(Date.now())
    store().undo()
    expect(store().lastStep).toBe('Undid: Add step “New step”')
  })

  it('names one node, and counts several', () => {
    const w = addNode(addNode(store().workflow, 'input', { x: 0, y: 0 }).workflow, 'processor', { x: 0, y: 0 }).workflow
    expect(describeItems(w, ['step-1'], ['a', 'b'])).toBe('step “New step”')
    expect(describeItems(w, ['step-1', 'input-1'])).toBe('2 boxes')
    expect(describeItems(w, [], ['a'])).toBe('a line')
    expect(describeItems(w, [], ['a', 'b'])).toBe('2 lines')
  })
})

describe('the keys', () => {
  const press = (key: string, held: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) =>
    undoKey({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...held })

  it('Ctrl+Z undoes; Ctrl+Y and Ctrl+Shift+Z redo; plain letters do neither', () => {
    expect(press('z', { ctrlKey: true })).toBe('undo')
    expect(press('z', { metaKey: true })).toBe('undo')
    expect(press('y', { ctrlKey: true })).toBe('redo')
    expect(press('Z', { ctrlKey: true, shiftKey: true })).toBe('redo')
    expect(press('z')).toBeNull()
    expect(press('y')).toBeNull()
    expect(press('z', { ctrlKey: true, altKey: true })).toBeNull()
  })
})
