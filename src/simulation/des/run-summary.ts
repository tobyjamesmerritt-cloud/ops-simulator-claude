/**
 * Run a network model many times and report results as ranges, plus the overload rule.
 *
 * PRD §3: "Replications: default 30; results are reported as ranges (P10 / P50 / P90)"
 * and "a step is flagged overloaded when its backlog reaches N × its daily intake
 * (default N = 10, configurable)".
 *
 * Definitions used here (reversible defaults, see the SIM-16 PR for open questions):
 * - Backlog: items waiting in the step's queue at the end of a day (not those in service,
 *   not those in an external wait).
 * - Daily intake: the step's average arrivals per day from the start of the run up to and
 *   including that day (first pass and rework), so one quiet or busy day does not flip it.
 * - Falling behind: since work first reached the step, more work arrived at the step than its people could
 *   do. The backlog rule is late to notice this (a step 40% short takes weeks to pile up
 *   10 days of work), so it is reported as well. Starting inventory is not counted as
 *   arriving, so a step that is working off an old backlog is not falling behind.
 *
 * Pure TypeScript; no UI or browser imports. Generic: no industry-specific logic.
 */
import { runNetwork, type FailureDemandSummary, type NetworkModel, type NetworkResult, type NetworkRunConfig, type NetworkTimeline, type SplitSideResult, type StepResult, type StepTimeline, type TeamConfig, type TeamResult, type TeamSplitResult, type TimeSplit, type WaitTime } from './network'
import { type Summary } from './replications'

const DAY = 1440

export const DEFAULT_REPLICATIONS = 30
export const DEFAULT_OVERLOAD_MULTIPLE = 10

// ---------------------------------------------------------------------------
// Overload rule (one run)
// ---------------------------------------------------------------------------

export interface StepOverload {
  overloaded: boolean
  /** First day (0 = first day of the run) the backlog reached the limit; null if never. */
  firstDay: number | null
  /** Highest backlog / daily intake seen on any day (0 if the step never had work). */
  peakRatio: number
  /** More work arrived, since work first reached the step, than the step could do, so work was left waiting. */
  fallingBehind: boolean
  /** Average arrivals per day since work first reached the step (first pass and rework), without those that left after waiting too long. */
  arrivedPerDay: number
  /** Items the step could do per day, at its average handle time; NaN if it started none. */
  canDoPerDay: number
  /**
   * Minutes to work through the backlog left at the end of the run at the pace of the run:
   * about the least an item arriving then would wait. Rework that comes back to the step
   * and is served first adds to it. NaN if the pace is unknown.
   */
  minutesToClear: number
  /** Backlog at the end of each day. */
  backlogByDay: number[]
  /** Daily intake (running average) at the end of each day. */
  intakeByDay: number[]
}

/** Index of the last period of each day (the final day may be a part day). */
export function dayEndPeriods(periodEnd: number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < periodEnd.length; i++) {
    if (i === periodEnd.length - 1 || Math.ceil(periodEnd[i + 1] / DAY) > Math.ceil(periodEnd[i] / DAY)) out.push(i)
  }
  return out
}

function assertMultiple(multiple: number): void {
  if (!(Number.isFinite(multiple) && multiple > 0)) throw new Error(`overload multiple must be > 0 (got ${multiple})`)
}

const total = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

/** What a step was left to do: work that gave up waiting took none of its people's time. */
const keptWork = (st: StepTimeline): number => total(st.arrived) - total(st.leftAfterWait ?? []) + total(st.leftFromStart ?? [])

/**
 * Where work gives up waiting, the queue stops growing by itself, and what is kept is what could be
 * done plus the few still in the queue. Those few alone don't mean that the step is behind.
 */
const LEAVING_MARGIN = 0.05
const marginOf = (steps: StepTimeline[]): number => (steps.some((st) => total(st.leftAfterWait ?? []) > 0) ? 1 + LEAVING_MARGIN : 1)

