/**
 * Run service: compiles the canvas workflow and runs its replications, split into chunks
 * that can run in parallel (one Web Worker per chunk in the browser, see worker-executor.ts).
 *
 * Determinism: replication i always uses seed baseSeed + i, whichever chunk runs it, and
 * the chunks are merged by replication number. So the answer is identical however many
 * workers ran it, and identical to `runReplications` on the compiled model.
 *
 * Workers receive the workflow (plain JSON), not the compiled model: the model holds
 * sampling functions, which cannot be sent to a worker. Each chunk compiles it again;
 * compiling is deterministic and cheap.
 *
 * This lives outside src/simulation because it uses the canvas compiler.
 */
import type { Party, Team } from '../project/project'
import type { ArrivalShape, Workflow } from '../types'
import { volumesPer } from '../utils/arrival-volumes'
import { workTypeName, workTypesOf } from '../utils/work-types'
import { groupResults, type GroupResult } from './group-results'
import { peopleResults, roleCrew, stepCrew, type PeopleResult } from './people-results'
import { workingHoursOf, type WorkingHours } from '../utils/working-hours'
import { runLengthMinutes } from '../utils/run-period'
import { compileWithChange, type RunChange } from '../fix/levers'
import type { CompileIssue, CompileResult, StepLimit } from '../utils/compile-workflow'
import {
  DEFAULT_REPLICATIONS,
  runReplication,
  summariseReplications,
  type NetworkSummary,
  type ReplicationConfig,
  type ReplicationRun,
} from '../simulation/des/run-summary'

export interface RunOptions {
  /** Number of replications. Default 30 (PRD §3). */
  replications?: number
  /** Replication i uses seed baseSeed + i. Default 1. */
  baseSeed?: number
  /** What is different from a day of the run on (SIM-146). The map itself stays as it is. */
  change?: RunChange
}

/** One chunk of work for a worker. Plain data (structured-cloneable). */
export interface ChunkRequest {
  workflow: Workflow
  options: RunOptions
  /** Replication numbers to run. */
  indices: number[]
}

export type ChunkResponse =
  | { ok: true; runs: ReplicationRun[] }
  | { ok: false; message: string }

/** What a worker sends: first that its code has loaded, then the answer for its chunk. */
export type WorkerMessage = { loaded: true } | ChunkResponse

/** Runs one chunk somewhere (this thread, a worker) and resolves with its runs. */
export type ChunkExecutor = (request: ChunkRequest, signal?: AbortSignal) => Promise<ReplicationRun[]>

export interface PerRun {
  openAtEnd: number[]
  finished: number[]
  /** Mean minutes from start to finish of finished items; NaN when none finished. */
  leadTime: number[]
  /** Of work sent outside. */
  cost: number[]
  /** Items held before full steps at the end. */
  held: number[]
  /** Share of their time that people work, by role id, or step id for a step with people of its own. */
  busy: Record<string, number[]>
}

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

function perRun(runs: ReplicationRun[], model: NonNullable<CompileResult['model']>): PerRun {
  const ownPeople = model.steps.filter((s) => s.team === undefined && !s.unlimited).map((s) => s.id)
  const each = (of: (r: ReplicationRun['result']) => number): number[] => [...runs].sort((a, b) => a.index - b.index).map((r) => of(r.result))
  return {
    openAtEnd: each((r) => r.workInProgressAtEnd),
    finished: each((r) => sum(Object.values(r.exited))),
    leadTime: each((r) => r.meanTimeInNetwork),
    cost: each((r) => sum(Object.values(r.steps).map((s) => s.divertedCost + (s.sentAwayCost ?? 0)))),
    held: each((r) => sum(Object.values(r.steps).map((s) => s.heldAtEnd))),
    busy: Object.fromEntries([
      ...(model.teams ?? []).map((t) => [t.id, each((r) => r.teams![t.id].utilisation)] as const),
      ...ownPeople.map((id) => [id, each((r) => r.steps[id].utilisation)] as const),
    ]),
  }
}

export type RunOutcome =
  | { status: 'invalid'; errors: CompileIssue[]; warnings: CompileIssue[] }
  | {
      status: 'done'
      summary: NetworkSummary
      warnings: CompileIssue[]
      /** Display label per source, step and exit id. */
      labels: Record<string, string>
      /** Figures of each repeat, in the order of the seeds, to compare two runs repeat by repeat. */
      perRun: PerRun
      /** Number of chunks the replications were split into. */
      chunks: number
      /** Shrinkage percentage the run assumed (SIM-45). */
      shrinkagePercent: number
      /** Hours worked: the shared setting, and what each step used (SIM-112). */
      workingHours: { shared: WorkingHours; byStep: Record<string, readonly WorkingHours[]> }
      /** The roles that do steps, for the results (SIM-53). */
      roles: Team[]
      /** The role of each step that has one, by step id. */
      roleOfStep: Record<string, string>
      /** What each role, and each step with its own people, got done (SIM-147). */
      people: PeopleResult
      /** Limits on new work, by step id (SIM-117). */
      limits: Record<string, StepLimit>
      /** Steps that send work outside after hours or for waiting, by step id (SIM-65). */
      sendOut: CompileResult['sendOut']
      /** Ids of the steps whose work is done by others. */
      outside: string[]
      /** Who work can wait on. */
      parties: readonly Party[]
      /** Name of each work type in the results. Work closed without payment is left out. */
      workTypeNames: Record<string, string>
      /** By group of work types. Empty when the project has one group only (SIM-136). */
      groups: GroupResult[]
      /** Inputs whose arrivals follow a shape, by input id (SIM-63). The rest arrive evenly. */
      arrivalShapes: Record<string, ArrivalShape>
      /** Inputs with a number of their own for each week or month, by input id. They are in `arrivalShapes` too. */
      arrivalVolumes: Record<string, 'week' | 'month'>
      /** Whether any input arrives evenly, day and night. */
    hasEvenArrivals: boolean
      /** The period the run covered. No start date in projects that never chose one. */
      period: { startDate?: string; minutes: number }
    }

