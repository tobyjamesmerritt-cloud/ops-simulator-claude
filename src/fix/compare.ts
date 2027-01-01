/**
 * Two runs side by side (SIM-146). Both use the same seeds, so repeat 1 is compared with
 * repeat 1, and what is left is the effect of the change and not luck. Pure functions, no React.
 */
import type { PerRun, RunOutcome } from '../run/run-workflow'
import { rangeOf } from '../simulation/des/run-summary'
import { roleName } from '../utils/roles'
import { formatCount, formatDuration, formatMoney, formatPercent, rangeCell, type RangeCell } from '../results/results-view'
import { findProblems } from './problems'

export type Done = Extract<RunOutcome, { status: 'done' }>

export interface CompareRow {
  label: string
  before: RangeCell
  after: RangeCell
  difference: RangeCell
  /**
   * 'unclear' when the repeats do not agree on the direction; 'none' when more is neither good nor bad;
   * 'older' when lead time went up because more, older work got finished at last.
   */
  effect: 'better' | 'worse' | 'unclear' | 'none' | 'older'
}

/** With a plus or minus in front. "0" stays as it is. */
const signed = (format: (v: number) => string) => (v: number): string => {
  const size = format(Math.abs(v))
  return !Number.isFinite(v) || size === format(0) ? size : `${v > 0 ? '+' : '−'}${size}`
}
const points = (v: number): string => `${formatCount(v * 100)} points`

function row(label: string, before: number[], after: number[], format: (v: number) => string, good: 'less' | 'more' | 'neither', gap = format): CompareRow {
  const change = rangeOf(after.map((v, i) => v - before[i]))
  const way = change.p10 > 0 ? 'more' : change.p90 < 0 ? 'less' : null
  const same = gap(Math.abs(change.p50)) === gap(0)
  return {
    label,
    before: rangeCell(rangeOf(before), format),
    after: rangeCell(rangeOf(after), format),
    difference: differenceCell(change, signed(gap)),
    effect: good === 'neither' || change.n === 0 || same ? 'none' : way === null ? 'unclear' : way === good ? 'better' : 'worse',
  }
}

/** With "to" between the ends: a dash next to a minus sign is hard to read. */
function differenceCell(r: ReturnType<typeof rangeOf>, format: (v: number) => string): RangeCell {
  const cell = rangeCell(r, format)
  return cell.spread ? { ...cell, spread: `${format(r.p10)} to ${format(r.p90)}` } : cell
}

const any = (a: PerRun, b: PerRun, of: (p: PerRun) => number[]): boolean => [...of(a), ...of(b)].some((v) => v > 0)

export function compareRows(before: Done, after: Done): CompareRow[] {
  const [a, b] = [before.perRun, after.perRun]
  const name = (id: string): string => {
    const role = after.roles.find((r) => r.id === id)
    return role ? roleName(role) : after.labels[id] || id
  }
  const finished = row('Finished', a.finished, b.finished, formatCount, 'more')
  const leadTime = row('Lead time, finished items', a.leadTime, b.leadTime, formatDuration, 'less')
  // Only finished items have a lead time, so finishing old work makes it look worse.
  if (finished.effect === 'better' && leadTime.effect === 'worse') leadTime.effect = 'older'
  return [
    row('Open at end', a.openAtEnd, b.openAtEnd, formatCount, 'less'),
    finished,
    ...(any(a, b, (p) => p.held) ? [row('Held before full steps at end', a.held, b.held, formatCount, 'less')] : []),
    leadTime,
    ...(any(a, b, (p) => p.cost) ? [row('Cost of work sent outside', a.cost, b.cost, formatMoney, 'less')] : []),
    ...Object.keys(b.busy).filter((id) => id in a.busy).map((id) => row(`Busy: ${name(id)}`, a.busy[id], b.busy[id], formatPercent, 'neither', points)),
  ]
}

const DAYS_PER_WEEK = 7

/** What the change did, in one or two plain sentences. */
export function describeEffect(before: Done, after: Done, fromDay: number): string {
  const [open] = compareRows(before, after)
  const was = before.summary.workInProgressAtEnd.p50
  const now = after.summary.workInProgressAtEnd.p50
  const first = open.effect === 'none' || open.effect === 'unclear'
    ? `The change makes no clear difference to the work still open at the end: ${formatCount(was)} before, ${formatCount(now)} now.`
    : `With the change, ${formatCount(now)} items are open at the end, against ${formatCount(was)} before.`
  const days = after.summary.openByDay
  if (fromDay > 1) {
    // The days before the change fell behind whatever it does, so look at where it is heading.
    const earlier = days[days.length - 1 - DAYS_PER_WEEK]
    if (!earlier || days.length - DAYS_PER_WEEK < fromDay) return `${first} There are too few days after the change to say where it is heading.`
    return `${first} Over the last week, open work went from ${formatCount(earlier.p50)} to ${formatCount(now)}.`
  }
  const problems = findProblems(after)
  return `${first} ${problems.length === 0 ? 'Every step keeps up.' : `It still falls behind: ${problems[0].title}`}`
}
