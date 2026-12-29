import type { TeamShift } from '../project/project'
import type { CurveSpec } from '../simulation/des/curves'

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

/** One map with its run settings: what the editor changes and a run needs. Saved inside a Project (src/project). */
export interface Workflow {
  nodes: WorkflowNode[]
  connections: Connection[]
  settings: {
    granularity: 'minute' | 'hour' | 'day'
    speed: 1 | 2 | 5 | 10 | 50
    runDuration: number
    /** Calendar date the run starts on, "YYYY-MM-DD" (SIM-58). Optional so older files still open. */
    startDate?: string
    /**
     * Paid time not available for work, as a percentage (SIM-45). Optional so files saved
     * before it still open; missing means DEFAULT_SHRINKAGE_PERCENT.
     */
    shrinkagePercent?: number
    /** When people work, for every step without its own hours (SIM-112). Missing means DEFAULT_WORKING_HOURS. */
    workingHours?: TeamShift
  }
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
  /** This step's own working hours (SIM-112). Missing means it uses the ones in the settings. */
  workingHours?: TeamShift
}

export interface InputParams {
  demandRate: number
  demandUnit: 'hour' | 'day'
  demandProfile: 'flat'
  startTime: number
}
