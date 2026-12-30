/** SIM-63 (REQ-046): an input's arrivals follow a curve through the day, the week and the year. */
import { describe, it, expect } from 'vitest'
import type { ArrivalShape, Workflow } from '../src/types'
import { parseProject, serializeProject } from '../src/project/project-file'
import { currentWorkflow, emptyProject, withCurrentWorkflow } from '../src/project/project'
import { compileArrivalPattern } from '../src/simulation/des/arrival-pattern'
import { runNetwork } from '../src/simulation/des/network'
import { averagePerDay, arrivalsBySlot, DAYS_IN_MONTH, DEFAULT_HOURLY, DEFAULT_MONTHLY, DEFAULT_WEEKLY, describeShape, hasShape, setShape, shapeIssue } from '../src/utils/arrival-shape'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { compileWorkflow } from '../src/utils/compile-workflow'

const DAY = 1440
const at = { x: 0, y: 0 }
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0)

function map(arrivalShape?: ArrivalShape, demandUnit: 'hour' | 'day' = 'day', demandRate = 240, startDate = '2027-01-04'): Workflow {
  return {
    nodes: [
      { id: 'in', type: 'input', position: at, label: 'Calls', params: { demandRate, demandUnit, ...(arrivalShape && { arrivalShape }) } },
      { id: 'a', type: 'processor', position: at, label: 'Answer', params: { staffCount: 5, meanHandleTime: 5, handleTimeDist: 'flat', igoRate: 1, nigoRate: 0, escalationRate: 0 } },
      { id: 'done', type: 'endpoint', position: at, label: 'Done' },
    ],
    connections: [
      { id: '1', fromNode: 'in', fromPort: 'claims', toNode: 'a', toPort: 'claims' },
      { id: '2', fromNode: 'a', fromPort: 'igo', toNode: 'done', toPort: 'claims' },
    ],
    settings: { granularity: 'day', speed: 1, runDuration: 7, startDate },
  }
}
const both = (): ArrivalShape => ({ hourly: [...DEFAULT_HOURLY], weekly: [...DEFAULT_WEEKLY] })
const errors = (w: Workflow): string[] => compileWorkflow(w).errors.map((e) => e.message)

describe('the default curve through the day', () => {
  it('runs 8 am to 8 pm with peaks at 10 to 12 and 1 to 3 and a dip at noon', () => {
    const h = DEFAULT_HOURLY
    expect(h).toHaveLength(24)
    expect(sum(h)).toBe(100)
    h.forEach((w, hour) => expect(w > 0).toBe(hour >= 8 && hour < 20))
    const peak = Math.max(...h)
    expect(h.flatMap((w, hour) => (w === peak ? [hour] : []))).toEqual([10, 11, 13, 14])
    expect(h[12]).toBeLessThan(peak)
  })
})

