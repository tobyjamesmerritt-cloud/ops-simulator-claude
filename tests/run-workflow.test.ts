/**
 * Run service: replications split into chunks (one Web Worker each in the browser) give
 * exactly the same answer as one `runReplications` call, whatever the split or the order
 * the chunks finish in. Workers themselves need a browser; here chunks run in this thread
 * through the same `runChunk` the worker calls.
 */
import { describe, it, expect } from 'vitest'
import type { Connection, Workflow, WorkflowNode } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { runLengthMinutes } from '../src/utils/run-period'
import { detectOverload, runReplication, runReplications, summariseReplications, type ReplicationRun } from '../src/simulation/des/run-summary'
import { runNetwork, type NetworkTimeline } from '../src/simulation/des/network'
import { inThreadExecutor, planChunks, runChunk, runWorkflow, type ChunkExecutor } from '../src/run/run-workflow'

// Synthetic two-step shop with rework and an escalation, 4 days of hourly settings.
const at = { x: 0, y: 0 }
const nodes: WorkflowNode[] = [
  { id: 'in', type: 'input', position: at, label: 'Intake', params: { demandRate: 300, demandUnit: 'day', demandProfile: 'flat', startTime: 0 } },
  { id: 'triage', type: 'processor', position: at, label: 'Triage', params: { staffCount: 3, meanHandleTime: 10, handleTimeDist: 'bell', igoRate: 0.8, nigoRate: 0.1, escalationRate: 0.1, reworkMultiplier: 1 } },
  { id: 'expert', type: 'processor', position: at, label: 'Expert', params: { staffCount: 1, meanHandleTime: 40, handleTimeDist: 'flat', igoRate: 1, nigoRate: 0, escalationRate: 0, reworkMultiplier: 1 } },
  { id: 'done', type: 'endpoint', position: at, label: 'Done' },
]
const conn = (fromNode: string, fromPort: Connection['fromPort'], toNode: string): Connection =>
  ({ id: `${fromNode}.${fromPort}->${toNode}`, fromNode, fromPort, toNode, toPort: 'claims' })
const connections: Connection[] = [
  conn('in', 'claims', 'triage'),
  conn('triage', 'igo', 'done'),
  conn('triage', 'nigo', 'triage'),
  conn('triage', 'escalate', 'expert'),
  conn('expert', 'igo', 'done'),
]
const workflow: Workflow = { nodes, connections, settings: { granularity: 'hour', speed: 1, runDuration: 96 } }

const REPS = 12

function direct(w: Workflow = workflow, replications = REPS) {
  const c = compileWorkflow(w)
  return runReplications(c.model!, {
    duration: runLengthMinutes(w.settings),
    replications,
    baseSeed: 1,
    overloadMultipleByStep: c.overloadMultiple,
  })
}

describe('run service: chunk planning', () => {
  it('splits replications into contiguous, near-equal, non-empty chunks covering each once', () => {
    for (const [n, k] of [[30, 4], [30, 1], [5, 8], [1, 3], [31, 7]]) {
      const chunks = planChunks(n, k)
      expect(chunks.length).toBe(Math.min(n, k))
      expect(chunks.flat()).toEqual(Array.from({ length: n }, (_, i) => i))
      const sizes = chunks.map((c) => c.length)
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(1)
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1)
    }
    expect(planChunks(30, 4).map((c) => c.length)).toEqual([8, 8, 7, 7])
  })

  it('rejects nonsense sizes', () => {
    expect(() => planChunks(0, 2)).toThrow()
    expect(() => planChunks(10, 0)).toThrow()
    expect(() => planChunks(2.5, 2)).toThrow()
  })
})

describe('run service: same answer however it is split', () => {
  const expected = direct()

  it.each([1, 2, 5, 12, 50])('%i chunk(s) give exactly the runReplications answer', async (parts) => {
    const out = await runWorkflow(workflow, { replications: REPS }, inThreadExecutor, parts)
    expect(out.status).toBe('done')
    if (out.status !== 'done') return
    expect(out.chunks).toBe(Math.min(parts, REPS))
    expect(out.summary).toEqual(expected)
  })

  it('chunks finishing in reverse order give the same answer', async () => {
    let delay = 40
    const slowFirst: ChunkExecutor = async (req, signal) => {
      const wait = (delay -= 10)
      await new Promise((r) => setTimeout(r, Math.max(wait, 0)))
      return inThreadExecutor(req, signal)
    }
    const out = await runWorkflow(workflow, { replications: REPS }, slowFirst, 4)
    expect(out.status === 'done' && out.summary).toEqual(expected)
  })

  it('a different base seed changes the answer (the seed really reaches the chunks)', async () => {
    const out = await runWorkflow(workflow, { replications: REPS, baseSeed: 101 }, inThreadExecutor, 3)
    expect(out.status === 'done' && out.summary.baseSeed).toBe(101)
    expect(out.status === 'done' && out.summary.arrived.mean).not.toBe(expected.arrived.mean)
  })

  it('defaults to 30 replications (PRD §3)', async () => {
    const out = await runWorkflow({ ...workflow, settings: { ...workflow.settings, runDuration: 24 } }, {}, inThreadExecutor, 4)
    expect(out.status === 'done' && out.summary.replications).toBe(30)
  })

  it('reports progress up to the total', async () => {
    const seen: number[] = []
    await runWorkflow(workflow, { replications: REPS }, inThreadExecutor, 3, { onProgress: (d, t) => { expect(t).toBe(REPS); seen.push(d) } })
    expect(seen[0]).toBe(0)
    expect(seen[seen.length - 1]).toBe(REPS)
    expect(seen).toEqual([...seen].sort((a, b) => a - b))
  })

  it('chunk results survive structured cloning (what postMessage does)', () => {
    const res = runChunk({ workflow, options: { replications: REPS }, indices: [0, 5] })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(structuredClone(res.runs)).toEqual(res.runs)
    expect(res.runs.map((r) => r.index)).toEqual([0, 5])
  })
})

