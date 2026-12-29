/** REQ-037: the user picks the period of a run, and the results say what it was. */
import { describe, it, expect } from 'vitest'
import { addDays, defaultStartDate, describePeriod, isRealDate, MAX_RUN_DAYS, periodIssue, runDays, withPeriod } from '../src/utils/run-period'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { buildResultsView } from '../src/results/results-view'
import { parseProject, serializeProject } from '../src/project/project-file'
import { currentWorkflow } from '../src/project/project'
import simple from '../examples/simple.project.json'

const DAY = 1440
const project = () => parseProject(JSON.stringify(simple))

describe('period of a run (REQ-037)', () => {
  it('offers the first Monday on or after today', () => {
    expect(defaultStartDate(new Date(2026, 11, 29))).toBe('2027-01-04') // a Tuesday
    expect(defaultStartDate(new Date(2027, 0, 3))).toBe('2027-01-04') // a Sunday
    expect(defaultStartDate(new Date(2027, 0, 4))).toBe('2027-01-04') // a Monday
  })

  it('counts days across months and leap years', () => {
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(isRealDate('2027-02-29')).toBe(false)
  })

  it('refuses a period that cannot run', () => {
    expect(periodIssue('2027-01-04', 14)).toBeNull()
    expect(periodIssue('', 14)).toMatch(/start date/)
    for (const days of [0, 1.5, NaN, MAX_RUN_DAYS + 1]) expect(periodIssue('2027-01-04', days)).toMatch(/whole number/)
  })

  it('describes the period in words, with the last day included', () => {
    expect(describePeriod('2027-01-04', 14 * DAY)).toBe('14 days: Mon, Jan 4, 2027 to Sun, Jan 17, 2027')
    expect(describePeriod('2027-01-04', DAY)).toBe('1 day: Mon, Jan 4, 2027')
    expect(describePeriod(undefined, 12 * 60)).toBe('12 hours')
  })

  it('a length saved in hours is offered as whole days', () => {
    expect(runDays({ granularity: 'hour', speed: 1, runDuration: 100 })).toBe(5)
  })

  it('the chosen period is what runs, what the results say, and what the file keeps', async () => {
    const p = project()
    p.settings = withPeriod(p.settings, '2027-03-01', 3)
    const outcome = await runWorkflow(currentWorkflow(p), { replications: 3 }, inThreadExecutor)
    if (outcome.status !== 'done') throw new Error('expected a finished run')
    expect(outcome.summary.openByDay).toHaveLength(3)
    const view = buildResultsView(outcome)
    expect(view.kind === 'done' && view.period).toBe('Simulated 3 days: Mon, Mar 1, 2027 to Wed, Mar 3, 2027. Repeated 3 times, from seed 1, to show how much results vary.')
    expect(parseProject(serializeProject(p)).settings).toEqual(p.settings)
  })

  it('refuses a file with a date that does not exist', () => {
    const p = project()
    p.settings.startDate = '2027-02-30'
    expect(() => parseProject(serializeProject(p))).toThrow(/startDate as a real date/)
  })
})