describe('compiling a shape', () => {
  it('without one, arrivals stay as they were', () => {
    const [source] = compileWorkflow(map()).model!.sources
    expect(source.pattern).toBeUndefined()
    expect(source.interarrival).toBeTypeOf('function')
  })

  it.each([['day', 240], ['hour', 10]] as const)('keeps the average volume whatever the shapes, per %s', (unit, rate) => {
    for (const shape of [{ hourly: both().hourly }, { weekly: both().weekly }, both()]) {
      const { pattern } = compileWorkflow(map(shape, unit, rate)).model!.sources[0]
      const process = compileArrivalPattern(pattern!, '2027-01-04')
      expect(process.expectedBetween(0, 364 * DAY)).toBeCloseTo(240 * 364, 4)
    }
  })

  it('the numbers on screen are the ones the engine uses', () => {
    const process = compileArrivalPattern(compileWorkflow(map(both())).model!.sources[0].pattern!, '2027-01-04')
    arrivalsBySlot('weekly', DEFAULT_WEEKLY, 240).forEach((n, d) => expect(process.expectedBetween(d * DAY, (d + 1) * DAY)).toBeCloseTo(n, 6))
    const hourOnly = compileArrivalPattern(compileWorkflow(map({ hourly: both().hourly })).model!.sources[0].pattern!, '2027-01-04')
    arrivalsBySlot('hourly', DEFAULT_HOURLY, 240).forEach((n, h) => expect(hourOnly.expectedBetween(h * 60, (h + 1) * 60)).toBeCloseTo(n, 6))
  })

  it('a run sends no work in closed hours', () => {
    // All of a day's work between 8 and 9 am, so nothing can arrive in the first 8 hours.
    const w = map({ hourly: DEFAULT_HOURLY.map((_, h) => (h === 8 ? 1 : 0)) })
    const { model } = compileWorkflow(w)
    const arrived = (duration: number): number => runNetwork(model!, { duration, seed: 1, startDate: '2027-01-04' }).arrived
    expect(arrived(8 * 60)).toBe(0)
    expect(arrived(9 * 60)).toBeGreaterThan(150)
    expect(arrived(24 * 60)).toBe(arrived(9 * 60))
  })

  it('the results say how work arrived', async () => {
    const said = async (w: Workflow): Promise<string> => JSON.stringify(buildResultsView(await runWorkflow(w, { replications: 2 }, inThreadExecutor)))
    const even = 'ew work arrives at any hour, nights and weekends included.'
    expect(await said(map())).toContain(`N${even}`)
    const shaped = await said(map(both()))
    expect(shaped).toContain('New work at “Calls” follows your curve through the day, and differs by weekday.')
    expect(shaped).not.toContain(even)
  })

  it('percentages and real counts give the same pattern', () => {
    expect(arrivalsBySlot('hourly', DEFAULT_HOURLY.map((w) => w * 37), 240).map((n) => n.toFixed(6)))
      .toEqual(arrivalsBySlot('hourly', DEFAULT_HOURLY, 240).map((n) => n.toFixed(6)))
  })

  it('an empty box, a negative number or all zeros stops the run and says where', () => {
    const hourly = (edit: (h: number[]) => void): ArrivalShape => { const h = [...DEFAULT_HOURLY]; edit(h); return { hourly: h } }
    expect(errors(map(hourly((h) => { h[12] = NaN })))).toEqual(['Input "Calls": Arrivals by hour of the day: 12 pm to 1 pm needs a number, 0 or more.'])
    expect(errors(map(hourly((h) => { h[23] = -1 })))).toEqual(['Input "Calls": Arrivals by hour of the day: 11 pm to 12 am needs a number, 0 or more.'])
    expect(errors(map({ weekly: [0, 0, 0, 0, 0, 0, 0] }))).toEqual(['Input "Calls": Arrivals by day of the week: at least one number must be more than 0.'])
    expect(shapeIssue('weekly', [1, 2])).toMatch(/need 7 numbers/)
    expect(arrivalsBySlot('weekly', [NaN, 1, 1, 1, 1, 1, 1], 10).every(Number.isNaN)).toBe(true)
  })
})

describe('editing and saving', () => {
  it('sets and removes each shape on its own, without touching the original', () => {
    const w = map()
    const one = setShape(w, 'in', 'hourly', DEFAULT_HOURLY)
    const two = setShape(one, 'in', 'weekly', DEFAULT_WEEKLY)
    const shape = (x: Workflow): unknown => x.nodes[0].params!.arrivalShape
    expect(shape(two)).toEqual(both())
    expect(shape(setShape(two, 'in', 'hourly', undefined))).toEqual({ weekly: both().weekly })
    expect(shape(setShape(one, 'in', 'hourly', undefined))).toBeUndefined()
    expect(shape(w)).toBeUndefined()
  })

  it('a shape survives saving and opening, also with an empty box', () => {
    const w = map(both())
    ;(w.nodes[0].params!.arrivalShape as ArrivalShape).hourly![9] = NaN
    const project = withCurrentWorkflow(emptyProject(w.settings), w)
    expect(currentWorkflow(parseProject(serializeProject(project)))).toEqual(w)
  })

  it('a file with a broken shape is refused', () => {
    const file = (arrivalShape: unknown): string =>
      serializeProject(withCurrentWorkflow(emptyProject(map().settings), map(arrivalShape as ArrivalShape)))
    expect(() => parseProject(file({ hourly: [1, 2, 3] }))).toThrow('arrivalShape.hourly must be a list of 24 numbers')
    expect(() => parseProject(file({ weekly: [1, 1, 1, 1, 1, 1, 'x'] }))).toThrow('arrivalShape.weekly must be a list of 7 numbers')
    expect(() => parseProject(file('busy'))).toThrow('arrivalShape must be an object')
  })

  it('says in words what is set, and what an hourly volume means per day', () => {
    expect(describeShape(undefined)).toBe('is spread evenly over 24 hours, the same every day of the week.')
    expect(describeShape(both())).toBe('follows your curve through the day, and differs by weekday.')
    expect(averagePerDay({ demandRate: 10, demandUnit: 'hour' })).toBe(240)
  })
})