describe('run service: nothing is lost or run silently', () => {
  it('does not run a workflow with errors, and returns the errors', async () => {
    let calls = 0
    const spy: ChunkExecutor = async (req, s) => { calls++; return inThreadExecutor(req, s) }
    const broken: Workflow = { ...workflow, connections: connections.filter((c) => c.fromNode !== 'expert') }
    const out = await runWorkflow(broken, { replications: REPS }, spy, 4)
    expect(out.status).toBe('invalid')
    expect(out.status === 'invalid' && out.errors.length).toBeGreaterThan(0)
    expect(calls).toBe(0)
  })

  it('a chunk that comes back short fails the run instead of shrinking the sample', async () => {
    const lossy: ChunkExecutor = async (req, s) => (await inThreadExecutor(req, s)).slice(1)
    await expect(runWorkflow(workflow, { replications: REPS }, lossy, 3)).rejects.toThrow(/exactly once/)
  })

  it('summarising runs in any order gives the same answer; a swapped-in duplicate is rejected', () => {
    const c = compileWorkflow(workflow)
    const cfg = { duration: runLengthMinutes(workflow.settings), replications: 5, overloadMultipleByStep: c.overloadMultiple }
    const runs = [0, 1, 2, 3, 4].map((i) => runReplication(c.model!, cfg, i))
    const shuffled = [runs[3], runs[0], runs[4], runs[2], runs[1]]
    expect(summariseReplications(c.model!, cfg, shuffled)).toEqual(runReplications(c.model!, cfg))
    expect(() => summariseReplications(c.model!, cfg, [runs[0], runs[1], runs[1], runs[3], runs[4]])).toThrow(/exactly once/)
  })

  it('a duplicated replication fails the run', async () => {
    const dup: ChunkExecutor = async (req, s) => { const r = await inThreadExecutor(req, s); return [...r, r[0]] }
    await expect(runWorkflow(workflow, { replications: REPS }, dup, 1)).rejects.toThrow(/exactly once/)
  })

  it('a failing chunk fails the run with its message', async () => {
    const res = runChunk({ workflow: { ...workflow, nodes: nodes.filter((n) => n.id !== 'done') }, options: {}, indices: [0] })
    expect(res.ok).toBe(false)
    await expect(runWorkflow(workflow, { replications: REPS }, async () => { throw new Error('worker died') }, 2)).rejects.toThrow('worker died')
  })

  it('a cancelled run does not start chunks', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(runWorkflow(workflow, { replications: REPS }, inThreadExecutor, 2, { signal: ac.signal })).rejects.toThrow(/cancelled/)
  })
})

describe('run service: per-step overload rule (fail threshold)', () => {
  it("uses each step's fail threshold; other steps keep the default 10", () => {
    // Expert gets ~33 escalations a day at 80 min with 1 person (about 2.3× capacity):
    // the backlog passes 1 × daily intake within days, but not 10 × in 4 days.
    const strict = { ...workflow, nodes: nodes.map((n) => (n.id === 'expert' ? { ...n, params: { ...n.params!, meanHandleTime: 80, failThreshold: 1 } } : n)) }
    const c = compileWorkflow(strict)
    expect(c.overloadMultiple).toEqual({ expert: 1 })
    const cfg = { duration: runLengthMinutes(strict.settings), replications: 3, overloadMultipleByStep: c.overloadMultiple }
    const run: ReplicationRun = runReplication(c.model!, cfg, 2)
    const tl = runNetwork(c.model!, { duration: cfg.duration, seed: 3, bucketMinutes: 1440 }).timeline as NetworkTimeline
    expect(run.overload.expert).toEqual(detectOverload(tl, 1).expert)
    expect(run.overload.triage).toEqual(detectOverload(tl, 10).triage)
    expect(run.overload.expert.overloaded).toBe(true)
    expect(detectOverload(tl, 10).expert.overloaded).toBe(false)
  })

  it('rejects a bad per-step multiple and an out-of-range replication', () => {
    const c = compileWorkflow(workflow)
    const base = { duration: 1440, replications: 3 }
    expect(() => runReplication(c.model!, { ...base, overloadMultipleByStep: { triage: 0 } }, 0)).toThrow()
    expect(() => runReplication(c.model!, base, 3)).toThrow()
    expect(() => runReplication(c.model!, base, -1)).toThrow()
  })
})
