/** REQ-037: the results show how each day went, and the days add up to the whole run. */
import { describe, it, expect } from 'vitest'
import simple from '../examples/simple.project.json'
import { updateNode } from '../src/canvas/workflow-edit'
import { currentWorkflow } from '../src/project/project'
import { parseProject } from '../src/project/project-file'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import type { Workflow } from '../src/types'

const example = (settings: Partial<Workflow['settings']> = {}): Workflow => {
  const w = currentWorkflow(parseProject(JSON.stringify(simple)))
  return { ...w, settings: { ...w.settings, startDate: '2027-01-04', ...settings } }
}
const intakeId = example().nodes.find((n) => n.label === 'Intake')!.id
const run = async (w: Workflow, replications = 5) => {
  const outcome = await runWorkflow(w, { replications }, inThreadExecutor)
  const view = buildResultsView(outcome)
  if (outcome.status !== 'done' || view.kind !== 'done') throw new Error('expected a finished run')
  return { summary: outcome.summary, days: view.days }
}

describe('day by day (REQ-037)', () => {
  it('one repeat: the days add up to the run, and each day follows from the one before', async () => {
    const { summary: s } = await run(example(), 1)
    const sum = (rs: { p50: number }[]) => rs.reduce((t, r) => t + r.p50, 0)
    expect(sum(s.arrivedByDay)).toBe(s.arrived.p50)
    expect(sum(s.exitedByDay)).toBe(Object.values(s.exited).reduce((t, r) => t + r.p50, 0))
    let open = 0
    s.openByDay.forEach((r, i) => {
      open += s.arrivedByDay[i].p50 - s.exitedByDay[i].p50
      expect(r.p50).toBe(open)
    })
    expect(open).toBe(s.workInProgressAtEnd.p50)
  })

  it('has a row per day, counted from 1, with dates and days off', async () => {
    const { days } = await run(example())
    expect(days.rows).toHaveLength(14)
    expect([days.rows[0].day, days.rows[0].date]).toEqual([1, 'Mon, Jan 4'])
    expect(days.rows.filter((r) => r.dayOff).map((r) => r.day)).toEqual([6, 7, 13, 14])
    expect(days.steps.map((s) => s.label)).toContain('Intake')
    expect(days.rows.every((r) => r.waiting.length === days.steps.length && !r.partDay)).toBe(true)
  })

  it('a day is not off when one step works on it', async () => {
    const w = updateNode(example(), intakeId, { params: { workingHours: { days: ['sat'], start: '09:00', end: '17:00' } } })
    expect((await run(w)).days.rows.filter((r) => r.dayOff).map((r) => r.day)).toEqual([7, 14])
  })

  it('a night shift still working after midnight makes the next day a working day', async () => {
    const nights = { days: ['mon', 'tue', 'wed', 'thu', 'fri'] as const, start: '22:00', end: '06:00' }
    const { days, summary } = await run(example({ workingHours: { ...nights, days: [...nights.days] } }))
    expect(days.rows.filter((r) => r.dayOff).map((r) => r.day)).toEqual([7, 14])
    expect(summary.exitedByDay[5].p50).toBeGreaterThan(0) // Saturday
  })

  it('says how it went: the first day, the last day, a week earlier and the longest queue', async () => {
    const { days } = await run(example())
    const open = (day: number) => days.rows[day - 1].open.mid
    expect(days.story).toMatch(new RegExp(`^Day 1 ended with ${open(1)} items open\\.`))
    expect(days.story).toContain(`day 14 (Sun, Jan 17), ended with ${open(14)}, against ${open(7)} a week earlier`)
    expect(days.story).toContain('The longest queue at that point was Intake')
  })

  it('a short-staffed step shows up as open work that is higher than a week earlier', async () => {
    const { days } = await run(updateNode(example(), intakeId, { params: { staffCount: 2 } }))
    expect(days.rows[13].openRange.p50).toBeGreaterThan(days.rows[6].openRange.p50 + 100)
    expect(days.story).toContain('the most of any day')
  })

  it('handles a run of one day, a part day and a project with no start date', async () => {
    const one = await run(example({ runDuration: 1 }))
    expect(one.days.story).toMatch(/^The day ended with/)
    const part = await run(example({ granularity: 'hour', runDuration: 30, startDate: undefined }))
    expect(part.days.rows.map((r) => [r.partDay, r.date])).toEqual([[false, ''], [true, '']])
    expect(part.days.story).toContain('The last day, day 2, ended with')
  })
})