/**
 * Work arriving at a step against the work it could do, from the first period in which
 * work reached it (a step fed by a slow one may get nothing for days) to the end.
 */
function workBalance(st: StepTimeline, periodEnd: number[]): Pick<StepOverload, 'fallingBehind' | 'arrivedPerDay' | 'canDoPerDay' | 'minutesToClear'> {
  const first = Math.max(0, st.arrived.findIndex((n) => n > 0))
  const days = ((periodEnd[periodEnd.length - 1] ?? 0) - (first > 0 ? periodEnd[first - 1] : 0)) / DAY
  const arrived = keptWork(st)
  const started = total(st.started)
  const waiting = st.waitingAtEnd[st.waitingAtEnd.length - 1] ?? 0
  const handle = total(st.handleMinutes)
  const workable = total(st.workableMinutes.slice(first))
  const canDo = handle > 0 ? (workable * started) / handle : NaN
  return {
    // With nobody there at all, there is no pace; work left waiting is behind.
    fallingBehind: waiting > 0 && arrived > 0 && (workable === 0 || arrived > canDo * marginOf([st])),
    arrivedPerDay: arrived / days,
    canDoPerDay: canDo / days,
    minutesToClear: waiting === 0 ? 0 : canDo > 0 ? (waiting / canDo) * days * DAY : NaN,
  }
}

/** Whether a team that does several steps kept up, over all of them, in one run. */
export interface TeamOverload {
  /** The team got more work than it had time for, so work was left waiting. */
  fallingBehind: boolean
  /** Minutes of work that reached its steps per day, at each step's average handle time. NaN if it started nothing. */
  neededPerDay: number
  /** Minutes per day that its workers had for work. */
  workablePerDay: number
  /** Minutes to work through everything waiting at its steps, at the pace of the run. NaN if it started nothing. */
  minutesToClear: number
  /** For a team with a split: the side of the chosen steps, then the rest. */
  sides?: TeamOverload[]
}

/**
 * The work of some of a team's steps against the time of the whole team. A step can't be
 * judged alone: time that the team has left could go to any step, so several steps would each
 * count all of it. `steps` are the ones judged, and `all` is every step the same people do.
 * `whole` gives an average handle time when none of the judged steps started anything.
 */
function teamBalance(steps: StepTimeline[], all: StepTimeline[], periodEnd: number[], whole = steps): TeamOverload {
  const firsts = steps.map((st) => st.arrived.findIndex((n) => n > 0)).filter((i) => i >= 0)
  const first = firsts.length > 0 ? Math.min(...firsts) : 0
  const days = ((periodEnd[periodEnd.length - 1] ?? 0) - (first > 0 ? periodEnd[first - 1] : 0)) / DAY
  const startedHere = steps.some((st) => total(st.started) > 0)
  const known = startedHere ? steps : whole
  const handleAll = known.reduce((n, st) => n + total(st.handleMinutes), 0)
  const startedAll = known.reduce((n, st) => n + total(st.started), 0)
  let arrived = 0
  let needed = 0
  let waiting = 0
  let waitingMinutes = 0
  for (const st of steps) {
    const started = total(st.started)
    // Nobody got to this step: the team's average is the best there is.
    const each = started > 0 ? total(st.handleMinutes) / started : handleAll / startedAll
    const left = st.waitingAtEnd[st.waitingAtEnd.length - 1] ?? 0
    const kept = keptWork(st)
    arrived += kept
    if (kept > 0) needed += kept * each
    if (left > 0) waitingMinutes += left * each
    waiting += left
  }
  // A step's workable time leaves out what the team spent on the others, so add that back.
  const workable = total(all[0].workableMinutes.slice(first)) +
    all.slice(1).reduce((n, st) => n + total(st.busyMinutes.slice(first)), 0)
  return {
    fallingBehind: waiting > 0 && arrived > 0 && (workable === 0 || needed > workable * marginOf(steps)),
    neededPerDay: needed / days,
    workablePerDay: workable / days,
    minutesToClear: waiting === 0 ? 0 : workable > 0 ? (waitingMinutes / workable) * days * DAY : NaN,
  }
}

