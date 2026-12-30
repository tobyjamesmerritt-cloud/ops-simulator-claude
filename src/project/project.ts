/**
 * The project: everything one saved file holds (REQ-064). One operation, with its teams,
 * its work types, the current state map and any future states beside it.
 *
 * `docs/schema.md` describes the same thing for people. Keep the two in step.
 */
import type { CurveSpec } from '../simulation/des/curves'
import type { Weekday } from '../simulation/des/calendar'
import type { Connection, Workflow, WorkflowNode } from '../types'

export const DEFAULT_PROJECT_NAME = 'Untitled project'

/** A period a team is on duty. An end earlier than the start runs past midnight. */
export interface TeamShift {
  /** Days the shift starts on. */
  days: Weekday[]
  /** "HH:MM", 00:00 to 23:59. */
  start: string
  /** "HH:MM", 00:00 to 24:00. */
  end: string
  /** In a team: how many of its people work this shift. Missing means all of them. */
  headcount?: number
}

/** People who do steps, called a role on screen. A team is a headcount, never a list of names (REQ-012). */
export interface Team {
  id: string
  name: string
  /** Everyone. When the shifts have a headcount of their own, this is their total. */
  headcount: number
  shifts: TeamShift[]
  /** Paid time not available for work, as a percentage. */
  shrinkagePercent: number
  /** Ids of steps whose work goes first, the most urgent first. Missing means the oldest item goes first. */
  goesFirst?: string[]
  /** Divides the people between two kinds of work. Missing means everyone does every step. */
  split?: TeamSplit
}

/** The first kind of work is done by a share of the people on duty, and the rest by the others (REQ-048). */
export interface TeamSplit {
  /** What the first kind is called, e.g. "Calls". */
  name: string
  /** What the rest of the work is called, e.g. "Claims". */
  restName: string
  /** Ids of the steps of the first kind. */
  steps: string[]
  /** Percent of the people on duty: one for the whole week, or for each of 7 days, Monday first, 24 hours. */
  percent: number | number[][]
}

/** A kind of work with its own share of volume, touches and touch time (REQ-038). */
export interface WorkType {
  id: string
  name: string
  /** The group it is in. Missing means the first. */
  groupId?: string
  /** Percent of volume, for every input without a mix of its own. All work types of a group together total exactly 100. */
  sharePercent: number
  /** How many times someone works on it, on average. */
  touches: number
  /** Hands-on minutes for the whole piece of work, as a curve. */
  touchTime: CurveSpec
  /**
   * When this work should be closed, in days from the start. An aim to compare results
   * with; a run never uses it. NaN is an empty box.
   */
  target?: { halfClosedDays: number; mostClosedDays: number }
}

/** Work types that belong together, such as calls or claims. Work of one group can create work of another (REQ-048). */
export interface WorkTypeGroup {
  id: string
  name: string
}

/** Work that ends early, after one touch with a time of its own. Taken equally from every work type of a group. */
export interface ClosedWithoutPayment {
  /** The group it is taken from. Missing means the first. */
  groupId?: string
  /** Percent of the volume of that group. */
  sharePercent: number
  /** Hands-on minutes to close it. */
  touchTime: CurveSpec
  /** Step that closes it. Empty means the map's only step. */
  stepId: string
  /** End point it leaves by. Empty means the map's only end point. */
  endId: string
}

/** Somebody work can wait on, such as the customer or a vendor (REQ-042). Never a person's name. */
export interface Party {
  id: string
  name: string
}

/** One stage or swimlane: the part of the map from its line to the next one. */
export interface Band {
  id: string
  name: string
  /** Where its line is: x for a stage, y for a swimlane. The first band has no line. */
  from?: number
}

/** The value stream map. An object, so milestones can sit beside the steps later. */
export interface ProjectMap {
  nodes: WorkflowNode[]
  connections: Connection[]
  /** Left to right. Optional so older files still open; missing means the map is not divided. */
  stages?: Band[]
  /** Swimlanes, top to bottom. Missing means the map is not divided. */
  lanes?: Band[]
}

/**
 * One difference from the current state. SIM-81 defines the kinds. Until then the app
 * makes none, and keeps any it finds in a file exactly as they are.
 */
export interface Change {
  kind: string
  [detail: string]: unknown
}

/**
 * A future state is stored as changes, not as a copy of the map, so that correcting a
 * number in the current state carries through to every future state.
 */
export interface FutureState {
  id: string
  name: string
  changes: Change[]
}

export interface Project {
  name: string
  teams: Team[]
  workTypes: WorkType[]
  /** Optional so older files still open; missing means all work types are one group. */
  workTypeGroups?: WorkTypeGroup[]
  /** Optional so older files still open; missing means no work closes early. */
  closedWithoutPayment?: ClosedWithoutPayment
  /** Who work can wait on. Optional so older files still open; missing means DEFAULT_PARTIES. */
  parties?: Party[]
  currentState: ProjectMap
  futureStates: FutureState[]
  /** Run settings, shared by every state so that comparisons are like for like. */
  settings: Workflow['settings']
}

export function emptyProject(settings: Workflow['settings']): Project {
  return {
    name: DEFAULT_PROJECT_NAME,
    teams: [],
    workTypes: [],
    currentState: { nodes: [], connections: [] },
    futureStates: [],
    settings: { ...settings },
  }
}

/** The part of the project that the map editor and the run use: the current state, the roles, the work types and the settings. */
export function currentWorkflow(project: Project): Workflow {
  return {
    nodes: project.currentState.nodes,
    connections: project.currentState.connections,
    ...(project.currentState.stages && { stages: project.currentState.stages }),
    ...(project.currentState.lanes && { lanes: project.currentState.lanes }),
    ...(project.teams.length > 0 && { teams: project.teams }),
    ...(project.workTypes.length > 0 && { workTypes: project.workTypes }),
    ...(project.workTypeGroups && { workTypeGroups: project.workTypeGroups }),
    ...(project.closedWithoutPayment && { closedWithoutPayment: project.closedWithoutPayment }),
    ...(project.parties && { parties: project.parties }),
    settings: project.settings,
  }
}

/** Puts an edited current state, work types and settings back, leaving the rest of the project alone. */
export function withCurrentWorkflow(project: Project, workflow: Workflow): Project {
  const { closedWithoutPayment: _old, parties: _oldParties, workTypeGroups: _oldGroups, ...rest } = project
  const { stages: _oldStages, lanes: _oldLanes, ...map } = project.currentState
  return {
    ...rest,
    teams: workflow.teams ?? project.teams,
    workTypes: workflow.workTypes ?? project.workTypes,
    ...(workflow.workTypeGroups && { workTypeGroups: workflow.workTypeGroups }),
    ...(workflow.closedWithoutPayment && { closedWithoutPayment: workflow.closedWithoutPayment }),
    ...(workflow.parties && { parties: workflow.parties }),
    currentState: {
      ...map,
      nodes: workflow.nodes,
      connections: workflow.connections,
      ...(workflow.stages && { stages: workflow.stages }),
      ...(workflow.lanes && { lanes: workflow.lanes }),
    },
    settings: workflow.settings,
  }
}
