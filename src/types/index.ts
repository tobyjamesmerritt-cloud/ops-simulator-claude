import type { Band, ClosedWithoutPayment, Party, ProjectMap, Team, TeamShift, WorkType, WorkTypeGroup } from '../project/project'
import type { CurveSpec } from '../simulation/des/curves'

export interface WorkflowNode {
  id: string
  /** `wayin` and `wayout` are only found inside a sub-process: where work comes in, and one for each dot on its box. */
  type: 'input' | 'processor' | 'junction' | 'endpoint' | 'wayin' | 'wayout'
  position: { x: number; y: number }
  label: string
  params?: Record<string, unknown>
  /**
   * The step is a sub-process (SIM-129): this map says how its work is done, and the box has
   * no people or times of its own. One level deep, so nothing in here has an `inside`.
   */
  inside?: ProjectMap
}

export interface WayOutParams {
  /** The dot on the sub-process box that this work leaves by. */
  port: 'igo' | 'nigo' | 'escalate' | 'overflow'
}

export interface Connection {
  id: string
  fromNode: string
  /** `overflow` is the purple dot: work a step sends outside when it is full, closed or too slow (SIM-117, SIM-65). */
  fromPort: 'igo' | 'nigo' | 'escalate' | 'overflow' | 'claims' | 'merged'
  toNode: string
  toPort: 'claims' | 'flowA' | 'flowB'
}

/** One map with its work types and run settings: what the editor changes and a run needs. Saved inside a Project (src/project). */
export interface Workflow {
  /** Id of the sub-process box whose inside this is. Only while it is edited; never saved or run. */
  within?: string
  nodes: WorkflowNode[]
  connections: Connection[]
  /** Stages and swimlanes, for reading the map. A run never uses them (REQ-036, REQ-082). */
  stages?: Band[]
  lanes?: Band[]
  /** Roles: people that several steps can share (SIM-53). Missing or empty: every step has its own people. */
  teams?: Team[]
  /** Missing or empty: all work is alike. */
  workTypes?: WorkType[]
  /** Missing, or fewer than two: all work types are one group (SIM-136). */
  workTypeGroups?: WorkTypeGroup[]
  closedWithoutPayment?: ClosedWithoutPayment
  /** Who work can wait on. Missing means DEFAULT_PARTIES. */
  parties?: Party[]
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
    /** How weeks and months fit together (SIM-63). Missing means ordinary calendar months. */
    calendar?: WorkCalendar
  }
}

export interface WorkCalendar {
  /** Ordinary months, or months of whole weeks: how each 13-week quarter is split. */
  months: 'calendar' | '5-4-4' | '4-5-4' | '4-4-5'
  /** Month the year of whole weeks starts in, 1 to 12. */
  yearStart: number
}

/** "touch": one touch of the work type, from its touch time and touches. Or a curve in minutes. */
export type StepTime = 'touch' | CurveSpec

/** What happens to new work when everyone on a step has reached the limit (SIM-117). */
export type WhenFull = 'shareOut' | 'hold' | 'sendOutside'

/** The most new work a step takes, for each person on it. */
export interface NewWorkLimit {
  perPerson: number
  per: 'day' | 'week'
  whenFull: WhenFull
  /** Cost of each item sent outside. Kept, but not used, with the other choices. */
  costPerItem: number
}

/**
 * Work the step sends outside, by the purple dot, for another reason than its limit (SIM-65, SIM-137):
 * it arrives while nobody is on duty, or it has waited too long.
 */
export interface SendOut {
  afterHours: boolean
  /** Minutes in the queue before an item leaves. 0 means it never waits. Missing means it is never sent for waiting. */
  longestWait?: number
  /** By work type id: its own longest wait, or never sent outside at all. A type not listed is like the rest. */
  byType?: Record<string, number | 'never'>
  /** Used unless the limit on new work sends work outside too; then its cost counts for both. */
  costPerItem: number
}

/** Finished work of other groups ends at this step, and new work of `groupId` takes its place (SIM-136). */
export interface CreatesWork {
  groupId: string
  /** Ids of work types that end here without creating anything. */
  except: string[]
  /** End point those leave by. Empty means the map's only one. */
  endId: string
}

export interface ProcessorParams {
  /** The role that does this step (SIM-53). `staffCount` and `workingHours` are then kept but not used. */
  teamId?: string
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
  /** Handle time for some work types, by work type id (SIM-54). A type not listed takes the step's handle time. */
  timeByType?: Record<string, StepTime>
  /** This step's own working hours (SIM-112). Missing means it uses the ones in the settings. */
  workingHours?: TeamShift
  /** Missing means the step takes all the work it gets. */
  newWorkLimit?: NewWorkLimit
  /** Missing means that work is not sent outside after hours or for waiting. */
  sendOut?: SendOut
  /**
   * The work is done by others, such as a vendor (SIM-117). They are never short of people,
   * so only the handle time counts, around the clock; the people and hours are not used.
   */
  outside?: boolean
  /** Outside steps only: the party the work waits on (SIM-57). Missing means DEFAULT_OUTSIDE_PARTY. */
  waitingOn?: string
  /** Outside steps only: why it waits, for the results. Missing or empty means the name of the step. */
  pendingReason?: string
  /** Outside steps only: percent of the work that needs the step. The rest goes straight on. Missing means 100. */
  needsPercent?: number
  /** The same for some work types, by work type id. A type not listed takes `needsPercent`. */
  needsByType?: Record<string, number>
  /** Missing means finished work goes on as it is. */
  creates?: CreatesWork
}

/**
 * When work arrives, as relative weights that never change the average volume (SIM-63).
 * A missing part is even.
 */
export interface ArrivalShape {
  /** 24 weights, one per hour of the day, midnight first. */
  hourly?: number[]
  /** 7 weights, Monday first. */
  weekly?: number[]
}

export type ArrivalUnit = 'hour' | 'day' | 'week' | 'month'

/** A number for each week or month, the same every year. */
export interface ArrivalVolumes {
  per: 'week' | 'month'
  /** 52 numbers, the first week of the year first, or 12 numbers, January first. */
  values: number[]
}

export interface InputParams {
  demandRate: number
  demandUnit: ArrivalUnit
  /** Used instead of `demandRate`. Missing means the same average all year. */
  volumes?: ArrivalVolumes
  demandProfile: 'flat'
  startTime: number
  /** Optional so older files still open; missing means evenly, day and night. */
  arrivalShape?: ArrivalShape
  /**
   * This input's own share of each work type, in percent by work type id. Together they total
   * exactly 100; a type not listed is 0. Missing means the shares on the Work types screen.
   */
  workTypeMix?: Record<string, number>
  /** The group of work types this input brings in. Missing means the first. */
  groupId?: string
}