type Staffed = Pick<NetworkModel, 'steps' | 'teams'>

/** The steps of a team that the same people do: all of them, or each side of its split. */
function sidesOf(model: Staffed, team: TeamConfig): string[][] {
  const ids = model.steps.filter((s) => s.team === team.id).map((s) => s.id)
  const chosen = team.split?.steps
  return chosen ? [ids.filter((id) => chosen.includes(id)), ids.filter((id) => !chosen.includes(id))] : [ids]
}

/**
 * Each team in one run, over all its steps. A team with a split is behind when either side is,
 * because one side can't help the other. Its time to clear is that of the slower side, and does
 * not exist (NaN) when a side has work waiting and nobody to do it. `sides` has the chosen steps first, then the rest.
 */
export function detectTeamOverload(timeline: NetworkTimeline, model: Staffed): Record<string, TeamOverload> {
  return Object.fromEntries((model.teams ?? []).map((t) => {
    const sides = sidesOf(model, t).map((ids) => {
      const all = ids.map((id) => timeline.steps[id])
      return teamBalance(all, all, timeline.periodEnd, model.steps.filter((s) => s.team === t.id).map((s) => timeline.steps[s.id]))
    })
    if (sides.length === 1) return [t.id, sides[0]]
    return [t.id, {
      fallingBehind: sides.some((s) => s.fallingBehind),
      neededPerDay: sides.reduce((n, s) => n + s.neededPerDay, 0),
      workablePerDay: sides.reduce((n, s) => n + s.workablePerDay, 0),
      minutesToClear: Math.max(...sides.map((s) => s.minutesToClear)),
      sides,
    }]
  }))
}

/**
 * How a step that shares its team stands: the work that goes before it or level with it,
 * against the team's time. Undefined for a step that has its workers to itself.
 */
function sharedStepBalance(timeline: NetworkTimeline, model: Staffed, id: string): TeamOverload | undefined {
  const team = model.teams?.find((t) => t.id === model.steps.find((s) => s.id === id)?.team)
  // Only the steps that the same people do compete for their time.
  const ids = team === undefined ? [] : sidesOf(model, team).find((side) => side.includes(id))!
  if (ids.length < 2) return undefined
  const priority = (team!.priority ?? []).filter((x) => ids.includes(x))
  const place = priority.indexOf(id)
  const judged = place < 0 ? ids : priority.slice(0, place + 1)
  const of = (list: string[]): StepTimeline[] => list.map((x) => timeline.steps[x])
  return teamBalance(of(judged), of(ids), timeline.periodEnd)
}

/**
 * Applies the overload rule to one run's timeline. Give the model when it has teams: a step
 * that shares a team is behind when the team is short of time for it and what goes before it. The timeline's periods must fit
 * whole into a day (bucketMinutes divides 1440: e.g. 60, 360, 1440).
 */
export function detectOverload(
  timeline: NetworkTimeline,
  multiple = DEFAULT_OVERLOAD_MULTIPLE,
  model?: Staffed,
): Record<string, StepOverload> {
  assertMultiple(multiple)
  const b = timeline.bucketMinutes
  const perDay = DAY / b
  if (!(Number.isInteger(perDay) && perDay >= 1)) {
    throw new Error(`overload rule needs periods that fit whole into a day (got bucketMinutes ${b})`)
  }
  const dayEnds = dayEndPeriods(timeline.periodEnd)

  const out: Record<string, StepOverload> = {}
  for (const [id, st] of Object.entries(timeline.steps)) {
    const res: StepOverload = { overloaded: false, firstDay: null, peakRatio: 0, ...workBalance(st, timeline.periodEnd), backlogByDay: [], intakeByDay: [] }
    let cumArrived = 0
    let p = 0
    dayEnds.forEach((end, day) => {
      for (; p <= end; p++) cumArrived += st.arrived[p]
      const daysElapsed = timeline.periodEnd[end] / DAY
      const intake = daysElapsed > 0 ? cumArrived / daysElapsed : 0
      const backlog = st.waitingAtEnd[end]
      res.backlogByDay.push(backlog)
      res.intakeByDay.push(intake)
      if (intake > 0) {
        const ratio = backlog / intake
        if (ratio > res.peakRatio) res.peakRatio = ratio
        if (ratio >= multiple && res.firstDay === null) {
          res.overloaded = true
          res.firstDay = day
        }
      }
    })
    const shared = model && sharedStepBalance(timeline, model, id)
    if (shared) {
      res.fallingBehind = shared.fallingBehind && st.waitingAtEnd[st.waitingAtEnd.length - 1] > 0
      // A new item waits for all that goes before it, at any of the team's steps.
      res.minutesToClear = shared.minutesToClear
    }
    out[id] = res
  }
  return out
}