describe('arrivals by month (seasons)', () => {
  const months = (): ArrivalShape => ({ monthly: [...DEFAULT_MONTHLY] })
  const processFrom = (shape: ArrivalShape, startDate: string) =>
    compileArrivalPattern(compileWorkflow(map(shape, 'day', 240, startDate)).model!.sources[0].pattern!, startDate)
  /** Minutes from 2027-01-01 to the first day of month m (0 = January) of 2027. */
  const monthStart = (m: number): number => sum(DAYS_IN_MONTH.slice(0, m)) * DAY

  it('defaults to the reference scenario: winter 120, summer 80, other months 100', () => {
    expect(DEFAULT_MONTHLY).toEqual([120, 120, 100, 100, 100, 80, 80, 80, 100, 100, 100, 120])
  })

  it('keeps the yearly total whatever the shapes (REQ-046)', () => {
    expect(processFrom(months(), '2027-01-01').expectedBetween(0, 365 * DAY)).toBeCloseTo(240 * 365, 4)
    // With a weekday shape too, a 365-day year is 52 weeks and one extra day, so allow 0.5%.
    const all = processFrom({ ...both(), ...months() }, '2027-01-01').expectedBetween(0, 365 * DAY)
    expect(Math.abs(all / (240 * 365) - 1)).toBeLessThan(0.005)
  })

  it('the numbers on screen for each month are the ones the engine uses', () => {
    const process = processFrom(months(), '2027-01-01')
    const shown = arrivalsBySlot('monthly', DEFAULT_MONTHLY, 240)
    expect(sum(shown)).toBeCloseTo(240 * 365, 6)
    shown.forEach((n, m) => expect(process.expectedBetween(monthStart(m), monthStart(m) + DAYS_IN_MONTH[m] * DAY)).toBeCloseTo(n, 6))
    // A month with more days gets more work at the same weight.
    expect(shown[0]).toBeGreaterThan(shown[1])
  })

  it('the start date decides the season: two weeks in January bring 1.5 times the work of two weeks in July', () => {
    const twoWeeks = (startDate: string): number => processFrom(months(), startDate).expectedBetween(0, 14 * DAY)
    expect(twoWeeks('2027-01-04') / twoWeeks('2027-07-05')).toBeCloseTo(1.5, 6)
    const arrived = (startDate: string): number => {
      const { model } = compileWorkflow(map(months(), 'day', 240, startDate))
      return runNetwork(model!, { duration: 14 * DAY, seed: 1, startDate }).arrived
    }
    // 120% and 80% of 3,360 expected, with Poisson noise of about ±70.
    expect(arrived('2027-01-04')).toBeGreaterThan(3800)
    expect(arrived('2027-07-05')).toBeLessThan(2900)
  })

  it('counts as a shape, on its own or with the others', () => {
    expect(hasShape(undefined)).toBe(false)
    expect(hasShape({})).toBe(false)
    expect(hasShape(months())).toBe(true)
    const [source] = compileWorkflow(map(months())).model!.sources
    expect(source.pattern).toEqual({ perDay: 240, hourly: undefined, weekly: undefined, monthly: [...DEFAULT_MONTHLY] })
  })

  it('a bad month stops the run and says which', () => {
    const m = [...DEFAULT_MONTHLY]
    m[6] = NaN
    expect(errors(map({ monthly: m }))).toEqual(['Input "Calls": Arrivals by month: July needs a number, 0 or more.'])
    expect(errors(map({ monthly: Array(12).fill(0) }))).toEqual(['Input "Calls": Arrivals by month: at least one number must be more than 0.'])
    expect(shapeIssue('monthly', [1, 2, 3])).toBe('Arrivals by month need 12 numbers.')
  })

  it('is set, saved and opened like the other shapes, and a broken one is refused', () => {
    const w = setShape(map(both()), 'in', 'monthly', DEFAULT_MONTHLY)
    expect(w.nodes[0].params!.arrivalShape).toEqual({ ...both(), ...months() })
    const project = withCurrentWorkflow(emptyProject(w.settings), w)
    expect(currentWorkflow(parseProject(serializeProject(project)))).toEqual(w)
    const broken = withCurrentWorkflow(emptyProject(w.settings), map({ monthly: [1, 2] }))
    expect(() => parseProject(serializeProject(broken))).toThrow('arrivalShape.monthly must be a list of 12 numbers')
  })

  it('says in words that work differs by month, here and in the results', async () => {
    expect(describeShape(months())).toBe('is spread evenly over 24 hours, the same every day of the week, and differs by month.')
    expect(describeShape({ ...both(), ...months() })).toBe('follows your curve through the day, and differs by weekday and by month.')
    const view = JSON.stringify(buildResultsView(await runWorkflow(map(months()), { replications: 2 }, inThreadExecutor)))
    expect(view).toContain('New work at “Calls” is spread evenly over 24 hours, the same every day of the week, and differs by month.')
  })
})
