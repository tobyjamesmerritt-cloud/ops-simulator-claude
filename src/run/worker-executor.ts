/**
 * Browser executor: each chunk runs in its own Web Worker, so replications run in
 * parallel on several cores and the UI stays responsive. The worker is closed when its
 * chunk finishes, fails or is cancelled.
 *
 * Where Web Workers are not available, chunks run in this thread instead (same answer).
 */
import { inThreadExecutor, type ChunkExecutor, type ChunkResponse } from './run-workflow'
import type { ReplicationRun } from '../simulation/des/run-summary'

/** Most Web Workers a run starts (PO decision 2026-12-13: cores minus one, capped at 8). */
export const MAX_WORKERS = 8

/** Workers for a machine with this many cores: leaves one for the UI, at least 1, at most MAX_WORKERS. */
export function parallelismForCores(cores: number): number {
  const n = Number.isFinite(cores) && cores > 0 ? Math.floor(cores) : 2
  return Math.min(MAX_WORKERS, Math.max(1, n - 1))
}

/** Most workers to start at once on this machine. */
export function defaultParallelism(): number {
  return parallelismForCores(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 2)
}

export const workerExecutor: ChunkExecutor = (request, signal) => {
  if (typeof Worker === 'undefined') return inThreadExecutor(request, signal)
  return new Promise<ReplicationRun[]>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('run cancelled', 'AbortError'))
      return
    }
    const worker = new Worker(new URL('./run-worker.ts', import.meta.url), { type: 'module' })
    const finish = (): void => {
      signal?.removeEventListener('abort', onAbort)
      worker.terminate()
    }
    const onAbort = (): void => {
      finish()
      reject(new DOMException('run cancelled', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort)
    worker.onmessage = (event: MessageEvent<ChunkResponse>) => {
      finish()
      if (event.data.ok) resolve(event.data.runs)
      else reject(new Error(event.data.message))
    }
    worker.onerror = (event: ErrorEvent) => {
      finish()
      reject(new Error(event.message || 'run worker failed'))
    }
    worker.postMessage(request)
  })
}
