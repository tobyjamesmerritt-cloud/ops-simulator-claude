import type { CurveSpec } from '../simulation/des/curves'

export interface Token {
  id: string
  createdTick: number
  state: 'queued' | 'processing' | 'complete' | 'failed'
}

export interface WorkflowNode {
  id: string
  type: 'input' | 'processor' | 'junction' | 'endpoint'
  position: { x: number; y: number }
  label: string
  params?: Record<string, unknown>
}

export interface Connection {
  id: string
  fromNode: string
  fromPort: 'igo' | 'nigo' | 'escalate' | 'claims' | 'merged'
  toNode: string
  toPort: 'claims' | 'flowA' | 'flowB'
}

export interface Workflow {
  version: string
  nodes: WorkflowNode[]
  connections: Connection[]
  settings: {
    granularity: 'minute' | 'hour' | 'day'
    speed: 1 | 2 | 5 | 10 | 50
    runDuration: number
    /**
     * Paid time not available for work, as a percentage (SIM-45). Optional so files saved
     * before it still open; missing means DEFAULT_SHRINKAGE_PERCENT.
     */
    shrinkagePercent?: number
  }
}

export interface EventLogEntry {
  tokenId: string
  event: 'created' | 'routed' | 'processed' | 'failed' | 'completed'
  nodeId: string
  tick: number
  timestamp: number
  queueDepth: number
}

export interface ProcessorParams {
  staffCount: number
  ratePerStaff: number
  meanHandleTime: number
  handleTimeDist: 'flat' | 'bell'
  nigoRate: number
  igoRate: number
  escalationRate: number
  reworkMultiplier: number
  failThreshold: number
  /**
   * Handle-time curve in minutes (SIM-41). Optional so older files still open; when set
   * it replaces meanHandleTime + handleTimeDist, and meanHandleTime is kept as its average.
   */
  handleTimeCurve?: CurveSpec
}

export interface InputParams {
  demandRate: number
  demandUnit: 'hour' | 'day'
  demandProfile: 'flat'
  startTime: number
}

export type NodeQueueDepth = Record<string, number>
export type NodeFailState = Record<string, boolean>
export type SimulationStatus = 'idle' | 'preparing' | 'running' | 'paused' | 'complete' | 'failed'
