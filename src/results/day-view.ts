/**
 * The day-by-day side of the results (REQ-037): what arrived, what was finished and what was
 * still open each day, as ranges over the repeats, and one plain sentence on how it went.
 * Pure functions, no React. Days count from 1.
 */
import { WEEKDAYS, weekOffsetOfDate } from '../simulation/des/calendar'
import type { NetworkSummary, Range } from '../simulation/des/run-summary'
import { MINUTES_PER_DAY } from '../utils/compile-workflow'
import { addDays, formatDate } from '../utils/run-period'
import { worksOn, type WorkingHours } from '../utils/working-hours'
import { formatCount, formatPercent, rangeCell, type RangeCell } from './results-view'

const DAYS_PER_WEEK = 7

export interface DayRow {
  /** 1 for the first day. */
  day: number
  /** "Mon, Jan 4", or empty when the project has no start date. */
  date: string
  /** Nobody is at work at any step on this day. */
  dayOff: boolean
  /** The run stopped before the day was over. */
  partDay: boolean
  arrived: RangeCell
  finished: RangeCell
  open: RangeCell
  /** Items waiting at each step at the end of the day, in the order of `DaysView.steps`. */
  waiting: RangeCell[]
  /** Items held before each full step at the end of the day, in the order of `DaysView.held`. */
  held: RangeCell[]
  /** Share of each step's workable time spent working that day, in the order of `DaysView.steps` (SIM-86). */
  busy: RangeCell[]
  /** Figures for the chart: open at the end of the day. */
  openRange: ChartRange
  /** Figures for the chart: % busy at each step, as shares (0.8 = 80%), in the order of `DaysView.steps`. */
  busyRange: ChartRange[]
}

/** P10, P50 and P90 of one day. NaN when no run had a figure that day, such as % busy on a day off. */
export type ChartRange = Pick<Range, 'p10' | 'p50' | 'p90'>

const chartRange = (r: Range): ChartRange => ({ p10: r.p10, p50: r.p50, p90: r.p90 })

export interface DaysView {
  story: string
  steps: { id: string; label: string }[]
  /** The steps whose limit holds new work (SIM-117). */
  held: { id: string; label: string }[]
  rows: DayRow[]
}

export function buildDaysView(
  summary: NetworkSummary,
  labels: Record<string, string>,
  period: { startDate?: string; minutes: number },
  hoursByStep: Record<string, readonly WorkingHours[]>,
  /** Steps done by others. Nothing ever waits there. */
  outside: readonly string[] = [],
): DaysView {
  const { startDate, minutes } = period
  // The engine starts a run with no date on a Monday.
  const firstWeekday = startDate === undefined ? 0 : weekOffsetOfDate(startDate) / MINUTES_PER_DAY
  const steps = Object.keys(summary.steps).filter((id) => !outside.includes(id)).map((id) => ({ id, label: labels[id] || id }))
  const held = steps.filter((s) => summary.steps[s.id].heldByDay)
  const hours = Object.values(hoursByStep).flat()
  const rows = summary.openByDay.map((open, i): DayRow => {
    const weekday = WEEKDAYS[(firstWeekday + i) % DAYS_PER_WEEK]
    return {
      day: i + 1,
      date: startDate === undefined ? '' : formatDate(addDays(startDate, i), false),
      dayOff: hours.length > 0 && hours.every((h) => !worksOn(h, weekday)),
      partDay: (i + 1) * MINUTES_PER_DAY > minutes,
      arrived: rangeCell(summary.arrivedByDay[i], formatCount),
      finished: rangeCell(summary.exitedByDay[i], formatCount),
      open: rangeCell(open, formatCount),
      waiting: steps.map((s) => rangeCell(summary.steps[s.id].backlogByDay[i], formatCount)),
      held: held.map((s) => rangeCell(summary.steps[s.id].heldByDay![i], formatCount)),
      busy: steps.map((s) => rangeCell(summary.steps[s.id].busyByDay[i], formatPercent)),
      openRange: chartRange(open),
      busyRange: steps.map((s) => chartRange(summary.steps[s.id].busyByDay[i])),
    }
  })
  return { story: buildStory(summary, rows, steps), steps, held, rows }
}

/** What the chart shows: open work at the end of the day, or % busy at one step. */
export type DaySeries =
  | { kind: 'open' }
  | { kind: 'busy'; index: number; label: string }

/** Runs of consecutive days that have a figure. A day with none (NaN) breaks the line. */
export function segments(values: number[]): number[][] {
  const out: number[][] = []
  values.forEach((v, i) => {
    if (!Number.isFinite(v)) return
    const last = out[out.length - 1]
    if (last && last[last.length - 1] === i - 1) last.push(i)
    else out.push([i])
  })
  return out
}

/** The day's figures for the series. */
export function seriesOf(series: DaySeries): {
  range: (r: DayRow) => ChartRange
  cell: (r: DayRow) => RangeCell
  format: (v: number) => string
  percent: boolean
} {
  return series.kind === 'open'
    ? { range: (r) => r.openRange, cell: (r) => r.open, format: formatCount, percent: false }
    : { range: (r) => r.busyRange[series.index], cell: (r) => r.busy[series.index], format: formatPercent, percent: true }
}

const items = (open: string): string => `${open} ${open === '1' ? 'item' : 'items'} open`
const nameOf = (r: DayRow): string => `day ${r.day}${r.date ? ` (${r.date})` : ''}`

/**
 * How it went, in facts only. A run longer than a week also compares its last day with the
 * same weekday a week earlier, because weekends make the numbers rise and fall every week.
 */
function buildStory(summary: NetworkSummary, rows: DayRow[], steps: DaysView['steps']): string {
  const first = rows[0]
  const last = rows[rows.length - 1]
  const queues = steps.map((s) => ({ label: s.label, waiting: summary.steps[s.id].backlogByDay[rows.length - 1].p50 }))
  const longest = queues.reduce((a, b) => (b.waiting > a.waiting ? b : a), queues[0])
  const queue = longest && Math.round(longest.waiting) > 0 ? ` The longest queue at that point was ${longest.label}, with ${formatCount(longest.waiting)} waiting.` : ''
  if (rows.length === 1) return `The day ended with ${items(first.open.mid)}.${queue}`

  const peak = rows.reduce((a, b) => (b.openRange.p50 > a.openRange.p50 ? b : a), first)
  const start = `Day 1 ended with ${items(first.open.mid)}.`
  const high = peak === first || peak === last ? '' : ` The most was ${peak.open.mid}, at the end of ${nameOf(peak)}.`
  const highest = peak === last ? ', the most of any day' : ''
  const earlier = rows.length > DAYS_PER_WEEK && !last.partDay ? rows[rows.length - 1 - DAYS_PER_WEEK] : undefined
  const week = earlier ? `, against ${earlier.open.mid} a week earlier` : ''
  return `${start}${high} The last day, ${nameOf(last)}, ended with ${last.open.mid}${week}${highest}.${queue}`
}
