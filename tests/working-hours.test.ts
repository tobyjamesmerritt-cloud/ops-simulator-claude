/** SIM-112: one setting for the working hours of every step, and a step can have its own (REQ-012). */
import { describe, it, expect } from 'vitest'
import simple from '../examples/simple.project.json'
import { updateNode } from '../src/canvas/workflow-edit'
import { currentWorkflow } from '../src/project/project'
import { parseProject } from '../src/project/project-file'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import type { Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import {
  AROUND_THE_CLOCK, DEFAULT_WORKING_HOURS, describeWorkingHours, hoursADay, isAroundTheClock, toggleDay, withDay, workingHoursIssue,
} from '../src/utils/working-hours'

const example = (): Workflow => currentWorkflow(parseProject(JSON.stringify(simple)))
const intakeId = example().nodes.find((n) => n.label === 'Intake')!.id
const run = async (w: Workflow) => {
  const o = await runWorkflow(w, { replications: 5 }, inThreadExecutor)
  if (o.status !== 'done') throw new Error('expected a finished run')
  return o
}

describe('working hours: the setting', () => {
  it('defaults to 8 hours, Monday to Friday', () => {
    expect(hoursADay(DEFAULT_WORKING_HOURS)).toBe(8)
    expect(describeWorkingHours(DEFAULT_WORKING_HOURS)).toBe('8 hours a day, Mon to Fri, from 09:00')
  })

  it('changes length and start, also past midnight and up to 24 hours', () => {
    expect(withDay(DEFAULT_WORKING_HOURS, '09:00', 10).end).toBe('19:00')
    expect(withDay(DEFAULT_WORKING_HOURS, '16:00', 8).end).toBe('24:00')
    const night = withDay(DEFAULT_WORKING_HOURS, '22:00', 8)
    expect([night.end, hoursADay(night)]).toEqual(['06:00', 8])
    expect(hoursADay(withDay(DEFAULT_WORKING_HOURS, '09:00', 24))).toBe(24)
  })

  it('keeps days in week order, names them, and needs at least one', () => {
    const w = toggleDay(DEFAULT_WORKING_HOURS, 'sat')
    expect(describeWorkingHours(w)).toContain('Mon to Sat')
    expect(describeWorkingHours(toggleDay(w, 'wed'))).toContain('Mon, Tue, Thu, Fri, Sat')
    expect(workingHoursIssue({ ...w, days: [] })).toMatch(/at least one working day/)
  })

  it('knows round the clock', () => {
    expect(isAroundTheClock(AROUND_THE_CLOCK)).toBe(true)
    expect(describeWorkingHours(AROUND_THE_CLOCK)).toBe('24 hours a day, 7 days a week')
  })
})

describe('working hours: what a run does with them', () => {
  it('a step uses the shared hours, or its own', () => {
    const own = withDay(DEFAULT_WORKING_HOURS, '09:00', 12)
    const steps = compileWorkflow(updateNode(example(), intakeId, { params: { workingHours: own } })).model!.steps
    expect(steps.find((s) => s.id === intakeId)!.shifts![0]).toMatchObject({ start: '09:00', end: '21:00', headcount: 4 })
    expect(steps.filter((s) => s.id !== intakeId).every((s) => s.shifts![0].end === '17:00')).toBe(true)
  })

  it('a missing setting means the default, and no working day stops the run once', () => {
    const w = example()
    expect(compileWorkflow({ ...w, settings: { ...w.settings, workingHours: undefined } }).model!.steps[0].shifts![0].end).toBe('17:00')
    const none = { ...w, settings: { ...w.settings, workingHours: { ...DEFAULT_WORKING_HOURS, days: [] } } }
    expect(compileWorkflow(none).errors.map((e) => e.message)).toEqual(['Working hours for every step: Choose at least one working day.'])
  })

  it('no one works at the weekend: work done stops and the queue grows', async () => {
    const w = example() // starts on a Monday
    const o = await run({ ...w, settings: { ...w.settings, startDate: '2027-01-04', runDuration: 7 } })
    const queue = o.summary.steps[intakeId].backlogByDay.map((r) => r.p50)
    expect(queue[5]).toBeGreaterThan(queue[4] + 80) // Saturday: about 100 arrive
    expect(queue[6]).toBeGreaterThan(queue[5] + 80) // Sunday
  })

  it('the weekday comes from the start date', async () => {
    const w = example()
    const o = await run({ ...w, settings: { ...w.settings, startDate: '2027-01-09', runDuration: 3 } }) // a Saturday
    const queue = o.summary.steps[intakeId].backlogByDay.map((r) => r.p50)
    expect(queue[1]).toBeGreaterThan(160)
    expect(queue[2]).toBeLessThan(queue[1]) // Monday
  })

  it('more hours at a short-staffed step bring its queue down', async () => {
    const short = updateNode(example(), intakeId, { params: { staffCount: 2 } })
    const longer = updateNode(short, intakeId, { params: { workingHours: withDay(DEFAULT_WORKING_HOURS, '07:00', 14) } })
    const [before, after] = [await run(short), await run(longer)]
    expect(after.summary.steps[intakeId].waitingAtEnd.p50).toBeLessThan(before.summary.steps[intakeId].waitingAtEnd.p50 / 2)
    const view = buildResultsView(after)
    expect(view.kind === 'done' && view.assumptions).toContain(
      'people work 8 hours a day, Mon to Fri, from 09:00, except Intake (14 hours a day, Mon to Fri, from 07:00), less 10% shrinkage')
  })
})
