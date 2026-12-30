/**
 * Staffing search: the smallest headcount per step that meets a service target.
 *
 * Answers "how many people do I need?" for steps staffed with a fixed headcount
 * (`servers`). Each candidate staffing is run several times (replications) on the same
 * seeds, so candidates are compared on the same random demand (common random numbers).
 *
 * Method (prototype: simple and transparent):
 * 1. Start each step at the fewest people who can keep up in the long run: more than
 *    its offered load (arrival rate x mean handle time). With fewer, the queue grows
 *    without limit, so the search never goes below that.
 * 2. Run the replications. Add one person to every step that misses its target.
 *    Repeat until every step meets its target or a step reaches its cap.
 * 3. Trim: try one person fewer at each step; keep the cut if every target still holds.
 *    The answer is then "minimal": removing any one person breaks a target.
 *
 * Rostered steps (`shifts`) are not sized here; staffing by hour is a later slice.
 * Targets have no defaults: the scenario must say what "good enough" means.
 *
 * Pure TypeScript; no UI or browser imports.
 */
import { MINUTES_PER_DAY } from './calendar'
import { createRng } from './rng'
import type { Sampler } from './distributions'
import { runNetwork, stepBehaviour, trafficRatesByType, validateNetwork, type NetworkModel, type NetworkResult, type NetworkRunConfig } from './network'
import { summarise, type Summary } from './replications'

/** Which replication result must meet the target: the median run or 9 runs in 10. */
export type TargetPercentile = 'p50' | 'p90'

export interface StaffingTarget {
  /** Longest acceptable average wait in the step's queue (minutes). `Infinity` = no wait target. */
  maxMeanWait: number
  /** Optional ceiling on utilisation (0 to 1), e.g. 0.85 so people are not run flat out. */
  maxUtilisation?: number
  /**
   * Which run must meet the target. `p90` (default): the 90th-percentile run, i.e. the
   * target is met in about 9 runs out of 10. `p50`: the median run.
   */
  percentile?: TargetPercentile
}

export interface StaffingSearchConfig {
  /** Run settings shared by every candidate (duration, warm-up, start date). */
  run: Omit<NetworkRunConfig, 'seed' | 'bucketMinutes'>
  /** Target per step to size. Only these steps are sized; the rest keep their headcount. */
  targets: Record<string, StaffingTarget>
  /** Replications per candidate. Default 30. */
  replications?: number
  /** First seed; replication i uses baseSeed + i. Default 1. */
  baseSeed?: number
  /** Largest headcount the search may try at any step. Default 1000. */
  maxHeadcount?: number
  /** Optional starting headcount per step, instead of the offered-load estimate. */
  start?: Record<string, number>
  /** Try one fewer at each step at the end (default true). */
  trim?: boolean
}

export interface StepStaffing {
  /** Recommended headcount (or the last tried, if the search stopped at the cap). */
  headcount: number
  /** Offered load: arrival rate x mean handle time, i.e. people busy on average. */
  offeredLoad: number
  /** Fewest people who can keep up in the long run (the next whole number above the load). */
  minimumToKeepUp: number
  /** Whether the step meets its target at this headcount. */
  meetsTarget: boolean
  /** Spread of the step's mean wait across replications (minutes). */
  meanWait: Summary
  /** Spread of the step's utilisation across replications. */
  utilisation: Summary
}

export type StaffingStatus = 'met' | 'cap-reached'

export interface StaffingResult {
  /** `met`: every target is met. `cap-reached`: a step hit `maxHeadcount` and still misses. */
  status: StaffingStatus
  steps: Record<string, StepStaffing>
  /** The model with the recommended headcounts filled in. */
  model: NetworkModel
  /** Number of candidate staffings evaluated (each one = `replications` runs). */
  evaluations: number
}

const LOAD_ESTIMATE_DRAWS = 20_000
const LOAD_ESTIMATE_SEED = 0x5eed

/** Estimates a sampler's mean by drawing from it with a fixed seed (deterministic). */
export function estimateMean(sampler: Sampler, draws = LOAD_ESTIMATE_DRAWS, seed = LOAD_ESTIMATE_SEED): number {
  const rng = createRng(seed)
  let sum = 0
  for (let i = 0; i < draws; i++) sum += sampler(rng)
  return sum / draws
}

/** Offered load per step (average number of people busy), from mean arrival and handle times. */
export function offeredLoads(model: NetworkModel): Record<string, number> {
  const meanInterarrival: Record<string, number> = {}
  for (const s of model.sources) {
    // A patterned source's long-run average gap is a day over its average daily volume;
    // the weekly, monthly and hourly shapes move arrivals around but keep that average.
    meanInterarrival[s.id] = s.pattern !== undefined ? MINUTES_PER_DAY / s.pattern.perDay : estimateMean(s.interarrival as Sampler)
  }
  const out: Record<string, number> = Object.fromEntries(model.steps.map((s) => [s.id, 0]))
  // Each work type brings its own number of visits and its own handle time.
  for (const { type, rates } of trafficRatesByType(model, meanInterarrival)) {
    for (const s of model.steps) out[s.id] += rates[s.id] * estimateMean(stepBehaviour(s, type).service)
  }
  return out
}

