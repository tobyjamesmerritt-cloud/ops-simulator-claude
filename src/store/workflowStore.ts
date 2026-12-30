import { create } from 'zustand'
import type { Workflow } from '../types'
import { currentWorkflow, emptyProject, withCurrentWorkflow, type Project } from '../project/project'
import { EMPTY_HISTORY, endTyping, record, redo, undo, type EditNote, type History } from '../project/history'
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
  /** Goes up each time a whole project is loaded, so the canvas redraws it. */
  loadRevision: number
  selectedNodeId: string | null
  /** Goes up each time a box's properties are asked for, so the Inspector shows where they are. */
  propertiesRevision: number
  /** Every edit since the project was opened, for undo and redo. */
  history: History
  /** What the last undo or redo did, e.g. "Undid: Add step “New step”". Cleared by the next edit. */
  lastStep: string | null

  /**
   * Replaces the current state map and run settings; the rest of the project stays. The
   * note is required, so that no kind of edit can be left out of undo.
   */
  setWorkflow: (workflow: Workflow, note: EditNote) => void
  setProjectName: (name: string) => void
  undo: () => void
  redo: () => void
  /** Call when a box is left: typing in it again is a new edit. */
  endTyping: () => void
  /** Replaces the project with a new or opened one, starts a new history, and redraws the canvas. */
  loadProject: (project: Project) => void
  selectNode: (id: string | null) => void
  /** Selects a box and draws attention to its settings. */
  openProperties: (id: string) => void
}

/** The state after an edit. An edit that changes nothing leaves the state as it is. */
function edited(s: WorkflowState, project: Project, note: EditNote): Partial<WorkflowState> {
  const history = record(s.history, s.project, project, note, new Date().toISOString())
  return history === s.history ? {} : { project, workflow: currentWorkflow(project), history, lastStep: null }
}

/** The state after an undo or redo. A step that is no longer on the map is not selected. */
function stepped(s: WorkflowState, project: Project, history: History, lastStep: string): Partial<WorkflowState> {
  const workflow = currentWorkflow(project)
  const stillThere = workflow.nodes.some((n) => n.id === s.selectedNodeId)
  return { project, workflow, history, lastStep, selectedNodeId: stillThere ? s.selectedNodeId : null }
}

export const useWorkflowStore = create<WorkflowState>((set) => ({
  project: DEFAULT_PROJECT,
  workflow: currentWorkflow(DEFAULT_PROJECT),
  loadRevision: 0,
  selectedNodeId: null,
  propertiesRevision: 0,
  history: EMPTY_HISTORY,
  lastStep: null,

  setWorkflow: (workflow, note) => set((s) => edited(s, withCurrentWorkflow(s.project, workflow), note)),
  setProjectName: (name) =>
    set((s) => edited(s, { ...s.project, name }, { description: `Rename the project to “${name}”`, box: 'project name' })),
  undo: () => set((s) => {
    const step = undo(s.history)
    return step ? stepped(s, step.edit.before, step.history, `Undid: ${step.edit.description}`) : {}
  }),
  redo: () => set((s) => {
    const step = redo(s.history)
    return step ? stepped(s, step.edit.after, step.history, `Redid: ${step.edit.description}`) : {}
  }),
  endTyping: () => set((s) => {
    const history = endTyping(s.history)
    return history === s.history ? {} : { history }
  }),
  loadProject: (project) =>
    set((s) => ({
      project, workflow: currentWorkflow(project), loadRevision: s.loadRevision + 1, selectedNodeId: null,
      history: EMPTY_HISTORY, lastStep: null,
    })),
  selectNode: (id) => set({ selectedNodeId: id }),
  openProperties: (id) => set((s) => ({ selectedNodeId: id, propertiesRevision: s.propertiesRevision + 1 })),
}))
