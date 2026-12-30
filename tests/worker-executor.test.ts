/**
 * REQ-061: the app keeps working once loaded. A run whose worker file can't be fetched (the
 * local server has stopped) still finishes, with the same answer. A worker that breaks after
 * loading is reported with a reason, not retried.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import example from '../examples/simple.project.json'
import { currentWorkflow } from '../src/project/project'
import { parseProject } from '../src/project/project-file'
import { inThreadExecutor, runWorkflow, type ChunkRequest, type WorkerMessage } from '../src/run/run-workflow'
import { workerExecutor, WORKER_STOPPED_MESSAGE } from '../src/run/worker-executor'
import { createRunStore } from '../src/store/runStore'

const workflow = currentWorkflow(parseProject(JSON.stringify(example)))
const request: ChunkRequest = { workflow, options: {}, indices: [0, 1] }

/** Stands in for the browser's Worker; `behave` decides what it does with its chunk. */
function stubWorker(behave: (send: (m: WorkerMessage) => void, fail: (message?: string) => void) => void): void {
  class FakeWorker {
    onmessage?: (e: { data: WorkerMessage }) => void
    onerror?: (e: { message?: string }) => void
    terminate(): void {}
    postMessage(): void {
      setTimeout(() => behave((data) => this.onmessage?.({ data }), (message) => this.onerror?.({ message })), 0)
    }
  }
  vi.stubGlobal('Worker', FakeWorker)
}

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('run worker', () => {
  it('REQ-061: finishes with the same answer when the worker file cannot be loaded', async () => {
    stubWorker((_send, fail) => fail())
    const options = { replications: 4 }
    const progress: number[] = []
    const run = await runWorkflow(workflow, options, workerExecutor, 2, { onProgress: (done) => progress.push(done) })
    expect(run).toEqual(await runWorkflow(workflow, options, inThreadExecutor, 2))
    expect(progress).toEqual([0, 2, 4])
  })

  it('can be cancelled while it runs without a worker, and the next run still works', async () => {
    stubWorker((_send, fail) => fail())
    const store = createRunStore()
    let runsDone = 0
    store.subscribe((s) => { runsDone = Math.max(runsDone, s.done) })
    const running = store.getState().start(workflow, { replications: 50, parts: 50 })
    while (runsDone === 0) await new Promise((r) => setTimeout(r, 1))
    store.getState().cancel()
    await running
    expect(store.getState().phase).toBe('cancelled')
    expect(runsDone).toBeLessThan(50)
    await store.getState().start(workflow, { replications: 2, parts: 2 })
    expect(store.getState().phase).toBe('done')
  })

  it('says what happened when a loaded worker stops without a reason', async () => {
    stubWorker((send, fail) => { send({ loaded: true }); fail() })
    await expect(workerExecutor(request)).rejects.toThrow(WORKER_STOPPED_MESSAGE)
  })

  it('passes on the reason when the worker gives one', async () => {
    stubWorker((send, fail) => { send({ loaded: true }); fail('Uncaught RangeError: x') })
    await expect(workerExecutor(request)).rejects.toThrow('Uncaught RangeError: x')
    stubWorker((send) => { send({ loaded: true }); send({ ok: false, message: 'bad map' }) })
    await expect(workerExecutor(request)).rejects.toThrow('bad map')
  })
})