// ---------------------------------------------------------------------------
// Replications
// ---------------------------------------------------------------------------

export interface ReplicationConfig extends Omit<NetworkRunConfig, 'seed' | 'bucketMinutes'> {
  /** Number of runs. Default 30. */
  replications?: number
  /** Run i uses seed baseSeed + i. Default 1. */
  baseSeed?: number
  /** Overload rule: backlog >= multiple × daily intake. Default 10. */
  overloadMultiple?: number
  /** Per-step overload multiple; overrides `overloadMultiple` for the steps listed. */
  overloadMultipleByStep?: Record<string, number>
}

/**
 * One replication: the run's result plus the overload rule applied to it. Plain data
 * (structured-cloneable), so runs made elsewhere (e.g. in a Web Worker) can be summarised.
 */
export interface ReplicationRun {
  /** Replication number i; the run used seed baseSeed + i. */
  index: number
  result: NetworkResult
  overload: Record<string, StepOverload>
  /** By team id. Present only when the model has teams. */
  teamOverload?: Record<string, TeamOverload>
}

/** A Summary over the runs where the value exists; n = 0 (and NaN figures) if none. */
export type Range = Summary

export interface StepOverloadSummary {
  /** Runs in which the step was overloaded at some point. */
  runsOverloaded: number
  /** runsOverloaded / replications. */
  shareOverloaded: number
  /** First overload day, over the runs where it happened (n = runsOverloaded). */
  firstDay: Range
  peakRatio: Range
  /** Runs in which more work arrived than the step could do. */
  runsFallingBehind: number
  arrivedPerDay: Range
  canDoPerDay: Range
  minutesToClear: Range
}

export type StepSummary = { [K in keyof StepResult]: Range } & {
  overload: StepOverloadSummary
  /** Backlog at the end of each day, as a range across runs. */
  backlogByDay: Range[]
  /**
   * Share of the day's workable time spent working at the step (SIM-86), as a range across
   * runs. For a step done by a shared team it is the share of the whole team's time, as for
   * `utilisation`, so the steps of a team add up to the team. Time spent finishing items
   * after the shift counts on both sides, so it is never above 1. NaN in a run where nobody
   * could work that day (a day off), and a day off in every run has n = 0.
   */
  busyByDay: Range[]
  /** Items held before the step at the end of each day. Only for a step whose limit holds work. */
  heldByDay?: Range[]
  /** Those held at the end of the run, by the source or step they came from. */
  heldFrom?: Record<string, Range>
}

/**
 * Where the time of finished items went, as ranges across runs. Each figure is a run's mean
 * per item. Within one run they add up exactly; the medians of several runs need not. A run
 * in which nothing finished has no figures and is left out (n is then lower).
 */
export interface TimeSplitSummary {
  touch: Range
  /** All waiting together. */
  waiting: Range
  /**
   * By party, our own first when the model names it. Time without a party has entries of its
   * own: one for our queues and one for outside waits without a label.
   */
  parties: PartySummary[]
}

