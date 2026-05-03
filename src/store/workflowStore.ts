import { create } from 'zustand'
import type { Workflow, SimulationStatus, NodeQueueDepth, NodeFailState } from '../types'

const DEFAULT_WORKFLOW: Workflow = {
  version: '1.0',
  nodes: [],
  connections: [],
  settings: { granularity: 'hour', speed: 1, runDuration: 100 },
}

interface WorkflowState {
  workflow: Workflow
  selectedNodeId: string | null
  simulationStatus: SimulationStatus
  currentTick: number
  queueDepths: NodeQueueDepth
  failStates: NodeFailState

  setWorkflow: (workflow: Workflow) => void
  selectNode: (id: string | null) => void
  setSimulationStatus: (status: SimulationStatus) => void
  setCurrentTick: (tick: number) => void
  updateQueueDepth: (nodeId: string, depth: number) => void
  setFailState: (nodeId: string, failed: boolean) => void
  resetSimulation: () => void
}

export const useWorkflowStore = create<WorkflowState>((set) => ({
  workflow: DEFAULT_WORKFLOW,
  selectedNodeId: null,
  simulationStatus: 'idle',
  currentTick: 0,
  queueDepths: {},
  failStates: {},

  setWorkflow: (workflow) => set({ workflow }),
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
