/**
 * Results panel content: figures are shown as ranges (median with P10–P90), in units a
 * reader expects, with a plain-language headline. Opened workflows are drawn as saved.
 */
import { describe, it, expect } from 'vitest'
import type { Connection, Workflow, WorkflowNode } from '../src/types'
import { buildResultsView, formatDuration, formatPercent, rangeCell } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { rangeOf } from '../src/simulation/des/run-summary'
import { toFlowElements } from '../src/canvas/flow-elements'
import example from '../examples/reference-auto-pd.project.json'
import simpleExample from '../examples/simple.project.json'
import { currentWorkflow } from '../src/project/project'
import { parseProject, projectNotices } from '../src/project/project-file'
import { compileWorkflow } from '../src/utils/compile-workflow'

const at = { x: 10, y: 20 }
const nodes = (staff: number): WorkflowNode[] => [
  { id: 'in', type: 'input', position: at, label: 'Intake', params: { demandRate: 200, demandUnit: 'day', demandProfile: 'flat', startTime: 0 } },
  { id: 'work', type: 'processor', position: at, label: 'Work', params: { staffCount: staff, meanHandleTime: 10, handleTimeDist: 'bell', igoRate: 1, nigoRate: 0, escalationRate: 0, reworkMultiplier: 1 } },
  { id: 'done', type: 'endpoint', position: at, label: 'Done' },
]
const connections: Connection[] = [
  { id: 'a', fromNode: 'in', fromPort: 'claims', toNode: 'work', toPort: 'claims' },
  { id: 'b', fromNode: 'work', fromPort: 'igo', toNode: 'done', toPort: 'claims' },
]
const shop = (staff: number): Workflow =>
  ({ nodes: nodes(staff), connections, settings: { granularity: 'hour', speed: 1, runDuration: 72 } })

describe('results view: formatting', () => {
  it('shows durations in minutes, hours or days', () => {
    expect(formatDuration(12.34)).toBe('12.3 min')
    expect(formatDuration(150)).toBe('2.5 h')
    expect(formatDuration(3 * 1440)).toBe('3 days')
    expect(formatDuration(NaN)).toBe('–')
  })

  it('shows shares as whole percentages', () => {
    expect(formatPercent(0.876)).toBe('88%')
  })

  it('shows the median with the P10–P90 spread, and no spread when all runs agree', () => {
    const c = rangeCell(rangeOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), String)
    expect(c).toEqual({ mid: '6', spread: '2–10' })
    expect(rangeCell(rangeOf([4, 4, 4]), String)).toEqual({ mid: '4', spread: '' })
    expect(rangeCell(rangeOf([NaN]), String)).toEqual({ mid: '–', spread: '' })
  })
})

describe('results view: built from a run', () => {
  it('lists the errors of a workflow that cannot run', async () => {
    const w = { ...shop(2), connections: connections.slice(0, 1) }
    const view = buildResultsView(await runWorkflow(w, { replications: 3 }, inThreadExecutor))
    expect(view.kind).toBe('invalid')
    if (view.kind === 'invalid') expect(view.errors.length).toBeGreaterThan(0)
  })

  it('a healthy shop: ranges per step, every exit, and "no step overloaded"', async () => {
    const outcome = await runWorkflow(shop(3), { replications: 8 }, inThreadExecutor)
    const view = buildResultsView(outcome)
    if (view.kind !== 'done' || outcome.status !== 'done') throw new Error('expected a finished run')
    expect(view.replications).toBe(8)
    expect(view.steps.map((s) => s.label)).toEqual(['Work'])
    expect(view.steps[0].overload).toBe('')
    expect(view.totals.map((t) => t.label)).toContain('Finished: Done')
    // The busy figure is the engine's own median, not a recalculation.
    expect(view.steps[0].utilisation.mid).toBe(formatPercent(outcome.summary.steps.work.utilisation.p50))
    expect(view.headline).toMatch(/^About [\d,]+ items arrived/)
    expect(view.headline).toContain('medians of 8 runs')
    expect(view.headline).toContain('No step was overloaded.')
  })

  it('an understaffed shop names the overloaded step in the headline', async () => {
    // 200 a day × 10 min = 2,000 min of work a day for 1 person rostered 24 h minus
    // default shrinkage: about 1.8× over capacity, so the backlog grows every day.
    const w = shop(1)
    const nodesWithLowThreshold = w.nodes.map((n) =>
      n.id === 'work' ? { ...n, params: { ...n.params, failThreshold: 0.5 } } : n)
    const outcome = await runWorkflow({ ...w, nodes: nodesWithLowThreshold }, { replications: 6 }, inThreadExecutor)
    const view = buildResultsView(outcome)
    if (view.kind !== 'done') throw new Error('expected a finished run')
    expect(view.steps[0].overload).toMatch(/^\d+ of 6 runs/)
    expect(view.headline).toContain('Overloaded: Work (')
  })
})

describe('opened workflows are drawn as saved', () => {
  it('nodes keep id, type, position, label and settings; connections keep their ports', () => {
    const { nodes: n, edges } = toFlowElements(shop(2))
    expect(n[1]).toEqual({ id: 'work', type: 'processor', position: at, data: { label: 'Work', params: shop(2).nodes[1].params, splits: false } })
    expect(edges[0]).toEqual({ id: 'a', source: 'in', sourceHandle: 'claims', target: 'work', targetHandle: 'claims' })
  })

  it('the bundled synthetic example opens, compiles without errors and draws every node', () => {
    // Round-trip through the same loader the Open button uses.
    const w = currentWorkflow(parseProject(JSON.stringify(example)))
    expect(compileWorkflow(w).errors).toEqual([])
    const { nodes: n, edges } = toFlowElements(w)
    expect(n).toHaveLength(w.nodes.length)
    expect(edges).toHaveLength(w.connections.length)
  })

  it('the simple example runs first time, with nothing to fix and no overloaded step (SIM-107)', async () => {
    const project = parseProject(JSON.stringify(simpleExample))
    expect(projectNotices(project)).toEqual([])
    const outcome = await runWorkflow(currentWorkflow(project), {}, inThreadExecutor)
    expect(outcome.warnings).toEqual([])
    const view = buildResultsView(outcome)
    expect(view.kind === 'done' && view.headline).toMatch(/No step was overloaded/)
  })
})
