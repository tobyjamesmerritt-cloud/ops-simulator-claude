/**
 * Run button state: a run goes idle → running → done (or invalid / failed / cancelled),
 * reports progress, and only the latest run may write its result.
 */
import { describe, it, expect } from 'vitest'
import type { Connection, Workflow, WorkflowNode } from '../src/types'
import { createRunStore } from '../src/store/runStore'
import { inThreadExecutor, runWorkflow, type ChunkExecutor } from '../src/run/run-workflow'
import type { ReplicationRun } from '../src/simulation/des/run-summary'

// Synthetic one-step shop, one day.
const at = { x: 0, y: 0 }
const nodes: WorkflowNode[] = [
  { id: 'in', type: 'input', position: at, label: 'Intake', params: { demandRate: 120, demandUnit: 'day', demandProfile: 'flat', startTime: 0 } },
  { id: 'work', type: 'processor', position: at, label: 'Work', params: { staffCount: 2, meanHandleTime: 10, handleTimeDist: 'bell', igoRate: 0.9, nigoRate: 0.1, escalationRate: 0, reworkMultiplier: 1 } },
  { id: 'done', type: 'endpoint', position: at, label: 'Done' },
]
const conn = (fromNode: string, fromPort: Connection['fromPort'], toNode: string): Connection =>
  ({ id: `${fromNode}.${fromPort}->${toNode}`, fromNode, fromPort, toNode, toPort: 'claims' })
const workflow: Workflow = {
  version: '1.0',
  nodes,
  connections: [conn('in', 'claims', 'work'), conn('work', 'igo', 'done'), conn('work', 'nigo', 'work')],
  settings: { granularity: 'hour', speed: 1, runDuration: 24 },
}
const broken: Workflow = { ...workflow, connections: workflow.connections.slice(0, 1) }

const REPS = 6

/** An executor whose chunks finish only when the test says so. */
function gatedExecutor() {
  const pending: Array<() => void> = []
  const executor: ChunkExecutor = (request, signal) =>
    new Promise<ReplicationRun[]>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('run cancelled', 'AbortError')))
      pending.push(() => { void inThreadExecutor(request).then(resolve, reject) })
    })
  return { executor, releaseAll: () => pending.splice(0).forEach((go) => go()), pendingCount: () => pending.length }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('run store', () => {
  it('starts idle', () => {
    const s = createRunStore().getState()
    expect(s.phase).toBe('idle')
    expect(s.outcome).toBeNull()
  })

  it('runs a valid workflow to ranges identical to the run service, with full progress', async () => {
    const store = createRunStore()
    const progress: Array<[number, number]> = []
    store.subscribe((s) => { if (s.phase === 'running') progress.push([s.done, s.total]) })
    await store.getState().start(workflow, { replications: REPS, executor: inThreadExecutor, parts: 3 })
    const s = store.getState()
    expect(s.phase).toBe('done')
    expect([s.done, s.total]).toEqual([REPS, REPS])
    const direct = await runWorkflow(workflow, { replications: REPS }, inThreadExecutor, 1)
    expect(s.outcome).toEqual({ ...direct, chunks: 3 })
    // Progress only goes up and ends at the total.
    const dones = progress.map(([d]) => d)
    expect(dones).toEqual([...dones].sort((a, b) => a - b))
    expect(progress[progress.length - 1]).toEqual([REPS, REPS])
  })

  it('does not run a workflow with errors, and keeps the reasons', async () => {
    const store = createRunStore()
    await store.getState().start(broken, { replications: REPS, executor: inThreadExecutor })
    const s = store.getState()
    expect(s.phase).toBe('invalid')
    expect(s.outcome?.status).toBe('invalid')
    if (s.outcome?.status === 'invalid') expect(s.outcome.errors.length).toBeGreaterThan(0)
  })

  it('reports a failed run with its message', async () => {
    const store = createRunStore()
    const failing: ChunkExecutor = async () => { throw new Error('worker crashed') }
    await store.getState().start(workflow, { replications: REPS, executor: failing })
    expect(store.getState().phase).toBe('failed')
    expect(store.getState().message).toBe('worker crashed')
  })

  it('cancel stops the run and its late result is ignored', async () => {
    const store = createRunStore()
    const gate = gatedExecutor()
    const running = store.getState().start(workflow, { replications: REPS, executor: gate.executor, parts: 2 })
    await tick()
    expect(store.getState().phase).toBe('running')
    store.getState().cancel()
    expect(store.getState().phase).toBe('cancelled')
    gate.releaseAll()
    await running
    expect(store.getState().phase).toBe('cancelled')
    expect(store.getState().outcome).toBeNull()
  })

  it('a new run replaces one already going; only the newer result is kept', async () => {
    const store = createRunStore()
    const slow = gatedExecutor()
    const first = store.getState().start(workflow, { replications: REPS, executor: slow.executor, baseSeed: 1 })
    await tick()
    const second = store.getState().start(workflow, { replications: REPS, executor: inThreadExecutor, baseSeed: 99 })
    slow.releaseAll()
    await Promise.all([first, second])
    const s = store.getState()
    expect(s.phase).toBe('done')
    if (s.outcome?.status === 'done') expect(s.outcome.summary.baseSeed).toBe(99)
    else throw new Error('expected a finished run')
  })

  it('reset clears the result', async () => {
    const store = createRunStore()
    await store.getState().start(workflow, { replications: REPS, executor: inThreadExecutor })
    store.getState().reset()
    expect(store.getState()).toMatchObject({ phase: 'idle', outcome: null, done: 0, total: 0 })
  })
})
