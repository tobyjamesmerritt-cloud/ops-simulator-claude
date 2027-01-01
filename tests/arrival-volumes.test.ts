/** SIM-63 (REQ-046): arrivals per week or month, and how weeks fit into months. */
import { describe, it, expect } from 'vitest'
import type { ArrivalShape, ArrivalVolumes, WorkCalendar, Workflow } from '../src/types'
import { parseProject, serializeProject } from '../src/project/project-file'
import { currentWorkflow, emptyProject, withCurrentWorkflow } from '../src/project/project'
import { buildResultsView } from '../src/results/results-view'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { compileArrivalPattern, validateArrivalPattern } from '../src/simulation/des/arrival-pattern'
import { runNetwork } from '../src/simulation/des/network'
import { averagePerDay, DEFAULT_HOURLY, DEFAULT_WEEKLY, volumesOf } from '../src/utils/arrival-shape'
import { averagePerRunDay, convertVolumes, pastedNumbers, setByPeriod, setUnit, setVolumes, volumeByDay } from '../src/utils/arrival-volumes'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { dateOfDay, dayOfDate, periodOf, workYear, yearPeriods } from '../src/utils/work-calendar'

const DAY = 1440
const at = { x: 0, y: 0 }
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0)
const CALENDAR: WorkCalendar = { months: 'calendar', yearStart: 1 }
const W544: WorkCalendar = { months: '5-4-4', yearStart: 1 }
const byMonth = (values = Array.from({ length: 12 }, (_, i) => 1000 + 100 * i)): ArrivalVolumes => ({ per: 'month', values })
const byWeek = (values = Array.from({ length: 52 }, (_, i) => 100 + i)): ArrivalVolumes => ({ per: 'week', values })

function map(params: Record<string, unknown>, settings: Partial<Workflow['settings']> = {}): Workflow {
  return {
    nodes: [
      { id: 'in', type: 'input', position: at, label: 'Calls', params },
      { id: 'a', type: 'processor', position: at, label: 'Answer', params: { staffCount: 500, meanHandleTime: 1, handleTimeDist: 'flat', igoRate: 1, nigoRate: 0, escalationRate: 0 } },
      { id: 'done', type: 'endpoint', position: at, label: 'Done' },
    ],
    connections: [
      { id: '1', fromNode: 'in', fromPort: 'claims', toNode: 'a', toPort: 'claims' },
      { id: '2', fromNode: 'a', fromPort: 'igo', toNode: 'done', toPort: 'claims' },
    ],
    settings: { granularity: 'day', speed: 1, runDuration: 28, startDate: '2027-01-04', ...settings },
  }
}
const params = (w: Workflow): Record<string, unknown> => w.nodes[0].params!
const errors = (w: Workflow): string[] => compileWorkflow(w).errors.map((e) => e.message)
const expected = (w: Workflow, fromDay: number, toDay: number): number =>
  compileArrivalPattern(compileWorkflow(w).model!.sources[0].pattern!, w.settings.startDate).expectedBetween(fromDay * DAY, toDay * DAY)

