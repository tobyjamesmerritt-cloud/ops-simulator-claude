import { create } from 'zustand'
import type { Workflow } from '../types'
import { currentWorkflow, emptyProject, withCurrentWorkflow, type Project } from '../project/project'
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

  /** Replaces the current state map and run settings; the rest of the project stays. */
  setWorkflow: (workflow: Workflow) => void
  setProjectName: (name: string) => void
  /** Replaces the project with a new or opened one, and redraws the canvas. */
  loadProject: (project: Project) => void
  selectNode: (id: string | null) => void
}

export const useWorkflowStore = create<WorkflowState>((set) => ({
  project: DEFAULT_PROJECT,
  workflow: currentWorkflow(DEFAULT_PROJECT),
  loadRevision: 0,
  selectedNodeId: null,

  setWorkflow: (workflow) => set((s) => ({ workflow, project: withCurrentWorkflow(s.project, workflow) })),
  setProjectName: (name) => set((s) => ({ project: { ...s.project, name } })),
  loadProject: (project) =>
    set((s) => ({ project, workflow: currentWorkflow(project), loadRevision: s.loadRevision + 1, selectedNodeId: null })),
  selectNode: (id) => set({ selectedNodeId: id }),
}))
