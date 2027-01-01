/**
 * Turns a run's outcome into what the results panel shows: a plain-language headline and
 * rows of ranges. Pure functions, no React, so they are tested directly.
 *
 * Every figure is a range over the replications (CLAUDE.md constraint 3): shown as the
 * median with the P10–P90 spread, never a single run.
 */
import { describeShape } from '../utils/arrival-shape'
import type { WorkResult } from '../run/group-results'
import type { RunOutcome } from '../run/run-workflow'
import type { Range, NetworkSummary } from '../simulation/des/run-summary'
import { buildDaysView, type DaysView } from './day-view'
import { describePeriod } from '../utils/run-period'
import type { StepLimit } from '../utils/compile-workflow'
import { partyName } from '../utils/parties'
import { whenFullLabel } from '../utils/new-work-limit'
import { describePeople, describeRoleHours, roleName } from '../utils/roles'
import { hourName } from '../utils/arrival-shape'
import { peopleOnDuty } from '../utils/split'
import { dayName, describeWorkingHours } from '../utils/working-hours'
import { WEEKDAYS } from '../simulation/des/calendar'

const MINUTES_PER_HOUR = 60
const MINUTES_PER_DAY = 1440
const DAYS_PER_WEEK = 7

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
  /** For a step that shares a role: whose time `utilisation` is a part of, and how busy the whole role is. */
  busyOf: string | null
  meanWait: RangeCell
  backlogAtEnd: RangeCell
  /** How long an item arriving at the end of the run would wait here. */
  newItemWait: RangeCell
  overload: OverloadCell
}

/** A role over all its steps (SIM-53). */
export interface RoleRow {
  id: string
  label: string
  /** e.g. "10 people". */
  people: string
  /** Names of the steps it does. */
  steps: string[]
  utilisation: RangeCell
  /** Hours of work that reach it in a day, and hours it has for them. */
  needed: RangeCell
  available: RangeCell
  overload: OverloadCell
}

/** What the split of a role did, hour by hour (SIM-118). */
export interface SplitView {
  id: string
  /** Name of the role. */
  label: string
  /** What the first kind of work is called. */
  name: string
  /** The days that someone is on duty and the run covered. */
  days: { label: string; rows: SplitHour[] }[]
  /** Position in `days` of the one with the most waiting. */
  worst: number
}

/** Averages during one hour of the week. */
export interface SplitHour {
  label: string
  /** People at work or free for this kind of work. */
  people: RangeCell
  /** Items of this kind waiting. */
  waiting: RangeCell
  /** Of those people, the ones with nothing to do. */
  free: RangeCell
}

/** What a step's limit on new work did (SIM-117). */
/** Work a step sent outside after hours or for waiting (SIM-65, SIM-137). */
export interface SentOutRow {
  id: string
  label: string
  /** Where it went. */
  to: string
  /** Null when that reason is not switched on. */
  afterHours: RangeCell | null
  afterWait: RangeCell | null
  /** Of all the work that came to the step, e.g. "12%". */
  share: string
  cost: RangeCell
}

export interface LimitRow {
  id: string
  label: string
  /** e.g. "8 a day (2 each)". */
  limit: string
  /** The choice made for when everyone is full, as named in the inspector. */
  whenFull: string
  offered: RangeCell
  taken: RangeCell
  /** Work over the limit, held or sent outside, depending on the choice. */
  extra: TotalsRow[]
}

/** One line of where the time goes: touch time, or waiting on one party (SIM-57). */
export interface TimeRow {
  id: string
  label: string
  time: RangeCell
  /** Part of all the waiting; null on the lines that are not about one party. */
  share: RangeCell | null
  /** The same time for each work type, in the order of `TimeView.types`. */
  byType: RangeCell[]
  /** What the waiting is made of, longest first. */
  reasons: { label: string; time: RangeCell }[]
}

export interface TimeView {
  /** Names of the work types, when there is more than one. */
  types: string[]
  rows: TimeRow[]
}

/** How much work of a group, or of one work type in it, came in, was created and ended. */
export interface WorkRow {
  id: string
  label: string
  /** A group. Its work types follow it. */
  isGroup: boolean
  arrived: RangeCell
  created: RangeCell
  turnedInto: RangeCell
  finished: RangeCell
  open: RangeCell
  time: RangeCell
  timeFromStart: RangeCell
}