/** Engine settings for a compiled workflow: run length from the canvas, overload rule per step. */
function replicationConfig(workflow: Workflow, options: RunOptions, overloadMultipleByStep: Record<string, number>): ReplicationConfig {
  return {
    duration: runLengthMinutes(workflow.settings),
    startDate: workflow.settings.startDate,
    replications: options.replications ?? DEFAULT_REPLICATIONS,
    baseSeed: options.baseSeed ?? 1,
    overloadMultipleByStep,
  }
}

/**
 * Splits replications 0 … n-1 into at most `parts` contiguous chunks of near-equal size
 * (sizes differ by at most one). Never returns an empty chunk.
 */
export function planChunks(replications: number, parts: number): number[][] {
  if (!(Number.isInteger(replications) && replications >= 1)) throw new Error('replications must be a whole number >= 1')
  if (!(Number.isInteger(parts) && parts >= 1)) throw new Error('parts must be a whole number >= 1')
  const k = Math.min(parts, replications)
  const out: number[][] = []
  let next = 0
  for (let c = 0; c < k; c++) {
    const size = Math.floor(replications / k) + (c < replications % k ? 1 : 0)
    out.push(Array.from({ length: size }, (_, j) => next + j))
    next += size
  }
  return out
}

/** Runs one chunk in this thread. Used by the worker and by the in-thread executor. */
export function runChunk(request: ChunkRequest): ChunkResponse {
  try {
    const compiled = compileWithChange(request.workflow, request.options.change)
    if (!compiled.model) {
      return { ok: false, message: `workflow has errors: ${compiled.errors.map((e) => e.message).join('; ')}` }
    }
    const cfg = replicationConfig(request.workflow, request.options, compiled.overloadMultiple)
    return { ok: true, runs: request.indices.map((i) => runReplication(compiled.model!, cfg, i)) }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}

/** Executor that runs chunks in this thread, one after another. For tests and as a fallback. */
export const inThreadExecutor: ChunkExecutor = async (request, signal) => {
  if (signal?.aborted) throw new DOMException('run cancelled', 'AbortError')
  const res = runChunk(request)
  if (!res.ok) throw new Error(res.message)
  return res.runs
}

/**
 * Compiles the workflow and, if it has no errors, runs its replications in `parts`
 * chunks through `execute`, then merges them into ranges. A workflow with errors is not
 * run. `onProgress` reports replications finished so far.
 */
export async function runWorkflow(
  workflow: Workflow,
  options: RunOptions,
  execute: ChunkExecutor,
  parts = 1,
  hooks: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<RunOutcome> {
  const compiled = compileWithChange(workflow, options.change)
  if (!compiled.model) return { status: 'invalid', errors: compiled.errors, warnings: compiled.warnings }

  const cfg = replicationConfig(workflow, options, compiled.overloadMultiple)
  const chunks = planChunks(cfg.replications!, parts)
  let done = 0
  hooks.onProgress?.(0, cfg.replications!)
  const results = await Promise.all(
    chunks.map(async (indices) => {
      const runs = await execute({ workflow, options, indices }, hooks.signal)
      done += runs.length
      hooks.onProgress?.(done, cfg.replications!)
      return runs
    }),
  )
  const inputs = workflow.nodes.filter((n) => n.type === 'input')
  const shapes = inputs.flatMap((n) => {
    const shape = n.params?.arrivalShape as ArrivalShape | undefined
    return shape?.hourly || shape?.weekly || volumesPer(n.params) ? [[n.id, shape ?? {}] as const] : []
  })
  const runs = results.flat()
  const { model } = compiled
  const crews = [
    ...compiled.roles.map((r) => roleCrew(r, model.steps.filter((s) => s.team === r.id).map((s) => s.id))),
    ...model.steps.filter((s) => s.team === undefined && !s.unlimited)
      .map((s) => stepCrew(s.id, compiled.labels[s.id] || s.id, s.servers ?? s.shifts![0].headcount, compiled.workingHours[s.id][0])),
  ]
  return {
    status: 'done',
    arrivalShapes: Object.fromEntries(shapes),
      arrivalVolumes: Object.fromEntries(inputs.flatMap((n) => { const per = volumesPer(n.params); return per ? [[n.id, per] as const] : [] })),
    hasEvenArrivals: shapes.length < inputs.length,
    summary: summariseReplications(model, cfg, runs),
    warnings: compiled.warnings,
    perRun: perRun(results.flat(), compiled.model),
    labels: compiled.labels,
    chunks: chunks.length,
    shrinkagePercent: compiled.shrinkagePercent,
    workingHours: { shared: workingHoursOf(workflow.settings), byStep: compiled.workingHours },
    roles: compiled.roles,
    roleOfStep: Object.fromEntries(model.steps.flatMap((s) => (s.team === undefined ? [] : [[s.id, s.team]]))),
    limits: compiled.limits,
    sendOut: compiled.sendOut,
    outside: compiled.outside,
    parties: compiled.parties,
    workTypeNames: Object.fromEntries(workTypesOf(workflow).map((t) => [t.id, workTypeName(t)])),
    groups: groupResults(workflow, runs.map((r) => r.result)),
    people: peopleResults(crews, compiled.outside, runs),
    period: { startDate: workflow.settings.startDate, minutes: cfg.duration },
  }
}
