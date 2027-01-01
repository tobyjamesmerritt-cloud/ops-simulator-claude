/**
 * How much work arrives (SIM-63): one average per hour, day, week or month, or a number for
 * each week or month of the year. The shapes in arrival-shape.ts then say when in the day and
 * week it comes.
 *
 * Numbers for each week or month repeat every year. Each one is the total of that week or
 * month, whichever weekdays it holds. A 53rd week is as busy as the week (or month) before it.
 */
import { updateNode } from '../canvas/workflow-edit'
import type { ArrivalUnit, ArrivalVolumes, WorkCalendar, Workflow } from '../types'
import { averagePerDay, volumesOf } from './arrival-shape'
import { defaultStartDate, runDays } from './run-period'
import { DEFAULT_CALENDAR, dayOfDate, MONTHS, periodOf, WEEKS_PER_YEAR, weekdayOf, yearPeriods, type PeriodKind } from './work-calendar'

type Params = Record<string, unknown> | undefined
type Settings = Workflow['settings']

export const ARRIVAL_UNITS: readonly ArrivalUnit[] = ['hour', 'day', 'week', 'month']

export const PERIODS_PER_YEAR: Record<PeriodKind, number> = { week: WEEKS_PER_YEAR, month: 12 }

export const calendarOf = (settings: Settings): WorkCalendar => settings.calendar ?? DEFAULT_CALENDAR

/** First day of the run, or the one the Run box will offer. */
export const firstRunDay = (settings: Settings): number => dayOfDate(settings.startDate ?? defaultStartDate())

export const periodName = (per: PeriodKind, index: number): string => (per === 'week' ? `Week ${index + 1}` : MONTHS[index])

/** What stops the numbers from running, or null. */
export function volumesIssue({ per, values }: ArrivalVolumes): string | null {
  const count = PERIODS_PER_YEAR[per]
  if (values.length !== count) return `Arrivals for each ${per} need ${count} numbers.`
  const bad = values.findIndex((v) => !(Number.isFinite(v) && v >= 0))
  return bad === -1 ? null : `Arrivals for each ${per}: ${periodName(per, bad)} needs a number, 0 or more.`
}

/** Average new work on each of `days` days from `first`. `weekly` moves work within a week or month, never between them. */
export function volumeByDay(volumes: ArrivalVolumes, calendar: WorkCalendar, first: number, days: number, weekly?: readonly number[]): number[] {
  const weight = (day: number): number => (weekly ? weekly[weekdayOf(day)] : 1)
  const out: number[] = []
  while (out.length < days) {
    const day = first + out.length
    const period = periodOf(calendar, volumes.per, day)
    const value = volumes.values[Math.min(period.index, volumes.values.length - 1)] * (period.days / period.usualDays)
    let total = 0
    for (let d = 0; d < period.days; d++) total += weight(period.start + d)
    for (let d = day; d < period.start + period.days && out.length < days; d++) out.push((value * weight(d)) / total)
  }
  return out
}

/** Average new work on each day of the run, for an input with a number for each week or month. */
export function runVolumeByDay(volumes: ArrivalVolumes, settings: Settings, weekly?: readonly number[]): number[] {
  return volumeByDay(volumes, calendarOf(settings), firstRunDay(settings), runDays(settings), weekly)
}

/** Average new work a day in the period of the run, before any curve by weekday. */
export function averagePerRunDay(params: Params, settings: Settings): number {
  const volumes = volumesOf(params)
  if (!volumes) return averagePerDay(params, calendarOf(settings))
  const days = runVolumeByDay(volumes, settings)
  return days.reduce((a, b) => a + b, 0) / days.length
}

/** Rounds to whole items, or to tenths when numbers are small. The total stays what it was, rounded. */
function roundKeepingTotal(values: readonly number[]): number[] {
  const scale = values.some((v) => v > 0 && v < 20) ? 10 : 1
  let exact = 0
  let given = 0
  return values.map((v) => {
    // An empty box stays empty, and leaves the rest alone.
    if (Number.isNaN(v)) return v
    exact += v * scale
    const next = Math.round(exact) - given
    given += next
    return next / scale
  })
}

const tidy = (n: number): number => (Number.isFinite(n) ? +n.toFixed(n < 20 ? 2 : 0) : n)

