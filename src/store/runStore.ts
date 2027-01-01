/**
 * Run state for the Run button: start a run of the current workflow, report progress,
 * cancel it, and keep the outcome (ranges, or the reasons the workflow cannot run).
 *
 * The engine runs through the run service (src/run): compile → replications in Web
 * Workers → P10 / P50 / P90 ranges. Only the latest run may write its result: a run that
 * was cancelled or replaced by a newer one is ignored when it finishes.
 */
import { create } from 'zustand'
import type { Workflow } from '../types'
import { runWorkflow, type ChunkExecutor, type RunOptions, type RunOutcome } from '../run/run-workflow'
import { workerExecutor, defaultParallelism } from '../run/worker-executor'

export type RunPhase = 'idle' | 'running' | 'done' | 'invalid' | 'failed' | 'cancelled'

export interface RunState {
  phase: RunPhase
  /** Replications finished so far, and in total (0 / 0 before the first progress report). */
  done: number
  total: number
  /** Present when phase is 'done' or 'invalid'. */
  outcome: RunOutcome | null
  /** Present when phase is 'failed'. */
  message: string | null
  /** What the last run was started with, to run it again with a change. */
  ran: { workflow: Workflow; options: RunOptions } | null

  /** Starts a run of `workflow`. Any run already going is cancelled first. */
  start: (workflow: Workflow, options?: StartOptions) => Promise<void>
  /** Cancels the current run, if any. */
  cancel: () => void
  /** Clears the result (back to idle). Cancels a run that is going. */
  reset: () => void
}

export interface StartOptions extends RunOptions {
  /** Where chunks run. Default: Web Workers (in this thread where there are none). */
  executor?: ChunkExecutor
  /** Chunks to split the replications into. Default: one per spare core. */
  parts?: number
}

const IDLE = { phase: 'idle' as const, done: 0, total: 0, outcome: null, message: null, ran: null }

export const createRunStore = () => {
  let controller: AbortController | null = null
  let runId = 0

  return create<RunState>((set) => ({
    ...IDLE,

    start: async (workflow, options = {}) => {
      controller?.abort()
      const mine = ++runId
      const ctrl = new AbortController()
      controller = ctrl
      const { executor = workerExecutor, parts = defaultParallelism(), ...runOptions } = options
      set({ ...IDLE, phase: 'running', ran: { workflow, options: runOptions } })

      try {
        const outcome = await runWorkflow(workflow, runOptions, executor, parts, {
          signal: ctrl.signal,
          onProgress: (done, total) => {
            if (mine === runId && !ctrl.signal.aborted) set({ done, total })
          },
        })
        if (mine !== runId || ctrl.signal.aborted) return
        set({ phase: outcome.status === 'done' ? 'done' : 'invalid', outcome })
      } catch (e) {
        if (mine !== runId) return
        if (ctrl.signal.aborted) set({ phase: 'cancelled' })
        else set({ phase: 'failed', message: e instanceof Error ? e.message : String(e) })
      } finally {
        if (mine === runId) controller = null
      }
    },

    cancel: () => {
      if (!controller) return
      controller.abort()
      controller = null
      // Invalidate the run so its late result is ignored, and show it as cancelled now.
      runId++
      set({ phase: 'cancelled' })
    },

    reset: () => {
      controller?.abort()
      controller = null
      runId++
      set({ ...IDLE })
    },
  }))
}

export const useRunStore = createRunStore()

/** The trial run of a change, apart from the run it is compared with (SIM-146). */
export const useTrialStore = createRunStore()
