/**
 * Results panel content: figures are shown as ranges (median with P10–P90), in units a
 * reader expects, with a plain-language headline. Opened workflows are drawn as saved.
 */
import { describe, it, expect } from 'vitest'
import type { Connection, Workflow, WorkflowNode } from '../src/types'
import { buildResultsView, formatDuration, formatPercent, overloadCell, rangeCell } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { rangeOf } from '../src/simulation/des/run-summary'
import { toFlowElements } from '../src/canvas/flow-elements'
import example from '../examples/reference-auto-pd.project.json'
import simpleExample from '../examples/simple.project.json'
import { AROUND_THE_CLOCK } from '../src/utils/working-hours'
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
  ({ nodes: nodes(staff), connections, settings: { granularity: 'hour', speed: 1, runDuration: 72, workingHours: AROUND_THE_CLOCK } })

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
    expect(view.steps[0].overload).toEqual({ level: 'no', text: 'No', detail: '' })
    expect(view.caution).toBe('')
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
    expect(view.steps[0].overload.level).toBe('yes')
    expect(view.steps[0].overload.detail).toMatch(/falling behind in 6 of 6 runs; backlog limit passed in \d of 6 runs, from day \d/)
    expect(view.headline).toContain('Overloaded: Work.')
  })

  it('SIM-114 (REQ-001, REQ-011): a flooded intake shows every step that cannot keep up, nobody over 100% busy, and the real wait', async () => {
    const project = currentWorkflow(parseProject(JSON.stringify(simpleExample)))
    // Round the clock, one person at each step after intake.
    const flooded: Workflow = {
      ...project,
      settings: { ...project.settings, workingHours: AROUND_THE_CLOCK },
      nodes: project.nodes.map((n) => {
        if (n.type === 'input') return { ...n, params: { ...n.params, demandRate: 2000 } } as WorkflowNode
        if (n.type === 'processor') return { ...n, params: { ...n.params, staffCount: n.label === 'Intake' ? 2 : 1 } } as WorkflowNode
        return n
      }),
    }
    const outcome = await runWorkflow(flooded, {}, inThreadExecutor)
    const view = buildResultsView(outcome)
    if (view.kind !== 'done' || outcome.status !== 'done') throw new Error('expected a finished run')
    // Intake is about 8 times over; the three steps after it get 20 to 40% too much.
    expect(view.steps.map((s) => s.overload.level)).toEqual(['yes', 'yes', 'yes', 'yes'])
    expect(view.headline).toContain('Overloaded: Intake, Good to go, Fix what is missing, Escalations.')
    expect(view.steps[1].overload.text).toMatch(/^Yes: 18\d arrive a day, it can do 1[23]\d$/)
    // Day 12, not 11: the backlog grows by about 0.87 days of intake a day, and days count from 1.
    expect(view.steps[0].overload.detail).toContain('from day 12')
    for (const s of Object.values(outcome.summary.steps)) {
      expect(s.utilisation.p90).toBeLessThanOrEqual(1 + 1e-9)
      expect(s.utilisation.p50).toBeGreaterThan(0.95)
    }
    // About 24,400 waiting at about 260 a day: some 94 days, not the 6 days of those served.
    const intake = Object.values(outcome.summary.steps)[0]
    expect(intake.overload.minutesToClear.p50 / 1440).toBeGreaterThan(85)
    expect(intake.overload.minutesToClear.p50 / 1440).toBeLessThan(105)
    expect(view.caution).toMatch(/count only items that got through/)
  })

  it('SIM-114: with office hours, daily capacity averages in the days off and nobody passes 100% busy', async () => {
    const project = currentWorkflow(parseProject(JSON.stringify(simpleExample)))
    const nodes = project.nodes.map((n) => (n.type === 'input' ? { ...n, params: { ...n.params, demandRate: 2000 } } as WorkflowNode : n))
    const outcome = await runWorkflow({ ...project, nodes }, {}, inThreadExecutor)
    if (outcome.status !== 'done') throw new Error('expected a finished run')
    const intake = Object.values(outcome.summary.steps)[0]
    expect(intake.overload.runsFallingBehind).toBe(30)
    // 4 people x 48 ten-minute items x 90% available x 5 days in 7: about 123 a day.
    expect(intake.overload.canDoPerDay.p50).toBeGreaterThan(115)
    expect(intake.overload.canDoPerDay.p50).toBeLessThan(135)
    for (const s of Object.values(outcome.summary.steps)) expect(s.utilisation.p90).toBeLessThanOrEqual(1 + 1e-9)
  })

  it('SIM-114: falling behind in a minority of runs reads "At times", not overloaded', async () => {
    const outcome = await runWorkflow(shop(3), { replications: 8 }, inThreadExecutor)
    if (outcome.status !== 'done') throw new Error('expected a finished run')
    const cell = (runsFallingBehind: number) => {
      const summary = structuredClone(outcome.summary)
      summary.steps.work.overload.runsFallingBehind = runsFallingBehind
      return overloadCell(summary, 'work')
    }
    expect(cell(3)).toEqual({ level: 'sometimes', text: 'At times', detail: 'falling behind in 3 of 8 runs' })
    expect(cell(4).level).toBe('yes')
    // Median arrivals below median capacity (3 people for 200 a day): no contradictory numbers.
    expect(cell(4).text).toBe('Yes: about as much arrives as it can do')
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
