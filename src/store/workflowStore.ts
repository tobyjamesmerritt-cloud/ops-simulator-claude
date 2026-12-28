import { create } from 'zustand'
import type { Workflow } from '../types'
import { DEFAULT_SHRINKAGE_PERCENT } from '../utils/shrinkage-setting'

const DEFAULT_WORKFLOW: Workflow = {
  version: '1.0',
  nodes: [],
  connections: [],
  settings: { granularity: 'hour', speed: 1, runDuration: 100, shrinkagePercent: DEFAULT_SHRINKAGE_PERCENT },
}

interface WorkflowState {
  workflow: Workflow
  /** Goes up each time a whole workflow is loaded, so the canvas redraws it. */
  loadRevision: number
  selectedNodeId: string | null

  setWorkflow: (workflow: Workflow) => void
  /** Replaces the workflow with one opened from a file, and redraws the canvas. */
  loadWorkflow: (workflow: Workflow) => void
  selectNode: (id: string | null) => void
}

export const useWorkflowStore = create<WorkflowState>((set) => ({
  workflow: DEFAULT_WORKFLOW,
  loadRevision: 0,
  selectedNodeId: null,

  setWorkflow: (workflow) => set({ workflow }),
  loadWorkflow: (workflow) =>
    set((s) => ({ workflow, loadRevision: s.loadRevision + 1, selectedNodeId: null })),
  selectNode: (id) => set({ selectedNodeId: id }),
}))
