import { create } from 'zustand'
import type { Workflow, SimulationStatus, NodeQueueDepth, NodeFailState } from '../types'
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
  simulationStatus: SimulationStatus
  currentTick: number
  queueDepths: NodeQueueDepth
  failStates: NodeFailState

  setWorkflow: (workflow: Workflow) => void
  /** Replaces the workflow with one opened from a file, and redraws the canvas. */
  loadWorkflow: (workflow: Workflow) => void
  selectNode: (id: string | null) => void
  setSimulationStatus: (status: SimulationStatus) => void
  setCurrentTick: (tick: number) => void
  updateQueueDepth: (nodeId: string, depth: number) => void
  setFailState: (nodeId: string, failed: boolean) => void
  resetSimulation: () => void
}

export const useWorkflowStore = create<WorkflowState>((set) => ({
  workflow: DEFAULT_WORKFLOW,
  loadRevision: 0,
  selectedNodeId: null,
  simulationStatus: 'idle',
  currentTick: 0,
  queueDepths: {},
  failStates: {},

  setWorkflow: (workflow) => set({ workflow }),
  loadWorkflow: (workflow) =>
    set((s) => ({ workflow, loadRevision: s.loadRevision + 1, selectedNodeId: null })),
  selectNode: (id) => set({ selectedNodeId: id }),
  setSimulationStatus: (status) => set({ simulationStatus: status }),
  setCurrentTick: (tick) => set({ currentTick: tick }),
  updateQueueDepth: (nodeId, depth) =>
    set((s) => ({ queueDepths: { ...s.queueDepths, [nodeId]: depth } })),
  setFailState: (nodeId, failed) =>
    set((s) => ({ failStates: { ...s.failStates, [nodeId]: failed } })),
  resetSimulation: () =>
    set({ simulationStatus: 'idle', currentTick: 0, queueDepths: {}, failStates: {} }),
}))
