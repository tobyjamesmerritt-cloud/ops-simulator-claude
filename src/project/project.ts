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
}

/** People who do steps. A team is a headcount, never a list of names (REQ-012). */
export interface Team {
  id: string
  name: string
  headcount: number
  shifts: TeamShift[]
  /** Paid time not available for work, as a percentage. */
  shrinkagePercent: number
}

/** A kind of work with its own share of volume, touches and touch time (REQ-038). */
export interface WorkType {
  id: string
  name: string
  /** Percent of volume. All work types together total exactly 100. */
  sharePercent: number
  /** How many times someone works on it, on average. */
  touches: number
  /** Hands-on minutes for the whole piece of work, as a curve. */
  touchTime: CurveSpec
}

/** The value stream map. An object, so stages and milestones can sit beside the steps later. */
export interface ProjectMap {
  nodes: WorkflowNode[]
  connections: Connection[]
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

/** The part of the project that the map editor and the run use: the current state and the settings. */
export function currentWorkflow(project: Project): Workflow {
  return {
    nodes: project.currentState.nodes,
    connections: project.currentState.connections,
    settings: project.settings,
  }
}

/** Puts an edited current state and settings back, leaving the rest of the project alone. */
export function withCurrentWorkflow(project: Project, workflow: Workflow): Project {
  return {
    ...project,
    currentState: { ...project.currentState, nodes: workflow.nodes, connections: workflow.connections },
    settings: workflow.settings,
  }
}
