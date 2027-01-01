/**
 * When work arrives (SIM-63): how an input's average volume is spread over the hours of the
 * day and the days of the week. Missing means evenly.
 *
 * The numbers are relative weights, as in the engine (arrival-pattern.ts). Percentages and
 * real counts both work, and no shape ever changes the average volume.
 */
import type { ArrivalShape, ArrivalVolumes, WorkCalendar, Workflow } from '../types'
import { updateNode } from '../canvas/workflow-edit'
import { WEEKDAYS } from '../simulation/des/calendar'
import { DEFAULT_CALENDAR, daysPerYear, WEEKS_PER_YEAR } from './work-calendar'
import { dayName } from './working-hours'

/**
 * Starting shape by hour, midnight first. The PO described it (2026-12-29): a national
 * Canadian call centre, 8 am to 8 pm, busiest from 10 to 12 and 1 to 3, with a small dip at
 * noon. The exact percentages are guesses that fit that. Total 100.
 */
export const DEFAULT_HOURLY: readonly number[] = [
  0, 0, 0, 0, 0, 0, 0, 0,
  5, 9, 12, 12, 9, 12, 12, 9, 8, 6, 4, 2,
  0, 0, 0, 0,
]

/** Starting shape by weekday, Monday first. The PO's rough numbers of 2026-11-14; 100 is an average weekday. */
export const DEFAULT_WEEKLY: readonly number[] = [120, 110, 100, 90, 85, 15, 10]

export type ShapeKind = keyof ArrivalShape

/** e.g. "8 am". */
export const clockHour = (h: number): string => `${h % 12 === 0 ? 12 : h % 12} ${h % 24 < 12 ? 'am' : 'pm'}`

/** e.g. "8 am to 9 am". */
export const hourName = (h: number): string => `${clockHour(h)} to ${clockHour(h + 1)}`

/** Everything that differs between the two shapes. `slots` are short names, `slotNames` full ones. */
export const SHAPES: Record<ShapeKind, { start: readonly number[]; name: string; slots: string[]; slotNames: string[] }> = {
  hourly: {
    start: DEFAULT_HOURLY,
    name: 'hour of the day',
    slots: DEFAULT_HOURLY.map((_, h) => clockHour(h)),
    slotNames: DEFAULT_HOURLY.map((_, h) => hourName(h)),
  },
  weekly: { start: DEFAULT_WEEKLY, name: 'day of the week', slots: WEEKDAYS.map(dayName), slotNames: WEEKDAYS.map(dayName) },
}
export const SHAPE_KINDS: readonly ShapeKind[] = ['hourly', 'weekly']

/** The numbers of an input that has one for each week or month. */
export const volumesOf = (params: Record<string, unknown> | undefined): ArrivalVolumes | undefined => params?.volumes as ArrivalVolumes | undefined

/** Average new work a day over a whole year. NaN while a box is empty. */
export function averagePerDay(params: Record<string, unknown> | undefined, calendar: WorkCalendar = DEFAULT_CALENDAR): number {
  const volumes = volumesOf(params)
  if (volumes) return volumes.values.reduce((a, b) => a + b, 0) / (volumes.per === 'week' ? WEEKS_PER_YEAR * 7 : daysPerYear(calendar))
  const rate = params?.demandRate
  if (typeof rate !== 'number') return NaN
  switch (params?.demandUnit) {
    case 'hour': return rate * 24
    case 'week': return rate / 7
    case 'month': return (rate * 12) / daysPerYear(calendar)
    default: return rate
  }
}

/** What stops a shape from running, or null. */
export function shapeIssue(kind: ShapeKind, weights: readonly number[]): string | null {
  const { name, slots, slotNames } = SHAPES[kind]
  if (weights.length !== slots.length) return `Arrivals by ${name} need ${slots.length} numbers.`
  const bad = weights.findIndex((w) => !(Number.isFinite(w) && w >= 0))
  if (bad !== -1) return `Arrivals by ${name}: ${slotNames[bad]} needs a number, 0 or more.`
  if (!weights.some((w) => w > 0)) return `Arrivals by ${name}: at least one number must be more than 0.`
  return null
}

/**
 * Average new work in each slot: in each hour of an average day, or on each weekday.
 * All NaN while the volume or a weight is not usable.
 */
export function arrivalsBySlot(kind: ShapeKind, weights: readonly number[], perDay: number): number[] {
  if (shapeIssue(kind, weights)) return weights.map(() => NaN)
  const total = weights.reduce((a, b) => a + b, 0)
  const volume = kind === 'weekly' ? perDay * 7 : perDay
  return weights.map((w) => (volume * w) / total)
}

/** Sets one shape of an input, or removes it with undefined. */
export function setShape(workflow: Workflow, inputId: string, kind: ShapeKind, weights: readonly number[] | undefined): Workflow {
  const old = workflow.nodes.find((n) => n.id === inputId)?.params?.arrivalShape as ArrivalShape | undefined
  const { [kind]: _old, ...rest } = old ?? {}
  const next: ArrivalShape = weights ? { ...rest, [kind]: [...weights] } : rest
  return updateNode(workflow, inputId, { params: { arrivalShape: Object.keys(next).length > 0 ? next : undefined } })
}

/** Finishes a sentence, e.g. "follows your curve through the day, the same every day of the week." */
export function describeShape(shape: ArrivalShape | undefined, volumesPer?: ArrivalVolumes['per']): string {
  const own = volumesPer ? `has its own number for each ${volumesPer}, ` : ''
  const hours = shape?.hourly ? 'follows your curve through the day' : 'is spread evenly over 24 hours'
  return `${own}${hours}, ${shape?.weekly ? 'and differs by weekday' : 'the same every day of the week'}.`
}
