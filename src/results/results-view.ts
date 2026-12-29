/**
 * Turns a run's outcome into what the results panel shows: a plain-language headline and
 * rows of ranges. Pure functions, no React, so they are tested directly.
 *
 * Every figure is a range over the replications (CLAUDE.md constraint 3): shown as the
 * median with the P10–P90 spread, never a single run.
 */
import type { RunOutcome } from '../run/run-workflow'
import type { Range, NetworkSummary } from '../simulation/des/run-summary'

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
  /** How long an item arriving at the end of the run would wait here. */
  newItemWait: RangeCell
  overload: OverloadCell
}

export interface OverloadCell {
  /** 'yes': in most runs, or the backlog limit was passed. 'sometimes': in a minority of runs. */
  level: 'no' | 'sometimes' | 'yes'
  /** e.g. "Yes: 182 arrive a day, it can do 131". */
  text: string
  /** Which runs, and when the backlog limit was passed; empty when there is nothing to add. */
  detail: string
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
      /** What the run assumed, in plain language, e.g. the shrinkage used. */
      assumptions: string
      totals: TotalsRow[]
      /** What the average times leave out, when a step is overloaded; empty otherwise. */
      caution: string
      steps: StepRow[]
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

/** Small daily counts keep a decimal, so 22.4 against 21.6 does not read as 22 against 22. */
const perDay = (v: number): string => (v < 100 ? oneDp : whole).format(v)

/**
 * A step is overloaded when its backlog passed the limit set on it, or when more work
 * arrived than it could do in at least half of the runs. A smaller share of runs is chance
 * (a busy fortnight, someone away) and is shown as "at times".
 */
export function overloadCell(summary: NetworkSummary, id: string): OverloadCell {
  const o = summary.steps[id].overload
  const n = summary.replications
  const behind = o.runsFallingBehind
  const mostlyBehind = behind > 0 && behind >= n / 2
  // The engine counts days from 0; people count from 1.
  const limit = o.runsOverloaded > 0
    ? `backlog limit passed in ${o.runsOverloaded} of ${n} runs, from day ${formatCount(o.firstDay.p50 + 1)}`
    : ''
  if (mostlyBehind) {
    const canDo = o.canDoPerDay.n ? perDay(o.canDoPerDay.p50) : '0'
    return {
      level: 'yes',
      text: `Yes: ${perDay(o.arrivedPerDay.p50)} arrive a day, it can do ${canDo}`,
      detail: [`falling behind in ${behind} of ${n} runs`, limit].filter(Boolean).join('; '),
    }
  }
  if (limit) return { level: 'yes', text: 'Yes', detail: limit }
  if (behind > 0) return { level: 'sometimes', text: 'At times', detail: `falling behind in ${behind} of ${n} runs` }
  return { level: 'no', text: 'No', detail: '' }
}

export function buildHeadline(summary: NetworkSummary, labels: Record<string, string>): string {
  const arrived = formatCount(summary.arrived.p50)
  const open = formatCount(summary.workInProgressAtEnd.p50)
  // Medians are not additive, so the headline gives no "finished" total; each exit has its own row.
  const base = `About ${arrived} items arrived and ${open} were still open at the end (medians of ${summary.replications} runs).`
  const over = Object.keys(summary.steps).filter((id) => overloadCell(summary, id).level === 'yes')
  if (over.length === 0) return `${base} No step was overloaded.`
  const names = over.map((id) => label(labels, id)).join(', ')
  return `${base} Overloaded: ${names}.`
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
    { label: 'Time in the shop (mean, finished items)', value: rangeCell(summary.meanTimeInNetwork, formatDuration) },
    { label: 'Rework per item', value: rangeCell(summary.meanReworkPerItem, (v) => oneDp.format(v)) },
  ]
  const steps: StepRow[] = Object.entries(summary.steps).map(([id, s]) => ({
    id,
    label: label(labels, id),
    utilisation: rangeCell(s.utilisation, formatPercent),
    meanWait: rangeCell(s.meanWait, formatDuration),
    backlogAtEnd: rangeCell(s.waitingAtEnd, formatCount),
    newItemWait: rangeCell(s.overload.minutesToClear, formatDuration),
    overload: overloadCell(summary, id),
  }))
  return {
    kind: 'done',
    headline: buildHeadline(summary, labels),
    assumptions: `Assumes ${outcome.shrinkagePercent}% shrinkage (paid time not available for work).`,
    totals,
    caution: steps.some((s) => s.overload.level === 'yes')
      ? `The average times count only items that got through, so they look better than they are: about ${formatCount(summary.workInProgressAtEnd.p50)} items had not finished. "New item would wait" shows what someone arriving at the end of the run would face.`
      : '',
    steps,
    warnings: outcome.warnings.map((w) => w.message),
    replications: summary.replications,
  }
}