export interface PartySummary {
  party?: string
  minutes: Range
  /** Part of all waiting, 0 to 1. n = 0 when nothing waited. */
  share: Range
  /** What makes it up. One entry for each kind and reason. */
  waits: (Pick<WaitTime, 'kind' | 'reason'> & { minutes: Range })[]
}

/** A team's results as ranges, and whether it kept up with the work of all its steps. */
export type TeamSummary = { [K in keyof TeamResult]: Range } & {
  overload: TeamOverloadSummary & {
    /** For a team with a split: the side of the chosen steps, then the rest. */
    sides?: TeamOverloadSummary[]
  }
}

export type TeamOverloadSummary = { runsFallingBehind: number } & Record<'neededPerDay' | 'workablePerDay' | 'minutesToClear', Range>

/** One side of a split team by slot of the week: averages in a run, as ranges across runs. n = 0 for a slot outside the run. */
export type SplitSideSummary = { [K in keyof SplitSideResult]: Range[] }

export interface TeamSplitSummary {
  slotMinutes: number
  chosen: SplitSideSummary
  rest: SplitSideSummary
}

export interface NetworkSummary {
  replications: number
  baseSeed: number
  overloadMultiple: number
  arrived: Range
  exited: Record<string, Range>
  workInProgressAtEnd: Range
  waitingExternallyAtEnd: Range
  meanTimeInNetwork: Range
  timeSplit: TimeSplitSummary
  /** By work type id. Present only when the model has work types. */
  timeSplitByType?: Record<string, TimeSplitSummary>
  meanReworkPerItem: Range
  /** Status contacts about open work (all zero without failure demand). */
  failureDemand: { [K in keyof FailureDemandSummary]: Range }
  /** Items open at the end of each day, as a range across runs. */
  openByDay: Range[]
  /** Items created by all sources on each day, as a range across runs. */
  arrivedByDay: Range[]
  /** Items that left through any exit on each day, as a range across runs. */
  exitedByDay: Range[]
  steps: Record<string, StepSummary>
  /** By team id. Present only when the model has teams. */
  teams?: Record<string, TeamSummary>
  /** By team id. Present only when a team has a split. */
  teamSplits?: Record<string, TeamSplitSummary>
  /** Steps overloaded in at least one run, in model order. */
  stepsOverloadedInAnyRun: string[]
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 1) return sorted[0]
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * Like `summarise`, but skips NaN (a figure that does not exist in that run, such as the
 * mean rework wait when there was no rework) instead of failing.
 */