export function validateStaffingSearch(model: NetworkModel, cfg: StaffingSearchConfig): string[] {
  const issues = validateNetwork(model).map((i) => `${i.path}: ${i.message}`)
  const byId = new Map(model.steps.map((s) => [s.id, s]))
  const ids = Object.keys(cfg.targets)
  if (ids.length === 0) issues.push('targets: give a target for at least one step')
  for (const id of ids) {
    const step = byId.get(id)
    const t = cfg.targets[id]
    if (!step) { issues.push(`targets.${id}: unknown step`); continue }
    if (step.shifts) issues.push(`targets.${id}: rostered steps (shifts) cannot be sized yet; use a fixed headcount`)
    if (step.team !== undefined) issues.push(`targets.${id}: a step done by a shared team cannot be sized on its own yet`)
    if (step.unlimited) issues.push(`targets.${id}: an unlimited step has no headcount to size`)
    if (!(t.maxMeanWait >= 0)) issues.push(`targets.${id}: maxMeanWait must be a number >= 0 (Infinity for none)`)
    if (t.maxUtilisation !== undefined && !(t.maxUtilisation > 0 && t.maxUtilisation <= 1)) {
      issues.push(`targets.${id}: maxUtilisation must be in (0, 1]`)
    }
    if (t.percentile !== undefined && t.percentile !== 'p50' && t.percentile !== 'p90') {
      issues.push(`targets.${id}: percentile must be "p50" or "p90"`)
    }
  }
  const reps = cfg.replications ?? 30
  if (!(Number.isInteger(reps) && reps >= 1)) issues.push('replications must be a positive integer')
  const cap = cfg.maxHeadcount ?? 1000
  if (!(Number.isInteger(cap) && cap >= 1)) issues.push('maxHeadcount must be a positive integer')
  for (const [id, n] of Object.entries(cfg.start ?? {})) {
    if (!(id in cfg.targets)) issues.push(`start.${id}: no target for this step`)
    if (!(Number.isInteger(n) && n >= 1)) issues.push(`start.${id}: must be a positive integer`)
  }
  return issues
}

interface Evaluation {
  meanWait: Record<string, Summary>
  utilisation: Record<string, Summary>
  meets: Record<string, boolean>
}

function withHeadcounts(model: NetworkModel, heads: Record<string, number>): NetworkModel {
  return { ...model, steps: model.steps.map((s) => (s.id in heads ? { ...s, servers: heads[s.id] } : s)) }
}

export function searchStaffing(model: NetworkModel, cfg: StaffingSearchConfig): StaffingResult {
  const issues = validateStaffingSearch(model, cfg)
  if (issues.length) throw new Error(`Invalid staffing search:\n- ${issues.join('\n- ')}`)

  const ids = Object.keys(cfg.targets)
  const reps = cfg.replications ?? 30
  const baseSeed = cfg.baseSeed ?? 1
  const cap = cfg.maxHeadcount ?? 1000
  const loads = offeredLoads(model)

  const floorOf: Record<string, number> = {}
  const heads: Record<string, number> = {}
  for (const id of ids) {
    floorOf[id] = Math.max(1, Math.floor(loads[id]) + 1)
    heads[id] = Math.min(cap, Math.max(floorOf[id], cfg.start?.[id] ?? floorOf[id]))
  }

  let evaluations = 0
  const evaluate = (h: Record<string, number>): Evaluation => {
    evaluations++
    const m = withHeadcounts(model, h)
    const runs: NetworkResult[] = []
    for (let i = 0; i < reps; i++) runs.push(runNetwork(m, { ...cfg.run, seed: baseSeed + i }))
    const out: Evaluation = { meanWait: {}, utilisation: {}, meets: {} }
    for (const id of ids) {
      const t = cfg.targets[id]
      const q = t.percentile ?? 'p90'
      const w = summarise(runs.map((r) => r.steps[id].meanWait))
      const u = summarise(runs.map((r) => r.steps[id].utilisation))
      out.meanWait[id] = w
      out.utilisation[id] = u
      // Below the keep-up minimum the queue grows without limit, whatever one run shows.
      out.meets[id] = h[id] >= floorOf[id] && w[q] <= t.maxMeanWait && (t.maxUtilisation === undefined || u[q] <= t.maxUtilisation)
    }
    return out
  }

  // Climb: add one person to every step that misses, until all meet or a missing step is capped.
  let ev = evaluate(heads)
  let status: StaffingStatus = 'met'
  for (;;) {
    const missing = ids.filter((id) => !ev.meets[id])
    if (missing.length === 0) break
    if (missing.some((id) => heads[id] >= cap)) { status = 'cap-reached'; break }
    for (const id of missing) heads[id]++
    ev = evaluate(heads)
  }

  // Trim: one fewer at each step, kept only if every target still holds.
  if (status === 'met' && (cfg.trim ?? true)) {
    for (const id of ids) {
      while (heads[id] > floorOf[id]) {
        const trial = { ...heads, [id]: heads[id] - 1 }
        const tev = evaluate(trial)
        if (!ids.every((k) => tev.meets[k])) break
        heads[id] = trial[id]
        ev = tev
      }
    }
  }

  const steps: Record<string, StepStaffing> = {}
  for (const id of ids) {
    steps[id] = {
      headcount: heads[id],
      offeredLoad: loads[id],
      minimumToKeepUp: floorOf[id],
      meetsTarget: ev.meets[id],
      meanWait: ev.meanWait[id],
      utilisation: ev.utilisation[id],
    }
  }
  return { status, steps, model: withHeadcounts(model, heads), evaluations }
}
