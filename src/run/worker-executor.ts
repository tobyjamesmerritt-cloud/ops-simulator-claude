/**
 * Browser executor: each chunk runs in its own Web Worker, so replications run in
 * parallel on several cores and the UI stays responsive. The worker is closed when its
 * chunk finishes, fails or is cancelled.
 *
 * Where Web Workers are not available, or the worker's file can't be loaded, chunks run in
 * this thread instead (same answer, slower). The browser fetches that file on every run, so
 * loading fails when the local server has stopped while the page is still open (REQ-061).
 */
import { inThreadExecutor, type ChunkExecutor, type WorkerMessage } from './run-workflow'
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

/** Shown when a worker had started its chunk and then died without giving a reason. */
export const WORKER_STOPPED_MESSAGE =
  'the simulation stopped partway and the browser gave no reason. It may have run out of memory. Try fewer days, or reload the page.'

/** Chunks waiting for this thread, so they finish one by one and progress keeps moving. */
let fallbackQueue: Promise<unknown> = Promise.resolve()

/** Runs a chunk in this thread, pausing between replications so the screen updates and Cancel works. */
const pausingExecutor: ChunkExecutor = (request, signal) => {
  const result = fallbackQueue.then(async () => {
    const runs: ReplicationRun[] = []
    for (const index of request.indices) {
      await new Promise((resume) => setTimeout(resume, 0))
      runs.push(...(await inThreadExecutor({ ...request, indices: [index] }, signal)))
    }
    return runs
  })
  fallbackQueue = result.catch(() => undefined)
  return result
}

export const workerExecutor: ChunkExecutor = (request, signal) => {
  if (typeof Worker === 'undefined') return inThreadExecutor(request, signal)
  return new Promise<ReplicationRun[]>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('run cancelled', 'AbortError'))
      return
    }
    const worker = new Worker(new URL('./run-worker.ts', import.meta.url), { type: 'module' })
    let loaded = false
    const finish = (): void => {
      signal?.removeEventListener('abort', onAbort)
      worker.terminate()
    }
    const onAbort = (): void => {
      finish()
      reject(new DOMException('run cancelled', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort)
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      if ('loaded' in event.data) {
        loaded = true
        return
      }
      finish()
      if (event.data.ok) resolve(event.data.runs)
      else reject(new Error(event.data.message))
    }
    worker.onerror = (event: ErrorEvent) => {
      finish()
      if (loaded) {
        reject(new Error(event.message || WORKER_STOPPED_MESSAGE))
        return
      }
      console.warn('The run worker could not be loaded, so this run uses the page instead.', event.message)
      pausingExecutor(request, signal).then(resolve, reject)
    }
    worker.postMessage(request)
  })
}