export function rangeOf(values: number[]): Range {
  const xs = values.filter((v) => !Number.isNaN(v))
  const n = xs.length
  if (n === 0) return { n: 0, mean: NaN, sd: NaN, ci95: NaN, p10: NaN, p50: NaN, p90: NaN }
  const mean = xs.reduce((s, v) => s + v, 0) / n
  const sd = n > 1 ? Math.sqrt(xs.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0
  const sorted = [...xs].sort((a, b) => a - b)
  return {
    n,
    mean,
    sd,
    ci95: n > 1 ? (1.96 * sd) / Math.sqrt(n) : 0,
    p10: quantile(sorted, 0.1),
    p50: quantile(sorted, 0.5),
    p90: quantile(sorted, 0.9),
  }
}

/** Every figure of a result, as a range across runs. */
function rangesOf<T extends { [K in keyof T]: number }>(results: T[]): { [K in keyof T]: Range } {
  const out = {} as { [K in keyof T]: Range }
  for (const k of Object.keys(results[0]) as (keyof T)[]) out[k] = rangeOf(results.map((x) => x[k]))
  return out
}

function rangesByIndex(series: number[][]): Range[] {
  const len = Math.max(0, ...series.map((s) => s.length))
  const out: Range[] = []
  for (let i = 0; i < len; i++) out.push(rangeOf(series.map((s) => (i < s.length ? s[i] : NaN))))
  return out
}

/** Every run of a model has the same waits in the same order, so they are matched by position. */
function timeSplitSummary(runs: TimeSplit[]): TimeSplitSummary {
  const waiting = runs.map((r) => total(r.waits.map((w) => w.minutes)))
  const { waits } = runs[0]
  const group = (w: WaitTime): string => (w.party === undefined ? w.kind : `party ${w.party}`)
  const at = (i: number): number[] => runs.map((r) => r.waits[i].minutes)
  return {
    touch: rangeOf(runs.map((r) => r.touch)),
    waiting: rangeOf(waiting),
    parties: [...new Map(waits.map((w) => [group(w), w.party]))].map(([key, party]) => {
      const own = waits.flatMap((w, i) => (group(w) === key ? [i] : []))
      const minutes = runs.map((_, run) => total(own.map((i) => at(i)[run])))
      return {
        party,
        minutes: rangeOf(minutes),
        share: rangeOf(minutes.map((m, run) => (waiting[run] > 0 ? m / waiting[run] : NaN))),
        waits: own.map((i) => ({ kind: waits[i].kind, reason: waits[i].reason, minutes: rangeOf(at(i)) })),
      }
    }),
  }
}

/** Work held before a step: how much at the end of each day, and where it was at the end of the run. */
function heldSummary(runs: ReplicationRun[], id: string): Pick<StepSummary, 'heldByDay' | 'heldFrom'> {
  const from = runs.map((r) => r.result.heldFrom?.[id] ?? {})
  const origins = [...new Set(from.flatMap((f) => Object.keys(f)))].sort()
  return {
    heldByDay: rangesByIndex(runs.map(({ result }) => {
      const tl = result.timeline as NetworkTimeline
      return dayEndPeriods(tl.periodEnd).map((i) => tl.steps[id].heldAtEnd![i])
    })),
    heldFrom: Object.fromEntries(origins.map((o) => [o, rangeOf(from.map((f) => f[o] ?? 0))])),
  }
}

/**
 * Worker-minutes that the people of a step could work in each period. For a shared team a
 * step's own `workableMinutes` leaves out the time spent on the team's other steps, so add
 * that back, side by side for a split team.
 */
export function teamWorkableMinutes(timeline: NetworkTimeline, model: Staffed, id: string): number[] {
  const team = model.teams?.find((t) => t.id === model.steps.find((s) => s.id === id)?.team)
  if (team === undefined) return timeline.steps[id].workableMinutes
  const sides = sidesOf(model, team).filter((ids) => ids.length > 0)
  return timeline.periodEnd.map((_, i) => sides.reduce((n, [first, ...rest]) =>
    n + timeline.steps[first].workableMinutes[i] + rest.reduce((m, x) => m + timeline.steps[x].busyMinutes[i], 0), 0))
}

/** One run: busy over workable minutes each day (replications record one period a day). */
function busyByDay(timeline: NetworkTimeline, model: Staffed, id: string): number[] {
  const workable = teamWorkableMinutes(timeline, model, id)
  return timeline.steps[id].busyMinutes.map((busy, i) => (workable[i] > 0 ? busy / workable[i] : NaN))
}

const overloadRanges = (all: TeamOverload[]): TeamOverloadSummary => ({
  runsFallingBehind: all.filter((o) => o.fallingBehind).length,
  neededPerDay: rangeOf(all.map((o) => o.neededPerDay)),
  workablePerDay: rangeOf(all.map((o) => o.workablePerDay)),
  minutesToClear: rangeOf(all.map((o) => o.minutesToClear)),
})

function splitSummary(runs: TeamSplitResult[]): TeamSplitSummary {
  const side = (key: 'chosen' | 'rest'): SplitSideSummary => {
    const averages = (field: keyof SplitSideResult): Range[] =>
      rangesByIndex(runs.map((r) => r[key][field].map((n, i) => (r.minutes[i] > 0 ? n / r.minutes[i] : NaN))))
    return { people: averages('people'), busy: averages('busy'), idle: averages('idle'), waiting: averages('waiting') }
  }
  return { slotMinutes: runs[0].slotMinutes, chosen: side('chosen'), rest: side('rest') }
}

function resolveSettings(cfg: ReplicationConfig) {
  const replications = cfg.replications ?? DEFAULT_REPLICATIONS
  const baseSeed = cfg.baseSeed ?? 1
  const multiple = cfg.overloadMultiple ?? DEFAULT_OVERLOAD_MULTIPLE
  if (!(Number.isInteger(replications) && replications >= 1)) throw new Error('replications must be a whole number >= 1')
  if (!Number.isInteger(baseSeed)) throw new Error('baseSeed must be a whole number')
  assertMultiple(multiple)
  for (const m of Object.values(cfg.overloadMultipleByStep ?? {})) assertMultiple(m)
  return { replications, baseSeed, multiple }
}

/**
 * Runs replication `index` (seed baseSeed + index) and applies the overload rule.
 * `runReplications` is the same as running every index and calling `summariseReplications`.
 */
export function runReplication(model: NetworkModel, cfg: ReplicationConfig, index: number): ReplicationRun {
  const { replications, baseSeed, multiple } = resolveSettings(cfg)
  if (!(Number.isInteger(index) && index >= 0 && index < replications)) {
    throw new Error(`replication index must be a whole number from 0 to ${replications - 1} (got ${index})`)
  }
  const { replications: _r, baseSeed: _b, overloadMultiple: _m, overloadMultipleByStep: byStep, ...runCfg } = cfg
  const result = runNetwork(model, { ...runCfg, seed: baseSeed + index, bucketMinutes: DAY })
  const timeline = result.timeline as NetworkTimeline
  const overload = detectOverload(timeline, multiple, model)
  // Steps with their own multiple: re-apply the rule to just that step.
  for (const [id, m] of Object.entries(byStep ?? {})) {
    if (!timeline.steps[id] || m === multiple) continue
    overload[id] = detectOverload(timeline, m, model)[id]
  }
  return { index, result, overload, ...(model.teams !== undefined && { teamOverload: detectTeamOverload(timeline, model) }) }
}

/**
 * Summarises replications 0 … replications-1 (each exactly once, in any order) into ranges.
 * Throws if a replication is missing or repeated, so a lost worker chunk cannot shrink
 * the sample silently.
 */
export function summariseReplications(model: NetworkModel, cfg: ReplicationConfig, runsIn: ReplicationRun[]): NetworkSummary {
  const { replications, baseSeed, multiple } = resolveSettings(cfg)
  const runs = [...runsIn].sort((a, b) => a.index - b.index)
  if (runs.length !== replications || runs.some((r, i) => r.index !== i)) {
    throw new Error(`expected replications 0 to ${replications - 1} exactly once (got ${runsIn.length} runs)`)
  }

  const steps: Record<string, StepSummary> = {}
  const stepsOverloadedInAnyRun: string[] = []
  for (const s of model.steps) {
    const ov = runs.map((r) => r.overload[s.id])
    const runsOverloaded = ov.filter((o) => o.overloaded).length
    if (runsOverloaded > 0) stepsOverloadedInAnyRun.push(s.id)
    steps[s.id] = {
      ...rangesOf<StepResult>(runs.map((r) => r.result.steps[s.id])),
      overload: {
        runsOverloaded,
        shareOverloaded: runsOverloaded / replications,
        firstDay: rangeOf(ov.map((o) => (o.firstDay === null ? NaN : o.firstDay))),
        peakRatio: rangeOf(ov.map((o) => o.peakRatio)),
        runsFallingBehind: ov.filter((o) => o.fallingBehind).length,
        arrivedPerDay: rangeOf(ov.map((o) => o.arrivedPerDay)),
        canDoPerDay: rangeOf(ov.map((o) => o.canDoPerDay)),
        minutesToClear: rangeOf(ov.map((o) => o.minutesToClear)),
      },
      backlogByDay: rangesByIndex(ov.map((o) => o.backlogByDay)),
      busyByDay: rangesByIndex(runs.map(({ result }) => busyByDay(result.timeline as NetworkTimeline, model, s.id))),
      ...(s.intakeLimit?.whenFull === 'hold' ? heldSummary(runs, s.id) : {}),
    }
  }

  // Items open at the end of each day: the last period of each day.
  const openByDayPerRun = runs.map(({ result }) => {
    const tl = result.timeline as NetworkTimeline
    return dayEndPeriods(tl.periodEnd).map((i) => tl.openAtEnd[i])
  })

  // Flows per day: replications record daily periods, so each period is one day.
  const totalByDay = (series: (tl: NetworkTimeline) => Record<string, number[]>): Range[] =>
    rangesByIndex(runs.map(({ result }) => {
      const tl = result.timeline as NetworkTimeline
      const all = Object.values(series(tl))
      return tl.periodEnd.map((_, i) => all.reduce((sum, s) => sum + s[i], 0))
    }))

  const pick = (f: (r: NetworkResult) => number): Range => rangeOf(runs.map((r) => f(r.result)))
  return {
    replications,
    baseSeed,
    overloadMultiple: multiple,
    arrived: pick((r) => r.arrived),
    exited: Object.fromEntries(model.exits.map((e) => [e, pick((r) => r.exited[e])])),
    workInProgressAtEnd: pick((r) => r.workInProgressAtEnd),
    waitingExternallyAtEnd: pick((r) => r.waitingExternallyAtEnd),
    meanTimeInNetwork: pick((r) => r.meanTimeInNetwork),
    timeSplit: timeSplitSummary(runs.map((r) => r.result.timeSplit)),
    ...(model.workTypes !== undefined
      ? { timeSplitByType: Object.fromEntries(model.workTypes.map((t) => [t, timeSplitSummary(runs.map((r) => r.result.workTypes![t].timeSplit))])) }
      : {}),
    meanReworkPerItem: pick((r) => r.meanReworkPerItem),
    failureDemand: {
      contacts: pick((r) => r.failureDemand.contacts),
      handled: pick((r) => r.failureDemand.handled),
      minutes: pick((r) => r.failureDemand.minutes),
      openAtEnd: pick((r) => r.failureDemand.openAtEnd),
      meanContactsPerItem: pick((r) => r.failureDemand.meanContactsPerItem),
    },
    openByDay: rangesByIndex(openByDayPerRun),
    arrivedByDay: totalByDay((tl) => tl.arrivedBySource),
    exitedByDay: totalByDay((tl) => tl.exited),
    steps,
    ...(model.teams !== undefined
      ? { teams: Object.fromEntries(model.teams.map((t) => [t.id, {
          ...rangesOf<TeamResult>(runs.map((r) => r.result.teams![t.id])),
          overload: {
            ...overloadRanges(runs.map((r) => r.teamOverload![t.id])),
            ...(t.split ? { sides: [0, 1].map((i) => overloadRanges(runs.map((r) => r.teamOverload![t.id].sides![i]))) } : {}),
          },
        }])) }
      : {}),
    ...(model.teams?.some((t) => t.split)
      ? { teamSplits: Object.fromEntries(model.teams.filter((t) => t.split).map((t) => [t.id, splitSummary(runs.map((r) => r.result.teamSplits![t.id]))])) }
      : {}),
    stepsOverloadedInAnyRun,
  }
}

/**
 * Runs the model `replications` times (seeds baseSeed, baseSeed + 1, …) and reports every
 * result as a range, with the overload rule applied to each run. Each run records a
 * daily timeline for the overload rule; this draws no random numbers, so the runs match
 * `runNetwork` with the same seed (time-weighted figures may differ in the last decimals).
 */
export function runReplications(model: NetworkModel, cfg: ReplicationConfig): NetworkSummary {
  const { replications } = resolveSettings(cfg)
  const runs: ReplicationRun[] = []
  for (let i = 0; i < replications; i++) runs.push(runReplication(model, cfg, i))
  return summariseReplications(model, cfg, runs)
}
