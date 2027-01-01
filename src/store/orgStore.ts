/** The search for what holds the work up and for fixes that work (SIM-113). Only the latest search may write its result. */
import { create } from 'zustand'
import type { Done } from '../fix/compare'
import { findFixes, type Diagnosis } from '../fix/fixes'
import { runWorkflow, type ChunkExecutor, type RunOptions } from '../run/run-workflow'
import { defaultParallelism, workerExecutor } from '../run/worker-executor'
import type { Workflow } from '../types'

export interface OrgState {
  phase: 'idle' | 'running' | 'done' | 'failed'
  /** What is being tried. */
  step: string
  /** The map that was looked at. */
  workflow: Workflow | null
  /** The occupancy it aimed at, in percent. */
  target: number
  diagnosis: Diagnosis | null
  message: string
  start: (workflow: Workflow, options: RunOptions, before: Done, target: number, how?: { executor?: ChunkExecutor; parts?: number }) => Promise<void>
  cancel: () => void
}

const IDLE = { phase: 'idle' as const, step: '', workflow: null, target: 0, diagnosis: null, message: '' }

export const createOrgStore = () => {
  let controller: AbortController | null = null
  return create<OrgState>((set) => ({
    ...IDLE,
    start: async (workflow, { replications, baseSeed }, before, target, { executor = workerExecutor, parts = defaultParallelism() } = {}) => {
      controller?.abort()
      const mine = new AbortController()
      controller = mine
      const latest = (next: Partial<OrgState>): void => { if (!mine.signal.aborted) set(next) }
      set({ ...IDLE, phase: 'running', step: 'Looking for the problem', workflow, target })
      try {
        // The same seeds and repeats as the run on screen, so a difference comes from the fix.
        const diagnosis = await findFixes(workflow, before, target, async (w) => {
          mine.signal.throwIfAborted()
          return runWorkflow(w, { replications, baseSeed }, executor, parts, { signal: mine.signal })
        }, (step) => latest({ step }))
        latest({ phase: 'done', diagnosis })
      } catch (e) {
        latest({ phase: 'failed', message: e instanceof Error ? e.message : String(e) })
      }
    },
    cancel: () => {
      controller?.abort()
      set(IDLE)
    },
  }))
}

export const useOrgStore = createOrgStore()