/** The same yearly total and seasons, as numbers for each `per`. A week across two months takes its days from each. */
export function convertVolumes(volumes: ArrivalVolumes, per: PeriodKind, calendar: WorkCalendar, day: number): ArrivalVolumes {
  if (volumes.per === per) return volumes
  const values = Array<number>(PERIODS_PER_YEAR[per]).fill(0)
  for (const p of yearPeriods(calendar, per, day)) {
    const sum = volumeByDay(volumes, calendar, p.start, p.days).reduce((a, b) => a + b, 0)
    values[p.index] = (sum * p.usualDays) / p.days
  }
  // 52 weeks are a day or two short of 12 calendar months.
  const wanted = volumes.values.reduce((a, b) => a + b, 0)
  const got = values.reduce((a, b) => a + b, 0)
  // With an empty box there is no total to keep.
  return { per, values: roundKeepingTotal(got > 0 && Number.isFinite(wanted) ? values.map((v) => (v * wanted) / got) : values) }
}

/** Gives an input a number for each week or month of its own, starting at its average, or one average again. */
export function setByPeriod(workflow: Workflow, inputId: string, on: boolean): Workflow {
  const params = workflow.nodes.find((n) => n.id === inputId)?.params
  const calendar = calendarOf(workflow.settings)
  const perDay = averagePerDay(params, calendar)
  const volumes = volumesOf(params)
  if (!on) return volumes ? updateNode(workflow, inputId, { params: { volumes: undefined, demandUnit: volumes.per, demandRate: perPeriod(perDay, volumes.per, calendar) } }) : workflow
  const per = params?.demandUnit
  if (volumes || (per !== 'week' && per !== 'month')) return workflow
  const values = Array<number>(PERIODS_PER_YEAR[per]).fill(0)
  for (const p of yearPeriods(calendar, per, firstRunDay(workflow.settings))) values[p.index] = perDay * p.usualDays
  return updateNode(workflow, inputId, { params: { volumes: { per, values: Number.isFinite(perDay) ? roundKeepingTotal(values) : values } } })
}

function perPeriod(perDay: number, unit: ArrivalUnit, calendar: WorkCalendar): number {
  const rate = averagePerDay({ demandRate: 1, demandUnit: unit }, calendar)
  return tidy(perDay / rate)
}

/** Changes the unit. Numbers for each week become numbers for each month and back; for an hour or a day they become one average. */
export function setUnit(workflow: Workflow, inputId: string, unit: ArrivalUnit): Workflow {
  const params = workflow.nodes.find((n) => n.id === inputId)?.params
  const volumes = volumesOf(params)
  if (!volumes) return updateNode(workflow, inputId, { params: { demandUnit: unit } })
  const calendar = calendarOf(workflow.settings)
  if (unit === 'week' || unit === 'month') {
    return updateNode(workflow, inputId, { params: { demandUnit: unit, volumes: convertVolumes(volumes, unit, calendar, firstRunDay(workflow.settings)) } })
  }
  return updateNode(workflow, inputId, { params: { demandUnit: unit, volumes: undefined, demandRate: perPeriod(averagePerDay(params, calendar), unit, calendar) } })
}

/** Puts numbers in the boxes from `index` on, for one typed number or a column pasted from a spreadsheet. `order` is the order on screen. */
export function setVolumes(workflow: Workflow, inputId: string, index: number, numbers: readonly number[], order: readonly number[]): Workflow {
  const volumes = volumesOf(workflow.nodes.find((n) => n.id === inputId)?.params)
  if (!volumes) return workflow
  const values = [...volumes.values]
  const from = order.indexOf(index)
  numbers.forEach((n, i) => { if (from + i < order.length) values[order[from + i]] = n })
  return updateNode(workflow, inputId, { params: { volumes: { ...volumes, values } } })
}

/** Numbers copied from a spreadsheet, in a row or a column. A blank cell is NaN, an empty box. Null when the text is one cell or not only numbers. */
export function pastedNumbers(text: string): number[] | null {
  const cells = text.replace(/[\r\n]+$/, '').split(/\r\n|[\t\r\n]/).map((c) => c.trim().replace(/[,\s](?=\d{3}(\D|$))/g, ''))
  const numbers = cells.map((c) => (c === '' ? NaN : Number(c)))
  return cells.length > 1 && cells.some((c) => c !== '') && cells.every((c, i) => c === '' || Number.isFinite(numbers[i])) ? numbers : null
}

/** e.g. "week" when the input has a number for each week. */
export const volumesPer = (params: Params): PeriodKind | undefined => volumesOf(params)?.per

/** Whether weeks or months matter to any input, so that the calendar is worth showing. */
export const usesCalendar = (workflow: Workflow): boolean =>
  workflow.nodes.some((n) => n.type === 'input' && ((volumesPer(n.params) ?? n.params?.demandUnit) === 'month' || volumesPer(n.params) !== undefined))