describe('weeks and months', () => {
  it('weeks are the ISO weeks when the year starts in January, with a 53rd in some years', () => {
    const week = (date: string): [number, string, number] => {
      const day = dayOfDate(date)
      const year = workYear(CALENDAR, day)
      return [periodOf(CALENDAR, 'week', day).index + 1, dateOfDay(year.start), year.weeks]
    }
    expect(week('2027-01-01')).toEqual([53, '2025-12-29', 53])
    expect(week('2027-01-04')).toEqual([1, '2027-01-04', 52])
    expect(week('2024-12-30')).toEqual([1, '2024-12-30', 52])
    expect(week('2021-01-03')).toEqual([53, '2019-12-30', 53])
  })

  it.each([['5-4-4', [5, 4, 4]], ['4-5-4', [4, 5, 4]], ['4-4-5', [4, 4, 5]]] as const)('%s splits each quarter of 13 weeks', (months, quarter) => {
    const periods = yearPeriods({ months, yearStart: 1 }, 'month', dayOfDate('2027-06-15'))
    expect(periods.map((p) => p.days / 7)).toEqual([...quarter, ...quarter, ...quarter, ...quarter])
    expect(periods.map((p) => p.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(dateOfDay(periods[0].start)).toBe('2027-01-04')
  })

  it('the 53rd week joins the last month', () => {
    const december = periodOf(W544, 'month', dayOfDate('2027-01-01'))
    expect(december).toMatchObject({ index: 11, days: 35, usualDays: 28 })
    expect(dateOfDay(december.start + december.days)).toBe('2027-01-04')
  })

  it('a year can start in another month, and keeps the names of the months', () => {
    const april: WorkCalendar = { months: '5-4-4', yearStart: 4 }
    const periods = yearPeriods(april, 'month', dayOfDate('2027-02-15'))
    expect(periods.map((p) => p.index)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1, 2])
    expect(dateOfDay(periods[0].start)).toBe('2026-03-30') // the Monday nearest to April 1, 2026
  })

  it('every day is in exactly one period, for 30 years of every calendar', () => {
    for (const months of ['calendar', '5-4-4', '4-5-4', '4-4-5'] as const) for (const yearStart of [1, 2, 7, 11]) for (const kind of ['week', 'month'] as const) {
      const calendar = { months, yearStart }
      let day = periodOf(calendar, kind, dayOfDate('2020-01-01')).start
      while (day < dayOfDate('2050-01-01')) {
        const p = periodOf(calendar, kind, day)
        if (p.start !== day || periodOf(calendar, kind, day + p.days - 1).start !== day) throw new Error(`${months} ${yearStart} ${kind} ${dateOfDay(day)}`)
        day += p.days
      }
    }
  })
})

describe('one average per week or month', () => {
  it('becomes a daily average: a month is a twelfth of a year', () => {
    expect(averagePerDay({ demandRate: 700, demandUnit: 'week' })).toBe(100)
    expect(averagePerDay({ demandRate: 3650, demandUnit: 'month' })).toBeCloseTo(120, 9)
    expect(averagePerDay({ demandRate: 1300, demandUnit: 'month' }, W544) * 91).toBeCloseTo(3900, 9)
  })

  it('runs at that average, with or without a curve', () => {
    for (const arrivalShape of [undefined, { weekly: [...DEFAULT_WEEKLY] }]) {
      const { model } = compileWorkflow(map({ demandRate: 7000, demandUnit: 'week', arrivalShape }))
      const arrived = runNetwork(model!, { duration: 28 * DAY, seed: 1, startDate: '2027-01-04' }).arrived
      expect(Math.abs(arrived - 28_000)).toBeLessThan(4 * Math.sqrt(28_000))
    }
  })
})

describe('a number for each week or month', () => {
  it('each month gets its own total, whatever the curves and however its days fall', () => {
    for (const calendar of [CALENDAR, W544]) for (const arrivalShape of [undefined, { weekly: [...DEFAULT_WEEKLY], hourly: [...DEFAULT_HOURLY] }]) {
      const w = map({ volumes: byMonth(), demandUnit: 'month', arrivalShape }, { calendar, runDuration: 366, startDate: '2028-01-03' })
      const first = dayOfDate('2028-01-03')
      for (const p of yearPeriods(calendar, 'month', dayOfDate('2028-06-01')).filter((p) => p.start >= first)) {
        expect(expected(w, p.start - first, p.start - first + p.days)).toBeCloseTo(1000 + 100 * p.index, 5)
      }
    }
  })

  it('each week gets its own total, and a 53rd week is as busy as the 52nd', () => {
    const w = map({ volumes: byWeek(), demandUnit: 'week' }, { startDate: '2026-12-21', runDuration: 21 })
    expect([0, 1, 2].map((i) => Math.round(expected(w, i * 7, i * 7 + 7)))).toEqual([151, 151, 100])
  })

  it('in a year of 53 weeks, a last month of 5 weeks keeps the pace of its usual 4', () => {
    const daily = volumeByDay(byMonth(), W544, dayOfDate('2026-11-30'), 35)
    expect(sum(daily)).toBeCloseTo((2100 * 5) / 4, 6)
  })

  it('a run sees the change of month, and nothing arrives in a month of 0', () => {
    const values = Array<number>(12).fill(0)
    values[1] = 2800
    const w = map({ volumes: byMonth(values), demandUnit: 'month' }, { startDate: '2027-01-25', runDuration: 14 })
    const { model } = compileWorkflow(w)
    const arrived = (days: number): number => runNetwork(model!, { duration: days * DAY, seed: 1, startDate: '2027-01-25' }).arrived
    expect(arrived(7)).toBe(0)
    expect(Math.abs(arrived(14) - 700)).toBeLessThan(4 * Math.sqrt(700))
    expect(averagePerRunDay(params(w), w.settings)).toBeCloseTo(50, 9)
  })

  it('a bad box, or no work in the run, stops the run and says why', () => {
    const values = byMonth().values
    values[6] = NaN
    expect(errors(map({ volumes: byMonth(values), demandUnit: 'month' }))).toEqual(['Input "Calls": Arrivals for each month: July needs a number, 0 or more.'])
    const summer = Array<number>(12).fill(0)
    summer[6] = 10
    // Marked, so that the Run box still opens and another period can be chosen.
    expect(compileWorkflow(map({ volumes: byMonth(summer), demandUnit: 'month' })).errors).toEqual([
      { id: 'in', wrongPeriod: true, message: 'Input "Calls": No work arrives in the period of the run. Run another period, or put a number above 0 in a month that the run covers.' },
    ])
    expect(errors(map({ volumes: byMonth(summer), demandUnit: 'month' }, { startDate: '2027-07-05' }))).toEqual([])
  })
})

describe('changing between units', () => {
  const start = (unit: string, rate: number, calendar = CALENDAR): Workflow => map({ demandRate: rate, demandUnit: unit }, { calendar })

  it('starts each month at the average, so a 5-week month is bigger', () => {
    expect(volumesOf(params(setByPeriod(start('month', 1300, W544), 'in', true)))!.values.slice(0, 3)).toEqual([1500, 1200, 1200])
    const back = setByPeriod(setByPeriod(start('month', 1300, W544), 'in', true), 'in', false)
    expect(params(back)).toMatchObject({ demandRate: 1300, demandUnit: 'month', volumes: undefined })
    expect(setByPeriod(start('day', 10), 'in', true)).toEqual(start('day', 10))
  })

  it('months of whole weeks become weeks and back without loss', () => {
    const months = byMonth([500, 400, 400, 1000, 800, 800, 500, 400, 400, 1000, 800, 800])
    const weeks = convertVolumes(months, 'week', W544, dayOfDate('2027-01-04'))
    expect(weeks.values.slice(0, 14)).toEqual([...Array(13).fill(100), 200])
    expect(convertVolumes(weeks, 'month', W544, dayOfDate('2027-01-04'))).toEqual(months)
  })

  it('a year with a 53rd week converts the same way', () => {
    const weeks = convertVolumes(byMonth([500, 400, 400, 500, 400, 400, 500, 400, 400, 500, 400, 400]), 'week', W544, dayOfDate('2026-06-01'))
    expect(weeks.values).toEqual(Array(52).fill(100))
    expect(convertVolumes(weeks, 'month', W544, dayOfDate('2026-06-01')).values[11]).toBe(400)
  })

  it('calendar months keep the yearly total, and a week across two months takes from both', () => {
    for (const volumes of [byMonth(), byWeek()]) {
      const other = convertVolumes(volumes, volumes.per === 'week' ? 'month' : 'week', CALENDAR, dayOfDate('2027-01-04'))
      expect(sum(other.values)).toBeCloseTo(sum(volumes.values), 6)
    }
    // March 2027 ends on a Wednesday, so its last week has 3 of its days.
    const march = convertVolumes(byMonth([0, 0, 310, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'week', CALENDAR, dayOfDate('2027-01-04'))
    expect(march.values.slice(7, 14)).toEqual([0, 70, 70, 70, 70, 30, 0])
  })

  it('an empty box only empties the periods it is part of', () => {
    const values = Array<number>(52).fill(700)
    values[20] = NaN // May 24 to 30
    const months = convertVolumes(byWeek(values), 'month', CALENDAR, dayOfDate('2027-01-04')).values
    expect(months.map(Number.isNaN)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((m) => m === 4))
    expect(months[5]).toBe(3000)
  })

  it('the unit can go to a day, which gives one average again', () => {
    const w = map({ volumes: byWeek(Array(52).fill(700)), demandUnit: 'week' })
    expect(params(setUnit(w, 'in', 'day'))).toMatchObject({ demandUnit: 'day', demandRate: 100, volumes: undefined })
    expect(volumesOf(params(setUnit(w, 'in', 'month')))!.per).toBe('month')
    expect(params(setUnit(start('day', 10), 'in', 'month'))).toMatchObject({ demandUnit: 'month', demandRate: 10 })
  })

  it('a column from a spreadsheet fills the boxes from the one it is pasted in', () => {
    expect(pastedNumbers('1,200\r\n1 300\r\n1400.5\r\n')).toEqual([1200, 1300, 1400.5])
    expect(pastedNumbers('10\t20')).toEqual([10, 20])
    expect(pastedNumbers('10\n\n30\n')).toEqual([10, NaN, 30]) // a blank week stays in its place
    expect(pastedNumbers('1200')).toBeNull()
    expect(pastedNumbers('Jan\n12')).toBeNull()
    const order = [3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1, 2]
    const w = setVolumes(map({ volumes: byMonth(Array(12).fill(0)) }), 'in', 11, [1, 2, 3, 4, 5, 6], order)
    expect(volumesOf(params(w))!.values).toEqual([2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 1])
  })
})

describe('saving, opening and the results', () => {
  const file = (w: Workflow): string => serializeProject(withCurrentWorkflow(emptyProject(w.settings), w))

  it('survives saving and opening, also with an empty box', () => {
    const values = byWeek().values
    values[3] = NaN
    const w = map({ volumes: byWeek(values), demandUnit: 'week' }, { calendar: W544 })
    expect(currentWorkflow(parseProject(file(w)))).toEqual(w)
  })

  it('refuses a broken file', () => {
    expect(() => parseProject(file(map({ volumes: { per: 'month', values: [1] } })))).toThrow('volumes.values must be a list of 12 numbers')
    expect(() => parseProject(file(map({ volumes: { per: 'year', values: [1] } })))).toThrow('needs per as week or month')
    expect(() => parseProject(file(map({}, { calendar: { months: '6-4-3', yearStart: 1 } as unknown as WorkCalendar })))).toThrow('needs months as calendar, 5-4-4')
    expect(() => parseProject(file(map({}, { calendar: { months: '5-4-4', yearStart: 13 } })))).toThrow('needs yearStart as a month, 1 to 12')
  })

  it('the results say that each month has its own number', async () => {
    const arrivalShape: ArrivalShape = { weekly: [...DEFAULT_WEEKLY] }
    const view = JSON.stringify(buildResultsView(await runWorkflow(map({ volumes: byMonth(), demandUnit: 'month', arrivalShape }), { replications: 2 }, inThreadExecutor)))
    expect(view).toContain('New work at “Calls” has its own number for each month, is spread evenly over 24 hours, and differs by weekday.')
  })
})

describe('engine: one weight for each day of the run', () => {
  const pattern = { perDay: 30, daily: [0, 1, 2], hourly: DEFAULT_HOURLY }

  it('keeps the average over its days, and nothing arrives after the last', () => {
    const p = compileArrivalPattern(pattern)
    expect([0, 1, 2, 3].map((d) => p.expectedBetween(d * DAY, (d + 1) * DAY)).map((n) => +n.toFixed(6))).toEqual([0, 30, 60, 0])
    expect(p.next(3 * DAY, { next: () => 0.5 })).toBe(Infinity)
    expect(p.next(0, { next: () => 0.5 })).toBeGreaterThan(DAY)
  })

  it('says what is wrong with it', () => {
    const said = (x: unknown): string => validateArrivalPattern(x, 'p').map((i) => `${i.path}: ${i.message}`).join(' | ')
    expect(said(pattern)).toBe('')
    expect(said({ ...pattern, weekly: Array(7).fill(1) })).toBe('p.daily: daily cannot be combined with weekly or monthly')
    expect(said({ perDay: 1, daily: [] })).toContain('p.daily')
    expect(said({ perDay: 1, daily: [0, 0] })).toContain('at least one weight above 0')
    expect(said({ perDay: 1, daily: [1, NaN] })).toContain('p.daily[1]')
  })
})
