/**
 * Turns a run's outcome into what the results panel shows: a plain-language headline and
 * rows of ranges. Pure functions, no React, so they are tested directly.
 *
 * Every figure is a range over the replications (CLAUDE.md constraint 3): shown as the
 * median with the P10–P90 spread, never a single run.
 */
import type { RunOutcome } from '../run/run-workflow'
import type { Range, NetworkSummary } from '../simulation/des/run-summary'
import { buildDaysView, type DaysView } from './day-view'
import { describePeriod } from '../utils/run-period'
import { describeWorkingHours } from '../utils/working-hours'

const MINUTES_PER_HOUR = 60
const MINUTES_PER_DAY = 1440

export interface RangeCell {
  /** Median (P50), formatted. */
  mid: string
  /** P10–P90 spread, formatted; empty when every run gave the same figure. */
  spread: string
}

export interface StepRow {
  id: string
  label: string
  utilisation: RangeCell
  meanWait: RangeCell
  backlogAtEnd: RangeCell
  /** e.g. "12 of 30 runs, from day 3"; empty when never overloaded. */
  overload: string
}

export interface TotalsRow {
  label: string
  value: RangeCell
}

export type ResultsView =
  | { kind: 'invalid'; errors: string[]; warnings: string[] }
  | {
      kind: 'done'
      headline: string
      /** The days the run covered and how often it was repeated. */
      period: string
      /** What the run assumed, in plain language, e.g. the shrinkage used. */
      assumptions: string
      totals: TotalsRow[]
      steps: StepRow[]
      /** The same run, day by day. */
      days: DaysView
      warnings: string[]
      replications: number
    }

const whole = new Intl.NumberFormat('en', { maximumFractionDigits: 0 })
const oneDp = new Intl.NumberFormat('en', { maximumFractionDigits: 1 })

export function formatCount(v: number): string {
  return Number.isFinite(v) ? whole.format(v) : '–'
}

export function formatPercent(share: number): string {
  return Number.isFinite(share) ? `${whole.format(share * 100)}%` : '–'
}

/** Minutes in the unit a reader expects: minutes under 2 h, hours under 2 days, else days. */
export function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes)) return '–'
  if (minutes < 2 * MINUTES_PER_HOUR) return `${oneDp.format(minutes)} min`
  if (minutes < 2 * MINUTES_PER_DAY) return `${oneDp.format(minutes / MINUTES_PER_HOUR)} h`
  return `${oneDp.format(minutes / MINUTES_PER_DAY)} days`
}

export function rangeCell(r: Range, format: (v: number) => string): RangeCell {
  if (r.n === 0) return { mid: '–', spread: '' }
  const lo = format(r.p10)
  const hi = format(r.p90)
  return { mid: format(r.p50), spread: lo === hi ? '' : `${lo}–${hi}` }
}

function label(labels: Record<string, string>, id: string): string {
  return labels[id] || id
}

function overloadText(summary: NetworkSummary, id: string): string {
  const o = summary.steps[id].overload
  if (o.runsOverloaded === 0) return ''
  // The engine counts days from 0; people count from 1.
  const from = o.firstDay.n ? `, from day ${formatCount(o.firstDay.p50 + 1)}` : ''
  return `${o.runsOverloaded} of ${summary.replications} runs${from}`
}

export function buildHeadline(summary: NetworkSummary, labels: Record<string, string>): string {
  const arrived = formatCount(summary.arrived.p50)
  const open = formatCount(summary.workInProgressAtEnd.p50)
  // Medians are not additive, so the headline gives no "finished" total; each exit has its own row.
  const base = `About ${arrived} items arrived and ${open} were still open at the end (medians of ${summary.replications} runs).`
  const over = summary.stepsOverloadedInAnyRun
  if (over.length === 0) return `${base} No step was overloaded.`
  const names = over.map((id) => `${label(labels, id)} (${overloadText(summary, id)})`).join(', ')
  return `${base} Overloaded: ${names}.`
}

/** Who works when, less shrinkage, and how the run starts. Steps with other hours are named. */
function buildAssumptions(outcome: Extract<RunOutcome, { status: 'done' }>): string {
  const { shared, byStep } = outcome.workingHours
  const usual = describeWorkingHours(shared)
  const own = Object.entries(byStep)
    .map(([id, w]) => ({ id, hours: describeWorkingHours(w) }))
    .filter((s) => s.hours !== usual)
    .map((s) => `${label(outcome.labels, s.id)} (${s.hours})`)
  const except = own.length ? `, except ${own.join('; ')}` : ''
  return `Assumes people work ${usual}${except}, less ${outcome.shrinkagePercent}% shrinkage (paid time not available for work). ` +
    'New work arrives at any hour, nights and weekends included. The run starts with no work waiting, so the first days look better than usual.'
}

export function buildResultsView(outcome: RunOutcome): ResultsView {
  if (outcome.status === 'invalid') {
    return {
      kind: 'invalid',
      errors: outcome.errors.map((e) => e.message),
      warnings: outcome.warnings.map((w) => w.message),
    }
  }
  const { summary, labels } = outcome
  const totals: TotalsRow[] = [
    { label: 'Arrived', value: rangeCell(summary.arrived, formatCount) },
    ...Object.entries(summary.exited).map(([id, r]) => ({ label: `Finished: ${label(labels, id)}`, value: rangeCell(r, formatCount) })),
    { label: 'Open at end', value: rangeCell(summary.workInProgressAtEnd, formatCount) },
    { label: 'Time in the shop (mean)', value: rangeCell(summary.meanTimeInNetwork, formatDuration) },
    { label: 'Rework per item', value: rangeCell(summary.meanReworkPerItem, (v) => oneDp.format(v)) },
  ]
  const steps: StepRow[] = Object.entries(summary.steps).map(([id, s]) => ({
    id,
    label: label(labels, id),
    utilisation: rangeCell(s.utilisation, formatPercent),
    meanWait: rangeCell(s.meanWait, formatDuration),
    backlogAtEnd: rangeCell(s.waitingAtEnd, formatCount),
    overload: overloadText(summary, id),
  }))
  return {
    kind: 'done',
    headline: buildHeadline(summary, labels),
    period: `Simulated ${describePeriod(outcome.period.startDate, outcome.period.minutes)}. Repeated ${summary.replications} times to show how much results vary.`,
    assumptions: buildAssumptions(outcome),
    totals,
    steps,
    days: buildDaysView(summary, labels, outcome.period, outcome.workingHours.byStep),
    warnings: outcome.warnings.map((w) => w.message),
    replications: summary.replications,
  }
}
