import { create } from 'zustand'
import type { Workflow } from '../types'
import { currentWorkflow, emptyProject, withCurrentWorkflow, type Project } from '../project/project'
import { EMPTY_HISTORY, endTyping, record, redo, undo, type Edit, type EditNote, type History } from '../project/history'
import { openMap, withOpenMap } from '../utils/sub-process'
import { DEFAULT_SHRINKAGE_PERCENT } from '../utils/shrinkage-setting'
import { DEFAULT_WORKING_HOURS } from '../utils/working-hours'

const DEFAULT_PROJECT = emptyProject({
  granularity: 'hour', speed: 1, runDuration: 100, shrinkagePercent: DEFAULT_SHRINKAGE_PERCENT,
  workingHours: DEFAULT_WORKING_HOURS,
})

interface WorkflowState {
  /** The whole project, as it is saved. */
  project: Project
  /**
   * The current state map and run settings, taken from `project`. Kept here so components
   * get a stable object. Only this store sets it, always together with `project`.
   */
  workflow: Workflow
  /** The sub-process whose inside is on screen, by the id of its box. Null is the main map. */
  openBoxId: string | null
  /** The map on screen: `workflow`, or the inside of the open sub-process with the same settings. */
  map: Workflow
  /** Goes up each time a whole project is loaded, so the canvas redraws it. */
  loadRevision: number
  selectedNodeId: string | null
  /** Goes up each time a box's properties are asked for, so the Inspector shows where they are. */
  propertiesRevision: number
  /** The part of the settings that was asked for: who works the step, or null for all of them. */
  propertiesPart: 'who' | null
  /** The role whose split is on screen below the map. */
  splitRoleId: string | null
  /** Every edit since the project was opened, for undo and redo. */
  history: History
  /** What the last undo or redo did, e.g. "Undid: Add step “New step”". Cleared by the next edit. */
  lastStep: string | null

  /**
   * Replaces the current state map and run settings; the rest of the project stays. The
   * note is required, so that no kind of edit can be left out of undo.
   */
  setWorkflow: (workflow: Workflow, note: EditNote) => void
  /** Puts back the map on screen after an edit to it. */
  setMap: (map: Workflow, note: EditNote) => void
  /** Shows the inside of a sub-process, or the main map with null. */
  openBox: (boxId: string | null) => void
  setProjectName: (name: string) => void
  undo: () => void
  redo: () => void
  /** Call when a box is left: typing in it again is a new edit. */
  endTyping: () => void
  /** Replaces the project with a new or opened one, starts a new history, and redraws the canvas. */
  loadProject: (project: Project) => void
  selectNode: (id: string | null) => void
  showSplit: (roleId: string | null) => void
  /** Selects a box and draws attention to its settings. */
  openProperties: (id: string, part?: 'who') => void
}

/** The project with the parts taken from it. A sub-process that is gone gives the main map. */
function shown(project: Project, boxId: string | null): Pick<WorkflowState, 'project' | 'workflow' | 'openBoxId' | 'map'> {
  const workflow = currentWorkflow(project)
  const map = openMap(workflow, boxId)
  return { project, workflow, openBoxId: map.within ?? null, map }
}

/** The state after an edit. An edit that changes nothing leaves the state as it is. */
function edited(s: WorkflowState, project: Project, note: EditNote): Partial<WorkflowState> {
  const history = record(s.history, s.project, project, note, new Date().toISOString())
  return history === s.history ? {} : { ...shown(project, s.openBoxId), history, lastStep: null }
}

/** The state after an undo or redo, on the map where it shows. A step that is not on that map is not selected. */
function stepped(s: WorkflowState, project: Project, at: Edit['map'], history: History, lastStep: string): Partial<WorkflowState> {
  const view = shown(project, at === undefined ? s.openBoxId : at)
  const stillThere = view.map.nodes.some((n) => n.id === s.selectedNodeId)
  return { ...view, history, lastStep, selectedNodeId: stillThere ? s.selectedNodeId : null }
}

export const useWorkflowStore = create<WorkflowState>((set) => ({
  ...shown(DEFAULT_PROJECT, null),
  loadRevision: 0,
  selectedNodeId: null,
  propertiesRevision: 0,
  propertiesPart: null,
  splitRoleId: null,
  history: EMPTY_HISTORY,
  lastStep: null,

  setWorkflow: (workflow, note) => set((s) => edited(s, withCurrentWorkflow(s.project, workflow), note)),
  setMap: (map, note) =>
    set((s) => edited(s, withCurrentWorkflow(s.project, withOpenMap(s.workflow, map)), { ...note, map: s.openBoxId })),
  openBox: (boxId) => set((s) => {
    const view = shown(s.project, boxId)
    return view.openBoxId === s.openBoxId ? {} : { ...view, selectedNodeId: null }
  }),
  setProjectName: (name) =>
    set((s) => edited(s, { ...s.project, name }, { description: `Rename the project to “${name}”`, box: 'project name' })),
  undo: () => set((s) => {
    const step = undo(s.history)
    return step ? stepped(s, step.edit.before, step.edit.map, step.history, `Undid: ${step.edit.description}`) : {}
  }),
  redo: () => set((s) => {
    const step = redo(s.history)
    return step ? stepped(s, step.edit.after, step.edit.map, step.history, `Redid: ${step.edit.description}`) : {}
  }),
  endTyping: () => set((s) => {
    const history = endTyping(s.history)
    return history === s.history ? {} : { history }
  }),
  loadProject: (project) =>
    set((s) => ({
      ...shown(project, null), loadRevision: s.loadRevision + 1, selectedNodeId: null, splitRoleId: null,
      history: EMPTY_HISTORY, lastStep: null,
    })),
  selectNode: (id) => set({ selectedNodeId: id }),
  showSplit: (roleId) => set({ splitRoleId: roleId }),
  openProperties: (id, part) => set((s) => ({ selectedNodeId: id, propertiesPart: part ?? null, propertiesRevision: s.propertiesRevision + 1 })),
}))