/** A step whose limit on new work holds back more and more of it (SIM-145). */
export interface HoldingWarning {
  stepId: string
  title: string
  /** What happened, in numbers. */
  facts: string
  /** What to change. */
  advice: string
}

export interface OverloadCell {
  /** 'yes': in at least half of the runs. 'sometimes': in fewer. */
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
  | {
      kind: 'invalid'
      errors: string[]
      /** For each error, the step the app can connect to a vendor to put it right; null for the rest. */
      fixes: (string | null)[]
      warnings: string[]
    }
  | {
      kind: 'done'
      headline: string
      /** The days the run covered and how often it was repeated. */
      period: string
      /** What the run assumed, in plain language, e.g. the shrinkage used. */
      assumptions: string
      totals: TotalsRow[]
      /** What the average times leave out, when a step is overloaded; empty otherwise. */
      caution: string
      /** Steps whose limit makes the map fall behind, worst first. */
      holding: HoldingWarning[]
      steps: StepRow[]
      /** One row for each role that does steps. */
      roles: RoleRow[]
      /** One for each role whose people are split between two kinds of work. */
      splits: SplitView[]
      /** One row for each group of work types and each type in it. Empty with one group only. */
      work: WorkRow[]
      /** Where the time of finished items goes. Null when none finished. */
      time: TimeView | null
      /** One row for each step with a limit on new work. */
      limits: LimitRow[]
      sentOut: SentOutRow[]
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

/** Whole dollars, e.g. "$15,750". */
export function formatMoney(v: number): string {
  return Number.isFinite(v) ? `$${whole.format(v)}` : '–'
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
 * A step is overloaded when, in at least half of the runs, more work arrived than it could
 * do or its backlog passed the limit set on it. A smaller share of runs is chance (a busy
 * fortnight, someone away) and is shown as "at times".
 */
export function overloadCell(summary: NetworkSummary, id: string): OverloadCell {
  const o = summary.steps[id].overload
  const n = summary.replications
  const behind = o.runsFallingBehind
  const detail = [
    behind > 0 ? `falling behind in ${behind} of ${n} runs` : '',
    // The engine counts days from 0; people count from 1.
    o.runsOverloaded > 0 ? `backlog limit passed in ${o.runsOverloaded} of ${n} runs, from day ${formatCount(o.firstDay.p50 + 1)}` : '',
  ].filter(Boolean).join('; ')
  if (!detail) return { level: 'no', text: 'No', detail }
  if (behind >= n / 2) {
    const canDo = o.canDoPerDay.n ? o.canDoPerDay.p50 : 0
    // Near the break-even point the two medians can come out equal or the other way round.
    const text = o.arrivedPerDay.p50 > canDo && perDay(o.arrivedPerDay.p50) !== perDay(canDo)
      ? `Yes: ${perDay(o.arrivedPerDay.p50)} arrive a day, it can do ${perDay(canDo)}`
      : 'Yes: about as much arrives as it can do'
    return { level: 'yes', text, detail }
  }
  return o.runsOverloaded >= n / 2 ? { level: 'yes', text: 'Yes: its backlog passed the limit', detail } : { level: 'sometimes', text: 'At times', detail }
}

type Done = Extract<RunOutcome, { status: 'done' }>

const hours = (minutes: number): string => (Number.isFinite(minutes) ? `${perDay(minutes / MINUTES_PER_HOUR)} h` : '–')

/** The steps of each role, by role id. */
function stepsByRole(outcome: Done): Record<string, string[]> {
  return Object.fromEntries(outcome.roles.map((r) => [r.id, Object.keys(outcome.roleOfStep).filter((id) => outcome.roleOfStep[id] === r.id)]))
}

/** A role is short of time when, in at least half of the runs, more work reached it than it had hours for. */
export function roleRows(outcome: Done): RoleRow[] {
  const { summary, labels } = outcome
  const steps = stepsByRole(outcome)
  return outcome.roles.map((r): RoleRow => {
    const team = summary.teams![r.id]
    const { runsFallingBehind: behind, neededPerDay, workablePerDay } = team.overload
    const detail = behind > 0 ? `in ${behind} of ${summary.replications} runs` : ''
    const level = behind === 0 ? 'no' : behind >= summary.replications / 2 ? 'yes' : 'sometimes'
    // With a split, one side can be short while the role as a whole has time left.
    const short = (team.overload.sides ?? []).flatMap((s, i) => (s.runsFallingBehind >= summary.replications / 2
      ? [`${i === 0 ? r.split!.name : r.split!.restName} ${s.neededPerDay.n > 0 && hours(s.neededPerDay.p50) !== hours(s.workablePerDay.p50) ? `needs ${hours(s.neededPerDay.p50)} a day, has ${hours(s.workablePerDay.p50)}` : 'needs about all the time it has'}`] : []))
    const gap = neededPerDay.p50 > workablePerDay.p50 && hours(neededPerDay.p50) !== hours(workablePerDay.p50)
    return {
      id: r.id,
      label: roleName(r),
      people: describePeople(r),
      steps: steps[r.id].map((id) => label(labels, id)),
      utilisation: rangeCell(team.utilisation, formatPercent),
      needed: rangeCell(neededPerDay, hours),
      available: rangeCell(workablePerDay, hours),
      overload: {
        level,
        text: level === 'no' ? 'No' : level === 'sometimes' ? 'At times'
          : short.length > 0 ? `Yes: ${short.join('; ')}`
          : gap ? `Yes: needs ${hours(neededPerDay.p50)} a day, has ${hours(workablePerDay.p50)}` : 'Yes: needs about all the time it has',
        detail,
      },
    }
  })
}

/** What happened to the first kind of work during each hour that someone of the role is on duty. */
export function splitViews(outcome: Done): SplitView[] {
  return outcome.roles.flatMap((r): SplitView[] => {
    const slots = outcome.summary.teamSplits?.[r.id]?.chosen
    if (!slots || !r.split) return []
    const number = (v: number): string => oneDp.format(v)
    const days = peopleOnDuty(r).flatMap((hoursOfDay, d) => {
      const at = hoursOfDay.flatMap((n, h) => (n > 0 && slots.people[d * 24 + h].n > 0 ? [h] : []))
      if (at.length === 0) return []
      const cell = (of: Range[], h: number): RangeCell => rangeCell(of[d * 24 + h], number)
      return [{
        label: dayName(WEEKDAYS[d]),
        waiting: at.reduce((n, h) => n + slots.waiting[d * 24 + h].mean, 0) / at.length,
        rows: at.map((h) => ({ label: hourName(h), people: cell(slots.people, h), waiting: cell(slots.waiting, h), free: cell(slots.idle, h) })),
      }]
    })
    if (days.length === 0) return []
    const worst = days.reduce((best, day, i) => (day.waiting > days[best].waiting ? i : best), 0)
    return [{ id: r.id, label: roleName(r), name: r.split.name, days: days.map(({ label: day, rows }) => ({ label: day, rows })), worst }]
  })
}

/** The role that a step shares with other steps. Undefined when the step has its people to itself. */
function sharedRole(roles: RoleRow[], roleId: string | undefined): RoleRow | undefined {
  const role = roles.find((r) => r.id === roleId)
  return role && role.steps.length > 1 ? role : undefined
}

/**
 * For a step that shares its people, what it could do alone says little. The row of the role has
 * the numbers. A step that only passed its backlog limit keeps that reason: its role may have time left.
 */
function stepOverload(summary: NetworkSummary, id: string, role: RoleRow | undefined, limit: StepLimit | undefined): OverloadCell {
  const cell = overloadCell(summary, id)
  // Work held before the step never reaches it, so the step alone looks fine.
  if (cell.level !== 'yes' && isHoldingBack(summary, id, limit)) return { ...cell, level: 'yes', text: 'Yes: its limit on new work is too low for what arrives' }
  if (!role || summary.steps[id].overload.runsFallingBehind < summary.replications / 2) return cell
  return { ...cell, text: `Yes: not enough time left in ${role.label}` }
}

/** The runs in which nobody worked have no wait to give; say so rather than drop them. */
function newItemWaitCell(r: Range, replications: number): RangeCell {
  const cell = rangeCell(r, formatDuration)
  const missing = replications - r.n
  if (missing === 0) return cell
  return { ...cell, spread: [cell.spread, `nobody working in ${missing} of ${replications} runs`].filter(Boolean).join('; ') }
}

/** One plain sentence for each step whose limit was passed in a typical run. */
function limitSentences(summary: NetworkSummary, labels: Record<string, string>, limits: Record<string, StepLimit>): string[] {
  return Object.entries(limits).flatMap(([id, limit]) => {
    const s = summary.steps[id]
    const name = label(labels, id)
    const some = (r: Range): boolean => Math.round(r.p50) > 0
    if (limit.whenFull === 'shareOut') return some(s.overLimit) ? [`${name} took ${formatCount(s.overLimit.p50)} over its limit.`] : []
    if (limit.whenFull === 'hold') return some(s.heldAtEnd) ? [`${formatCount(s.heldAtEnd.p50)} were still held because ${name} was full.`] : []
    return some(s.diverted) ? [`${name} sent ${formatCount(s.diverted.p50)} outside, at a cost of ${formatMoney(s.divertedCost.p50)}.`] : []
  })
}

function limitRow(summary: NetworkSummary, labels: Record<string, string>, id: string, limit: StepLimit): LimitRow {
  const s = summary.steps[id]
  const count = (text: string, r: Range): TotalsRow => ({ label: text, value: rangeCell(r, formatCount) })
  const extra: TotalsRow[] =
    limit.whenFull === 'shareOut' ? [count('Over the limit', s.overLimit)]
    : limit.whenFull === 'sendOutside' ? [count('Sent outside', s.diverted), { label: 'Cost', value: rangeCell(s.divertedCost, formatMoney) }]
    : [
        count('Held at some point', s.held),
        { label: 'Mean time held', value: rangeCell(s.meanHeldTime, formatDuration) },
        ...Object.entries(s.heldFrom ?? {}).map(([from, r]) => count(`Held at end, at ${label(labels, from)}`, r)),
      ]
  return {
    id,
    label: label(labels, id),
    limit: `${formatCount(limit.count)} a ${limit.per} (${+limit.perPerson.toFixed(2)} each)`,
    whenFull: whenFullLabel(limit.whenFull),
    offered: rangeCell(s.newOffered, formatCount),
    taken: rangeCell(s.newTaken, formatCount),
    extra,
  }
}

/**
 * A limit makes the map fall behind when the work held before the step is more than it lets in
 * next, and has grown since the same weekday a week earlier. Work held overnight, or a pile
 * that is going down, is the limit doing its job.
 */
export function isHoldingBack(summary: NetworkSummary, id: string, limit: StepLimit | undefined): boolean {
  const byDay = summary.steps[id].heldByDay
  if (limit?.whenFull !== 'hold' || !byDay) return false
  const last = byDay.length - 1
  const weekEarlier = last >= DAYS_PER_WEEK ? byDay[last - DAYS_PER_WEEK].p50 : 0
  return byDay[last].p50 > limit.count && byDay[last].p50 > weekEarlier
}

function holdingWarnings(outcome: Done): HoldingWarning[] {
  const { summary, labels, limits } = outcome
  return Object.entries(limits)
    .filter(([id, limit]) => isHoldingBack(summary, id, limit))
    .sort(([a], [b]) => summary.steps[b].heldAtEnd.p50 - summary.steps[a].heldAtEnd.p50)
    .map(([id, limit]) => {
      const s = summary.steps[id]
      const name = label(labels, id)
      const role = outcome.roles.find((r) => r.id === outcome.roleOfStep[id])
      const busy = (role ? summary.teams![role.id] : s).utilisation.p50
      // How many times as much new work came as the limit let in.
      const times = s.newOffered.p50 / s.newTaken.p50
      const who = role ? roleName(role) : `The people on ${name}`
      const are = role ? 'is' : 'are'
      // The work at this step alone. Steps after it need time for the extra items too, so "may".
      const fits = busy + s.utilisation.p50 * (times - 1) <= 1
      return {
        stepId: id,
        title: `${name} is full, and work is piling up in front of it.`,
        facts: `Its limit is ${formatCount(limit.count)} new items a ${limit.per} (${+limit.perPerson.toFixed(2)} for each person). ` +
          `It let in ${formatCount(s.newTaken.p50)} of ${formatCount(s.newOffered.p50)}, and ${formatCount(s.heldAtEnd.p50)} were still held at the end.`,
        advice: Number.isFinite(times)
          ? `To let everything in, the limit would have to be about ${formatCount(Math.ceil(limit.perPerson * times))} a ${limit.per} for each person. ` +
            (fits
              ? `${who} ${are} ${formatPercent(busy)} busy, so there may be time for that. Raise the limit, or send the extra work outside.`
              : `${who} ${are} ${formatPercent(busy)} busy and would not have time for that, so raising the limit is not enough. Add people, or send the extra work outside.`)
          : 'Raise the limit, or send the extra work outside.',
      }
    })
}

type SendOuts = Done['sendOut']

/** Whether any type can leave for waiting too long. */
const leavesForWaiting = (s: SendOuts[string]): boolean => s.longestWait !== undefined || Object.values(s.byType ?? {}).some((x) => x !== 'never')

function sentOutRow(summary: NetworkSummary, labels: Record<string, string>, id: string, sendOut: SendOuts[string]): SentOutRow {
  const s = summary.steps[id]
  const [closed, waited] = [s.sentWhenClosed ?? NOTHING, s.leftAfterWait ?? NOTHING]
  const came = s.arrived.mean + closed.mean
  return {
    id,
    label: label(labels, id),
    to: label(labels, sendOut.to),
    afterHours: sendOut.afterHours ? rangeCell(closed, formatCount) : null,
    afterWait: leavesForWaiting(sendOut) ? rangeCell(waited, formatCount) : null,
    share: came > 0 ? formatPercent((closed.mean + waited.mean) / came) : '–',
    cost: rangeCell(s.sentAwayCost ?? NOTHING, formatMoney),
  }
}

/** One plain sentence for each step that sent work outside in a typical run. */
function sentOutSentences(summary: NetworkSummary, labels: Record<string, string>, sendOuts: SendOuts): string[] {
  return Object.entries(sendOuts).flatMap(([id, sendOut]) => {
    const s = summary.steps[id]
    const parts = [
      [s.sentWhenClosed?.p50 ?? 0, 'after hours'] as const,
      [s.leftAfterWait?.p50 ?? 0, 'after waiting too long'] as const,
    ].filter(([n]) => Math.round(n) > 0).map(([n, why]) => `${formatCount(n)} ${why}`)
    return parts.length > 0 ? [`${label(labels, id)} sent work to ${label(labels, sendOut.to)}: ${parts.join(' and ')}, at a cost of ${formatMoney(s.sentAwayCost?.p50 ?? 0)}.`] : []
  })
}

const NOTHING: Range = { p10: 0, p50: 0, p90: 0, mean: 0, sd: 0, ci95: 0, n: 0 }

/** Touch time, then waiting by party, then all the waiting, for an average finished item. */
export function timeView(outcome: Extract<RunOutcome, { status: 'done' }>): TimeView | null {
  const { summary, parties, workTypeNames } = outcome
  const all = summary.timeSplit
  if (all.touch.n === 0) return null
  const named = Object.entries(workTypeNames)
  const types = named.length > 1 ? named : []
  const time = (r: Range): RangeCell => rangeCell(r, formatDuration)
  const split = (id: string) => summary.timeSplitByType?.[id]
  const row = (id: string, name: string, r: Range, ofType: (typeId: string) => Range | undefined): TimeRow =>
    ({ id, label: name, time: time(r), share: null, byType: types.map(([typeId]) => time(ofType(typeId) ?? NOTHING)), reasons: [] })
  return {
    types: types.map(([, name]) => name),
    rows: [
      row('touch', 'Touch time', all.touch, (t) => split(t)?.touch),
      ...all.parties.map((p): TimeRow => ({
        ...row(`party ${p.party}`, `Waiting on: ${partyName(parties, p.party ?? '') ?? 'nobody named'}`, p.minutes, (t) => {
          const theirs = split(t)
          if (!theirs || theirs.touch.n === 0) return undefined
          // This type never waited on them, which is no time rather than no answer.
          return theirs.parties.find((x) => x.party === p.party)?.minutes ?? { ...NOTHING, n: theirs.touch.n }
        }),
        share: rangeCell(p.share, formatPercent),
        reasons: [...p.waits].sort((a, b) => b.minutes.p50 - a.minutes.p50)
          .map((w) => ({ label: w.kind === 'queue' ? 'in our queues' : w.reason ?? 'no reason given', time: time(w.minutes) })),
      })),
      row('total', 'All waiting', all.waiting, (t) => split(t)?.waiting),
    ],
  }
}

const workRow = (w: WorkResult, isGroup: boolean): WorkRow => ({
  id: `${isGroup ? 'group' : 'type'} ${w.id}`,
  label: w.name,
  isGroup,
  arrived: rangeCell(w.arrived, formatCount),
  created: rangeCell(w.created, formatCount),
  turnedInto: rangeCell(w.turnedInto, formatCount),
  finished: rangeCell(w.finished, formatCount),
  open: rangeCell(w.open, formatCount),
  time: rangeCell(w.time, formatDuration),
  // Work that nothing created started when it arrived.
  timeFromStart: w.created.mean > 0 ? rangeCell(w.timeFromStart, formatDuration) : { mid: '–', spread: '' },
})

export function buildHeadline(summary: NetworkSummary, labels: Record<string, string>, limits: Record<string, StepLimit> = {}, roles: readonly RoleRow[] = [], sendOuts: SendOuts = {}): string {
  const arrived = formatCount(summary.arrived.p50)
  const open = formatCount(summary.workInProgressAtEnd.p50)
  // Medians are not additive, so the headline gives no "finished" total; each exit has its own row.
  const base = `About ${arrived} items arrived and ${open} were still open at the end (medians of ${summary.replications} runs).`
  const named = (level: OverloadCell['level']): string =>
    Object.keys(summary.steps).filter((id) => overloadCell(summary, id).level === level).map((id) => label(labels, id)).join(', ')
  const short = roles.filter((r) => r.overload.level === 'yes').map((r) => `${r.label} ${r.overload.text.replace(/^Yes: /, '')}.`)
  const over = named('yes')
  const sometimes = named('sometimes')
  const limited = [...limitSentences(summary, labels, limits), ...sentOutSentences(summary, labels, sendOuts)]
  if (!over && !sometimes) {
    // Work held before a step does not overload it, so "none" would hide a real pile of work.
    const holding = Object.keys(limits).some((id) => (summary.steps[id]?.heldAtEnd.p50 ?? 0) > 0)
    return [base, ...limited, ...(holding ? [] : ['No step was overloaded.'])].join(' ')
  }
  return [base, ...limited, ...short, over && `Overloaded: ${over}.`, sometimes && `Overloaded in some runs: ${sometimes}.`].filter(Boolean).join(' ')
}

/** Who works when, less shrinkage, and how the run starts. Steps with other hours are named. */
function buildAssumptions(outcome: Extract<RunOutcome, { status: 'done' }>): string {
  const { shared, byStep } = outcome.workingHours
  const usual = describeWorkingHours(shared)
  const ownPeople = Object.entries(byStep).filter(([id]) => outcome.roleOfStep[id] === undefined)
  const own = ownPeople
    .map(([id, [w]]) => ({ id, hours: describeWorkingHours(w) }))
    .filter((s) => s.hours !== usual)
    .map((s) => `${label(outcome.labels, s.id)} (${s.hours})`)
  const except = own.length ? `, except ${own.join('; ')}` : ''
  const shaped = Object.entries(outcome.arrivalShapes)
    .map(([id, shape]) => `New work at “${label(outcome.labels, id)}” ${describeShape(shape, outcome.arrivalVolumes[id])} `)
  const even = !outcome.hasEvenArrivals ? '' : `${shaped.length ? 'Other new' : 'New'} work arrives at any hour, nights and weekends included. `
  const people = [
    ...(ownPeople.length > 0 ? [`people work ${usual}${except}, less ${outcome.shrinkagePercent}% shrinkage`] : []),
    ...outcome.roles.map((r) => `${roleName(r)}: ${describeRoleHours(r)}, less ${r.shrinkagePercent}% shrinkage${r.split ? `, split between ${r.split.name} and ${r.split.restName}` : ''}`),
  ]
  // A map with outside steps only has nobody of our own at work.
  return (people.length === 0 ? '' : `Assumes ${people.join('. ')} (paid time not available for work). `) +
    `${shaped.join('')}${even}The run starts with no work waiting, so the first days look better than usual.`
}

export function buildResultsView(outcome: RunOutcome): ResultsView {
  if (outcome.status === 'invalid') {
    return {
      kind: 'invalid',
      errors: outcome.errors.map((e) => e.message),
      fixes: outcome.errors.map((e) => (e.fixOverflow ? e.id : null)),
      warnings: outcome.warnings.map((w) => w.message),
    }
  }
  const { summary, labels } = outcome
  const totals: TotalsRow[] = [
    { label: 'Arrived', value: rangeCell(summary.arrived, formatCount) },
    ...Object.entries(summary.exited).map(([id, r]) => ({ label: `Finished: ${label(labels, id)}`, value: rangeCell(r, formatCount) })),
    { label: 'Open at end', value: rangeCell(summary.workInProgressAtEnd, formatCount) },
    // One average over calls and claims together says nothing about either. Each group has its own.
    ...(outcome.groups.length > 0 ? [] : [{ label: 'Time in the shop (mean, finished items)', value: rangeCell(summary.meanTimeInNetwork, formatDuration) }]),
    { label: 'Rework per item', value: rangeCell(summary.meanReworkPerItem, (v) => oneDp.format(v)) },
  ]
  const roles = roleRows(outcome)
  const steps: StepRow[] = Object.entries(summary.steps).filter(([id]) => !outcome.outside.includes(id)).map(([id, s]) => {
    const role = sharedRole(roles, outcome.roleOfStep[id])
    return {
      id,
      label: label(labels, id),
      utilisation: rangeCell(s.utilisation, formatPercent),
      busyOf: role ? `of ${role.label}'s time (role is ${role.utilisation.mid} busy)` : null,
      meanWait: rangeCell(s.meanWait, formatDuration),
      backlogAtEnd: rangeCell(s.waitingAtEnd, formatCount),
      newItemWait: newItemWaitCell(s.overload.minutesToClear, summary.replications),
      overload: stepOverload(summary, id, role, outcome.limits[id]),
    }
  })
  const held = Object.keys(outcome.limits).some((id) => Math.round(summary.steps[id].heldAtEnd.p50) > 0)
  const overloaded = steps.some((s) => s.overload.level === 'yes')
  const caution = overloaded || held
    ? [
        `The average times count only items that got through, so they look better than they are: about ${formatCount(summary.workInProgressAtEnd.p50)} items had not finished.`,
        overloaded && '"New item would wait" shows the least that an item arriving at the end of the run would face.',
        held && 'Waits at a step do not include time held before it.',
      ].filter(Boolean).join(' ')
    : ''
  return {
    kind: 'done',
    headline: buildHeadline(summary, labels, outcome.limits, roles, outcome.sendOut),
    period: `Simulated ${describePeriod(outcome.period.startDate, outcome.period.minutes)}. Repeated ${summary.replications} times to show how much results vary.`,
    assumptions: buildAssumptions(outcome),
    totals,
    caution,
    holding: holdingWarnings(outcome),
    steps,
    roles,
    splits: splitViews(outcome),
    time: timeView(outcome),
    work: outcome.groups.flatMap((g) => [workRow(g, true), ...(g.types.length > 1 ? g.types.map((t) => workRow(t, false)) : [])]),
    sentOut: Object.entries(outcome.sendOut).map(([id, sendOut]) => sentOutRow(summary, labels, id, sendOut)),
    limits: Object.entries(outcome.limits).map(([id, limit]) => limitRow(summary, labels, id, limit)),
    days: buildDaysView(summary, labels, outcome.period, outcome.workingHours.byStep, outcome.outside),
    warnings: outcome.warnings.map((w) => w.message),
    replications: summary.replications,
  }
}
