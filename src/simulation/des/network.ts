/**
 * Multi-step work network: sources feed steps, steps route finished work onward by
 * percentage (e.g. IGO / NIGO / escalate), back to an earlier step as rework, or to
 * a named exit. Each step has c identical workers and an implicit queue. A route may
 * carry an external wait (e.g. waiting for customer documents) that uses no staff,
 * and may spawn child work items that the item waits for before carrying on (join).
 *
 * Time unit: minutes. Pure TypeScript; no UI or browser imports.
 */
import { EventQueue } from './event-queue'
import { createRng, type Rng } from './rng'
import type { Sampler } from './distributions'
import { compileRoster, validateShifts, weekOffsetOfDate, type Roster, type ShiftTemplate } from './calendar'

/** Shares are percentages and must total exactly 100 for every source and step. */
export interface Route {
  /** Step id or exit id. */
  to: string
  /** Percentage of items leaving this node that take this route. */
  share: number
  /** Marks the route as rework (e.g. NIGO back to an earlier step). */
  rework?: boolean
  /**
   * External wait before the item reaches the target step, e.g. waiting for the
   * customer to send documents. Uses no staff. Only on step routes that go to a step.
   */
  wait?: Sampler
  /**
   * Spawn and join: an item taking this route first starts child work items, waits
   * (using no staff) until the join rule is met, then carries on along the route.
   * Only on step routes.
   */
  spawn?: SpawnConfig
}

/** "Make `count` children" with probability `share` percent. */
export interface CountShare {
  count: number
  share: number
}

/** One kind of child work item started by a spawn. */
export interface ChildSpec {
  /**
   * Step the child starts at, or an exit. An exit with a `wait` models work done
   * entirely by others (e.g. a vendor) that uses no staff.
   */
  to: string
  /**
   * How many children of this kind: a whole number (default 1), or a list of
   * counts with percentage shares totalling 100 (e.g. 40% one, 60% none).
   */
  count?: number | CountShare[]
  /** External wait before the child reaches `to`. Uses no staff. */
  wait?: Sampler
}

/**
 * When the parent carries on: once `all` children are done (default), the first
 * one (`any`), or at least N of them. A child is done when it reaches any exit.
 * Children still open after the parent moves on carry on to their own exits.
 */
export type JoinRule = 'all' | 'any' | { atLeast: number }

export interface SpawnConfig {
  children: ChildSpec[]
  join?: JoinRule
}

/** Builds a child spec created with the given percentage chance (one child or none). */
export function optionalChild(spec: Omit<ChildSpec, 'count'>, chancePercent: number): ChildSpec {
  if (!(Number.isFinite(chancePercent) && chancePercent >= 0 && chancePercent <= 100)) {
    throw new Error(`optionalChild: chance must be in [0, 100] (got ${chancePercent})`)
  }
  return { ...spec, count: [{ count: 1, share: chancePercent }, { count: 0, share: 100 - chancePercent }] }
}

/** Expected number of children of one kind. */
export function meanChildCount(spec: ChildSpec): number {
  const c = spec.count ?? 1
  return typeof c === 'number' ? c : c.reduce((s, x) => s + (x.count * x.share) / 100, 0)
}

export interface SourceConfig {
  id: string
  /** Samples time between arrivals (minutes). */
  interarrival: Sampler
  routes: Route[]
}

/**
 * - `oldest-first` (default): the oldest work item is served first, by the time it
 *   was created, not the time it joined this step. A work item coming back from rework or
 *   an external wait goes ahead of newer work items.
 * - `oldest-at-step`: first come, first served at this step.
 * - `rework-first`: rework items are served before first-pass items; oldest work item
 *   first within each group.
 */
export type QueueOrder = 'oldest-first' | 'oldest-at-step' | 'rework-first'

export const QUEUE_ORDERS: readonly QueueOrder[] = ['oldest-first', 'oldest-at-step', 'rework-first']

/**
 * Staffing is either a fixed number of workers (`servers`, on duty 24/7) or a weekly
 * roster of `shifts`. Give exactly one.
 *
 * When a shift ends, a worker may keep going on the item in hand for up to
 * `shiftEndCutoffMinutes` (default 15); that extra time is reported as `overrunMinutes`.
 * If the item is still not done at the cut-off, work stops. The unfinished item keeps
 * its remaining handle time and goes ahead of the queue: the first free worker resumes
 * it. Use `Infinity` to always finish the item in hand.
 */
export const DEFAULT_SHIFT_END_CUTOFF_MINUTES = 15

export interface StepConfig {
  id: string
  /** Number of workers on duty around the clock. */
  servers?: number
  /** Weekly roster; capacity at any moment is the sum of headcounts on shift. */
  shifts?: ShiftTemplate[]
  /** Longest a worker keeps working past shift end (minutes). Default 15; `Infinity` = no limit. */
  shiftEndCutoffMinutes?: number
  /** Samples handle time (minutes). */
  service: Sampler
  routes: Route[]
  queueOrder?: QueueOrder
}

export interface NetworkModel {
  sources: SourceConfig[]
  steps: StepConfig[]
  /** Named end points, e.g. "closed", "siu-referral". */
  exits: string[]
}

export interface NetworkRunConfig {
  /** Simulated length in minutes. */
  duration: number
  /** Minutes to ignore at the start for statistics (warm-up). */
  warmup?: number
  seed: number
  /**
   * Calendar date of time 0 ("YYYY-MM-DD", run starts at 00:00). Sets the weekday that
   * rosters line up with. Default: the run starts on a Monday.
   */
  startDate?: string
  /**
   * When set, results also include a `timeline`: the run cut into periods of this many
   * minutes (1440 = daily), from time 0. The summary results are unchanged.
   */
  bucketMinutes?: number
}

/** One step's results per period. Arrays have one entry per period. */
export interface StepTimeline {
  /** Items that reached the step in the period. */
  arrived: number[]
  completed: number[]
  /** Items waiting in the queue at the end of the period. */
  waitingAtEnd: number[]
  inServiceAtEnd: number[]
  /** Worker-minutes spent working in the period (rostered time plus overrun). */
  busyMinutes: number[]
  /** Worker-minutes rostered in the period. */
  rosteredMinutes: number[]
  /** Total queue wait (minutes) of items whose service started in the period. */
  waitMinutes: number[]
  /** Number of items whose service started in the period. */
  started: number[]
}

/**
 * Results over time. Flows (arrived, exited, completed) are totals within each period;
 * stocks (open, waiting) are values at the end of each period. The last period is
 * shorter when the run length is not a whole number of periods.
 * Something that happens exactly on a boundary counts in the period that follows.
 */
export interface NetworkTimeline {
  bucketMinutes: number
  /** End time of each period, minutes from the run start. */
  periodEnd: number[]
  /** Items created by each source in the period. */
  arrivedBySource: Record<string, number[]>
  /** Items that left through each exit in the period. */
  exited: Record<string, number[]>
  /** Items open at the end of the period: waiting, in service or in an external wait. */
  openAtEnd: number[]
  /** Of which in an external wait. */
  waitingExternallyAtEnd: number[]
  steps: Record<string, StepTimeline>
  /** Present only when the model spawns children. */
  children?: {
    /** Children started in the period. */
    spawned: number[]
    /** Children that reached an exit in the period (not in `exited`). */
    exited: number[]
    /** Parents waiting for their children at the end of the period (in `openAtEnd`). */
    waitingForChildrenAtEnd: number[]
  }
}

/**
 * Spawn and join results (whole run unless stated). Children are counted apart from
 * source arrivals, so: arrived + spawned = Σ exited + Σ childrenExited + workInProgressAtEnd.
 */
export interface SpawnResult {
  /** Children started (including children of children). */
  spawned: number
  /** Children that reached each exit. */
  childrenExited: Record<string, number>
  /** Children not yet at an exit (included in workInProgressAtEnd). */
  childrenOpenAtEnd: number
  /** Parents released by their join rule. */
  joined: number
  /** Parents still waiting for children (included in workInProgressAtEnd). */
  parentsWaitingAtEnd: number
  /** Mean minutes a parent waited for its children, joins after warm-up; NaN if none. */
  meanJoinWait: number
  /** Children that reached an exit after their parent had already moved on. */
  finishedAfterJoin: number
  /** Mean minutes from a child's start to its exit, exits after warm-up; NaN if none. */
  meanChildTime: number
}

export interface StepResult {
  /** Items that reached the step (first pass + rework), whole run. */
  arrived: number
  /** Of which arrived via a rework route. */
  reworkArrived: number
  /** Of which arrived after an external wait on the route. */
  arrivedAfterWait: number
  completed: number
  waitingAtEnd: number
  inServiceAtEnd: number
  /** Mean wait in queue (minutes), services started after warm-up. */
  meanWait: number
  /** Mean wait for rework items only; NaN if none. */
  meanWaitRework: number
  /** Mean wait for first-pass items only; NaN if none. */
  meanWaitFirstPass: number
  /** Busy rostered worker-minutes / rostered worker-minutes after warm-up (0 if never rostered). */
  utilisation: number
  /** Rostered worker-minutes after warm-up. */
  rosteredMinutes: number
  /** Worker-minutes spent finishing items after a shift ended, after warm-up. */
  overrunMinutes: number
  /** Times work was stopped at the shift-end cut-off and handed on, whole run. */
  cutOffs: number
  /** Time-average number waiting + in service after warm-up. */
  meanNumberInSystem: number
  /** Completions per minute after warm-up. */
  throughput: number
}

export interface NetworkResult {
  /** Items created by sources, whole run. */
  arrived: number
  /** Items that left through each exit, whole run. */
  exited: Record<string, number>
  /**
   * Items still open at the end: waiting, in service, in an external wait or waiting
   * for children; open children included.
   */
  workInProgressAtEnd: number
  /** Of which in an external wait (e.g. waiting for customer documents). */
  waitingExternallyAtEnd: number
  /** Mean end-to-end time (minutes) for items exiting after warm-up. Children are not included. */
  meanTimeInNetwork: number
  /** Mean number of rework loops per item exiting after warm-up. */
  meanReworkPerItem: number
  steps: Record<string, StepResult>
  /** Present only when `bucketMinutes` was given. */
  timeline?: NetworkTimeline
  /** Present only when the model has a spawn route. */
  spawn?: SpawnResult
}

export interface ValidationIssue {
  path: string
  message: string
}

const SHARE_TOLERANCE = 1e-9

/** Checks a model before it is run. Returns an empty array when valid. */
export function validateNetwork(model: NetworkModel): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const ids = new Map<string, string>()
  const reserveId = (id: string, path: string): void => {
    if (!id) issues.push({ path, message: 'id must not be empty' })
    else if (ids.has(id)) issues.push({ path, message: `duplicate id "${id}" (also ${ids.get(id)})` })
    else ids.set(id, path)
  }
  model.sources.forEach((s, i) => reserveId(s.id, `sources[${i}]`))
  model.steps.forEach((s, i) => reserveId(s.id, `steps[${i}]`))
  model.exits.forEach((e, i) => reserveId(e, `exits[${i}]`))

  const stepIds = new Set(model.steps.map((s) => s.id))
  const exitIds = new Set(model.exits)

  if (model.sources.length === 0) issues.push({ path: 'sources', message: 'at least one source is required' })
  if (model.exits.length === 0) issues.push({ path: 'exits', message: 'at least one exit is required' })

  const checkSpawn = (sp: SpawnConfig, path: string): void => {
    if (!Array.isArray(sp.children) || sp.children.length === 0) {
      issues.push({ path: `${path}.children`, message: 'at least one child is required' })
      return
    }
    sp.children.forEach((c, i) => {
      const cp = `${path}.children[${i}]`
      if (!stepIds.has(c.to) && !exitIds.has(c.to)) issues.push({ path: cp, message: `unknown target "${c.to}"` })
      if (c.wait !== undefined && typeof c.wait !== 'function') issues.push({ path: cp, message: 'wait must be a sampler' })
      const count = c.count ?? 1
      const isCount = (n: number): boolean => Number.isInteger(n) && n >= 0
      if (typeof count === 'number') {
        if (!isCount(count)) issues.push({ path: `${cp}.count`, message: `count must be a whole number >= 0 (got ${count})` })
      } else if (!Array.isArray(count) || count.length === 0) {
        issues.push({ path: `${cp}.count`, message: 'count must be a number or a non-empty list of shares' })
      } else {
        let t = 0
        count.forEach((x, j) => {
          if (!isCount(x.count)) issues.push({ path: `${cp}.count[${j}]`, message: `count must be a whole number >= 0 (got ${x.count})` })
          if (!(Number.isFinite(x.share) && x.share >= 0)) issues.push({ path: `${cp}.count[${j}]`, message: `share must be >= 0 (got ${x.share})` })
          else t += x.share
        })
        if (Math.abs(t - 100) > SHARE_TOLERANCE) issues.push({ path: `${cp}.count`, message: `count shares must total 100% (got ${t}%)` })
      }
    })
    const j = sp.join ?? 'all'
    const okJoin = j === 'all' || j === 'any' ||
      (typeof j === 'object' && j !== null && Number.isInteger(j.atLeast) && j.atLeast >= 1)
    if (!okJoin) issues.push({ path: `${path}.join`, message: 'join must be "all", "any" or { atLeast: N } with N >= 1' })
  }

  const checkRoutes = (routes: Route[], path: string, isSource: boolean): void => {
    if (routes.length === 0) {
      issues.push({ path: `${path}.routes`, message: 'at least one route is required' })
      return
    }
    let total = 0
    routes.forEach((r, i) => {
      const rp = `${path}.routes[${i}]`
      if (!stepIds.has(r.to) && !exitIds.has(r.to)) issues.push({ path: rp, message: `unknown target "${r.to}"` })
      if (isSource && exitIds.has(r.to)) issues.push({ path: rp, message: 'a source must route to a step' })
      if (r.rework && !stepIds.has(r.to)) issues.push({ path: rp, message: 'a rework route must go to a step' })
      if (r.wait !== undefined) {
        if (isSource) issues.push({ path: rp, message: 'a source route cannot have an external wait' })
        else if (!stepIds.has(r.to)) issues.push({ path: rp, message: 'a route with an external wait must go to a step' })
        if (typeof r.wait !== 'function') issues.push({ path: rp, message: 'wait must be a sampler' })
      }
      if (r.spawn !== undefined) {
        if (isSource) issues.push({ path: rp, message: 'a source route cannot spawn children' })
        else checkSpawn(r.spawn, `${rp}.spawn`)
      }
      if (!(Number.isFinite(r.share) && r.share >= 0)) issues.push({ path: rp, message: `share must be >= 0 (got ${r.share})` })
      else total += r.share
    })
    if (Math.abs(total - 100) > SHARE_TOLERANCE) {
      issues.push({ path: `${path}.routes`, message: `shares must total 100% (got ${total}%)` })
    }
  }

  model.sources.forEach((s, i) => checkRoutes(s.routes, `sources[${i}]`, true))
  model.steps.forEach((s, i) => {
    const p = `steps[${i}]`
    if (s.servers !== undefined && s.shifts !== undefined) {
      issues.push({ path: p, message: 'give either servers or shifts, not both' })
    } else if (s.shifts !== undefined) {
      issues.push(...validateShifts(s.shifts, `${p}.shifts`))
    } else if (!Number.isInteger(s.servers) || (s.servers as number) < 1) {
      issues.push({ path: `${p}.servers`, message: 'servers must be a positive integer' })
    }
    if (s.shiftEndCutoffMinutes !== undefined) {
      const c = s.shiftEndCutoffMinutes
      if (s.shifts === undefined) {
        issues.push({ path: `${p}.shiftEndCutoffMinutes`, message: 'only applies to steps with shifts' })
      } else if (Number.isNaN(c) || c < 0) {
        issues.push({ path: `${p}.shiftEndCutoffMinutes`, message: 'must be 0 or more (or Infinity)' })
      }
    }
    if (s.queueOrder !== undefined && !QUEUE_ORDERS.includes(s.queueOrder)) {
      issues.push({ path: `${p}.queueOrder`, message: `unknown queue order "${s.queueOrder}"` })
    }
    checkRoutes(s.routes, p, false)
  })

  // Every step must be able to reach an exit; otherwise work is trapped forever.
  if (issues.length === 0) {
    const canExit = new Set<string>()
    let changed = true
    while (changed) {
      changed = false
      for (const s of model.steps) {
        if (canExit.has(s.id)) continue
        if (s.routes.some((r) => r.share > 0 && (exitIds.has(r.to) || canExit.has(r.to)))) {
          canExit.add(s.id)
          changed = true
        }
      }
    }
    model.steps.forEach((s, i) => {
      if (!canExit.has(s.id)) issues.push({ path: `steps[${i}]`, message: `work at "${s.id}" can never reach an exit` })
    })
  }
  return issues
}

function assertValid(model: NetworkModel): void {
  const issues = validateNetwork(model)
  if (issues.length) throw new Error(`invalid network: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`)
}

export interface NigoOptions {
  /** Step the item goes back to (e.g. FNOL). */
  to: string
  /** Percentage of items leaving the step that are not in good order. */
  share: number
  /**
   * Percentage of NIGO items that wait for the customer before coming back; the rest
   * get an immediate callback. Default 100 (all wait), per PO decision 2026-11-11.
   */
  waitShare?: number
  /** External wait for the customer (minutes). Required when waitShare > 0. */
  wait?: Sampler
}

/**
 * Builds the rework routes for a NIGO outcome split between "wait for customer"
 * (external wait, then re-enter) and "immediate callback". Routes with a zero share
 * are left out. Add the returned routes to the step's other routes.
 */
export function nigoRoutes(opts: NigoOptions): Route[] {
  const waitShare = opts.waitShare ?? 100
  if (!(Number.isFinite(opts.share) && opts.share >= 0 && opts.share <= 100)) {
    throw new Error(`nigoRoutes: share must be in [0, 100] (got ${opts.share})`)
  }
  if (!(Number.isFinite(waitShare) && waitShare >= 0 && waitShare <= 100)) {
    throw new Error(`nigoRoutes: waitShare must be in [0, 100] (got ${waitShare})`)
  }
  if (waitShare > 0 && opts.wait === undefined) throw new Error('nigoRoutes: wait is required when waitShare > 0')
  const waiting = (opts.share * waitShare) / 100
  const callback = opts.share - waiting
  const routes: Route[] = []
  if (waiting > 0) routes.push({ to: opts.to, share: waiting, rework: true, wait: opts.wait })
  if (callback > 0) routes.push({ to: opts.to, share: callback, rework: true })
  return routes
}

/** Picks a route with one uniform draw. Shares are percentages totalling 100. */
function pickRoute(routes: Route[], rng: Rng): Route {
  const u = rng.next() * 100
  let acc = 0
  for (const r of routes) {
    acc += r.share
    if (u < acc) return r
  }
  // Floating-point edge: fall back to the last route with a positive share.
  for (let i = routes.length - 1; i >= 0; i--) if (routes[i].share > 0) return routes[i]
  return routes[routes.length - 1]
}

/** FIFO with O(1) amortised push/shift (Array.shift is O(n) on large backlogs). */
class Fifo<T> {
  private items: T[] = []
  private head = 0
  get length(): number {
    return this.items.length - this.head
  }
  push(x: T): void {
    this.items.push(x)
  }
  shift(): T | undefined {
    if (this.head >= this.items.length) return undefined
    const x = this.items[this.head++]
    if (this.head > 1024 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head)
      this.head = 0
    }
    return x
  }
}

/** Min-heap of items by creation time, then id (deterministic ties). */
class OldestWorkItemHeap {
  private heap: WorkItem[] = []
  get length(): number {
    return this.heap.length
  }
  private less(a: WorkItem, b: WorkItem): boolean {
    return a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id)
  }
  push(x: WorkItem): void {
    const h = this.heap
    h.push(x)
    let i = h.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!this.less(h[i], h[p])) break
      ;[h[i], h[p]] = [h[p], h[i]]
      i = p
    }
  }
  shift(): WorkItem | undefined {
    const h = this.heap
    if (h.length === 0) return undefined
    const top = h[0]
    const last = h.pop() as WorkItem
    if (h.length > 0) {
      h[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < h.length && this.less(h[l], h[m])) m = l
        if (r < h.length && this.less(h[r], h[m])) m = r
        if (m === i) break
        ;[h[i], h[m]] = [h[m], h[i]]
        i = m
      }
    }
    return top
  }
}

interface WorkItemQueue {
  readonly length: number
  push(x: WorkItem): void
  shift(): WorkItem | undefined
}

interface WorkItem {
  id: number
  createdAt: number
  /** Time the item joined its current step's queue. */
  enteredStepAt: number
  /** Whether the current visit came via a rework route. */
  isRework: boolean
  reworkCount: number
  /** Handle time still to do after being stopped at a shift-end cut-off. */
  remaining?: number
  /** Changes whenever service starts or stops, so stale events can be ignored. */
  serviceToken: number
  /** When the current service is due to finish. */
  serviceEnd: number
  /** When the current service started. */
  serviceStart: number
  /** Set on children: the item that spawned this one. */
  parent?: WorkItem
  /** Set while this item waits for its children. */
  join?: JoinWait
  /** Set on children: the parent's join this child counts towards (none if it need not wait). */
  parentJoin?: JoinWait
}

interface JoinWait {
  /** Route to carry on along once the join rule is met. */
  route: Route
  /** Children needed before carrying on. */
  needed: number
  done: number
  startedAt: number
}

interface StepState {
  cfg: StepConfig
  /** Undefined for fixed 24/7 staffing. */
  roster: Roster | undefined
  /** Workers currently on shift. */
  capacity: number
  busy: number
  /** All waiting work, or first-pass work only under `rework-first`. */
  firstPass: WorkItemQueue
  /** Rework waiting under `rework-first`; empty otherwise. */
  rework: WorkItemQueue
  /** Work stopped at a shift-end cut-off; served before anything else. */
  resume: WorkItem[]
  /** Items being worked on right now, by id. */
  inService: Map<number, WorkItem>
  cutOffs: number
  arrived: number
  reworkArrived: number
  arrivedAfterWait: number
  completed: number
  waitSum: number
  waitCount: number
  waitSumRework: number
  waitCountRework: number
  busyArea: number
  capacityArea: number
  overrunArea: number
  numberArea: number
  completedAfterWarmup: number
  /** Whole-run totals (not cut by warm-up), used for the timeline. */
  busyAll: number
  capacityAll: number
  waitAll: number
  startedAll: number
}

type Ev =
  | { kind: 'arrival'; source: number }
  | { kind: 'departure'; step: number; item: WorkItem; token: number }
  | { kind: 'cutoff'; step: number; item: WorkItem; token: number }
  | { kind: 'shift'; step: number }
  | { kind: 'return'; item: WorkItem; route: Route }
  | { kind: 'period' }

/**
 * Expected visits per minute to each step (traffic equations), from mean source
 * rates and routing shares. Used to validate the engine and for quick estimates.
 * External waits on routes delay work but do not change these long-run rates.
 * A spawn adds its expected children to their start steps; the parent carries on too.
 */
export function trafficRates(model: NetworkModel, meanInterarrival: Record<string, number>): Record<string, number> {
  assertValid(model)
  const external: Record<string, number> = {}
  for (const s of model.steps) external[s.id] = 0
  for (const src of model.sources) {
    const m = meanInterarrival[src.id]
    if (!(m > 0)) throw new Error(`trafficRates: mean interarrival for "${src.id}" must be > 0`)
    for (const r of src.routes) external[r.to] += (r.share / 100) / m
  }
  let rates = { ...external }
  for (let iter = 0; iter < 100_000; iter++) {
    const next: Record<string, number> = { ...external }
    for (const s of model.steps) {
      for (const r of s.routes) {
        const flow = rates[s.id] * (r.share / 100)
        if (r.to in next) next[r.to] += flow
        for (const c of r.spawn?.children ?? []) if (c.to in next) next[c.to] += flow * meanChildCount(c)
      }
    }
    const delta = Math.max(...model.steps.map((s) => Math.abs(next[s.id] - rates[s.id])))
    rates = next
    if (delta < 1e-14) return rates
  }
  throw new Error('trafficRates: did not converge')
}

export function runNetwork(model: NetworkModel, cfg: NetworkRunConfig): NetworkResult {
  assertValid(model)
  if (!(cfg.duration > 0)) throw new Error('duration must be > 0')
  const warmup = cfg.warmup ?? 0
  if (warmup < 0 || warmup >= cfg.duration) throw new Error('warmup must be in [0, duration)')
  const bucket = cfg.bucketMinutes
  if (bucket !== undefined && !(Number.isFinite(bucket) && bucket > 0)) throw new Error('bucketMinutes must be > 0')

  const weekOffsetAtStart = cfg.startDate === undefined ? 0 : weekOffsetOfDate(cfg.startDate)
  const rng = createRng(cfg.seed)
  const events = new EventQueue<Ev>()
  const stepIndex = new Map(model.steps.map((s, i) => [s.id, i]))
  const steps: StepState[] = model.steps.map((s) => {
    const roster = s.shifts ? compileRoster(s.shifts, weekOffsetAtStart) : undefined
    const newQueue = (): WorkItemQueue => (s.queueOrder === 'oldest-at-step' ? new Fifo<WorkItem>() : new OldestWorkItemHeap())
    return {
      cfg: s,
      roster,
      capacity: roster ? roster.capacityAt(0) : (s.servers as number),
      busy: 0,
      firstPass: newQueue(),
      rework: newQueue(),
      resume: [],
      inService: new Map<number, WorkItem>(),
      cutOffs: 0,
      arrived: 0,
      reworkArrived: 0,
      arrivedAfterWait: 0,
      completed: 0,
      waitSum: 0,
      waitCount: 0,
      waitSumRework: 0,
      waitCountRework: 0,
      busyArea: 0,
      capacityArea: 0,
      overrunArea: 0,
      numberArea: 0,
      completedAfterWarmup: 0,
      busyAll: 0,
      capacityAll: 0,
      waitAll: 0,
      startedAll: 0,
    }
  })
  const exited: Record<string, number> = {}
  for (const e of model.exits) exited[e] = 0

  let now = 0
  let lastT = 0
  let nextId = 0
  let arrived = 0
  let timeInNetworkSum = 0
  let reworkSum = 0
  let exitedAfterWarmup = 0
  let waitingExternally = 0
  const arrivedBySource = model.sources.map(() => 0)
  // Spawn and join.
  const hasSpawn = model.steps.some((s) => s.routes.some((r) => r.spawn !== undefined))
  let spawned = 0
  let childrenExitedTotal = 0
  const childrenExited: Record<string, number> = Object.fromEntries(model.exits.map((e) => [e, 0]))
  let joined = 0
  let waitingForChildren = 0
  let joinWaitSum = 0
  let joinWaitCount = 0
  let finishedAfterJoin = 0
  let childTimeSum = 0
  let childTimeCount = 0

  // Timeline: at each period boundary, record the change in the running totals.
  const timeline: NetworkTimeline | undefined = bucket === undefined ? undefined : {
    bucketMinutes: bucket,
    periodEnd: [],
    arrivedBySource: Object.fromEntries(model.sources.map((s) => [s.id, []])),
    exited: Object.fromEntries(model.exits.map((e) => [e, []])),
    openAtEnd: [],
    waitingExternallyAtEnd: [],
    steps: Object.fromEntries(model.steps.map((s) => [s.id, {
      arrived: [], completed: [], waitingAtEnd: [], inServiceAtEnd: [],
      busyMinutes: [], rosteredMinutes: [], waitMinutes: [], started: [],
    }])),
    ...(hasSpawn ? { children: { spawned: [], exited: [], waitingForChildrenAtEnd: [] } } : {}),
  }
  const prevChildren = { spawned: 0, exited: 0 }
  const prevSource = model.sources.map(() => 0)
  const prevExit: Record<string, number> = Object.fromEntries(model.exits.map((e) => [e, 0]))
  const prevStep = model.steps.map(() => ({ arrived: 0, completed: 0, busy: 0, capacity: 0, wait: 0, started: 0 }))
  const closePeriod = (t: number): void => {
    const tl = timeline as NetworkTimeline
    tl.periodEnd.push(t)
    model.sources.forEach((src, i) => {
      tl.arrivedBySource[src.id].push(arrivedBySource[i] - prevSource[i])
      prevSource[i] = arrivedBySource[i]
    })
    for (const e of model.exits) {
      tl.exited[e].push(exited[e] - prevExit[e])
      prevExit[e] = exited[e]
    }
    let open = waitingExternally + waitingForChildren
    if (tl.children) {
      tl.children.spawned.push(spawned - prevChildren.spawned)
      tl.children.exited.push(childrenExitedTotal - prevChildren.exited)
      tl.children.waitingForChildrenAtEnd.push(waitingForChildren)
      prevChildren.spawned = spawned
      prevChildren.exited = childrenExitedTotal
    }
    steps.forEach((s, i) => {
      const out = tl.steps[s.cfg.id]
      const prev = prevStep[i]
      const waiting = s.firstPass.length + s.rework.length + s.resume.length
      open += waiting + s.busy
      out.arrived.push(s.arrived - prev.arrived)
      out.completed.push(s.completed - prev.completed)
      out.waitingAtEnd.push(waiting)
      out.inServiceAtEnd.push(s.busy)
      out.busyMinutes.push(s.busyAll - prev.busy)
      out.rosteredMinutes.push(s.capacityAll - prev.capacity)
      out.waitMinutes.push(s.waitAll - prev.wait)
      out.started.push(s.startedAll - prev.started)
      prevStep[i] = { arrived: s.arrived, completed: s.completed, busy: s.busyAll, capacity: s.capacityAll, wait: s.waitAll, started: s.startedAll }
    })
    tl.openAtEnd.push(open)
    tl.waitingExternallyAtEnd.push(waitingExternally)
  }

  const advance = (t: number): void => {
    if (bucket !== undefined && t > lastT) {
      const dtAll = t - lastT
      for (const s of steps) {
        s.busyAll += s.busy * dtAll
        s.capacityAll += s.capacity * dtAll
      }
    }
    const from = Math.max(lastT, warmup)
    const to = Math.max(t, warmup)
    if (to > from) {
      const dt = to - from
      for (const s of steps) {
        const onRoster = Math.min(s.busy, s.capacity)
        s.busyArea += onRoster * dt
        s.overrunArea += (s.busy - onRoster) * dt
        s.capacityArea += s.capacity * dt
        s.numberArea += (s.busy + s.firstPass.length + s.rework.length + s.resume.length) * dt
      }
    }
    lastT = t
  }

  const startService = (si: number, item: WorkItem): void => {
    const s = steps[si]
    s.busy++
    const resumed = item.remaining !== undefined
    // Wait is measured up to the first start; time parked after a cut-off is not counted.
    if (!resumed) {
      s.waitAll += now - item.enteredStepAt
      s.startedAll++
      if (now >= warmup) {
        const wait = now - item.enteredStepAt
        s.waitSum += wait
        s.waitCount++
        if (item.isRework) {
          s.waitSumRework += wait
          s.waitCountRework++
        }
      }
    }
    // A resumed item uses its remaining time and draws no random number.
    const duration = item.remaining ?? s.cfg.service(rng)
    item.remaining = undefined
    item.serviceToken++
    item.serviceStart = now
    item.serviceEnd = now + duration
    s.inService.set(item.id, item)
    events.schedule(item.serviceEnd, { kind: 'departure', step: si, item, token: item.serviceToken })
  }

  const nextInQueue = (s: StepState): WorkItem | undefined => {
    if (s.resume.length > 0) return s.resume.shift()
    if (s.cfg.queueOrder === 'rework-first') return s.rework.shift() ?? s.firstPass.shift()
    // oldest-first / oldest-at-step: a single queue is kept in `firstPass`.
    return s.firstPass.shift()
  }

  const send = (item: WorkItem, route: Route): void => {
    if (route.spawn !== undefined) spawnChildren(item, route, route.spawn)
    else proceed(item, route)
  }

  /** Moves an item along a route: through its external wait, if any, then on. */
  const proceed = (item: WorkItem, route: Route): void => {
    if (route.wait !== undefined) {
      waitingExternally++
      events.schedule(now + route.wait(rng), { kind: 'return', item, route })
      return
    }
    enter(item, route, false)
  }

  // Each child spec is sent along a route of its own (start step or exit, optional wait).
  const childRoutes = new Map<ChildSpec, Route>()
  const childRoute = (c: ChildSpec): Route => {
    let r = childRoutes.get(c)
    if (r === undefined) {
      r = { to: c.to, share: 100, ...(c.wait !== undefined ? { wait: c.wait } : {}) }
      childRoutes.set(c, r)
    }
    return r
  }

  const drawCount = (c: ChildSpec): number => {
    const count = c.count ?? 1
    if (typeof count === 'number') return count
    // One uniform draw, like route picking.
    const u = rng.next() * 100
    let acc = 0
    for (const x of count) {
      acc += x.share
      if (u < acc) return x.count
    }
    for (let i = count.length - 1; i >= 0; i--) if (count[i].share > 0) return count[i].count
    return count[count.length - 1].count
  }

  const spawnChildren = (parent: WorkItem, route: Route, sp: SpawnConfig): void => {
    // Draw every count first, so the join is set up before any child can finish.
    const counts = sp.children.map(drawCount)
    const total = counts.reduce((a, b) => a + b, 0)
    const rule = sp.join ?? 'all'
    const needed = rule === 'all' ? total : rule === 'any' ? Math.min(1, total) : Math.min(rule.atLeast, total)
    if (needed === 0) {
      // No children this time (every count drew 0): carry on straight away.
      proceed(parent, route)
      return
    }
    const join: JoinWait = { route, needed, done: 0, startedAt: now }
    parent.join = join
    waitingForChildren++
    startChildren(parent, join, sp, counts)
  }

  const startChildren = (parent: WorkItem, join: JoinWait, sp: SpawnConfig, counts: number[]): void => {
    sp.children.forEach((c, i) => {
      for (let k = 0; k < counts[i]; k++) {
        spawned++
        const child: WorkItem = {
          id: nextId++, createdAt: now, enteredStepAt: now, isRework: false, reworkCount: 0,
          serviceToken: 0, serviceEnd: 0, serviceStart: 0, parent, parentJoin: join,
        }
        proceed(child, childRoute(c))
      }
    })
  }

  const leave = (item: WorkItem, exit: string): void => {
    const parent = item.parent
    if (parent === undefined) {
      exited[exit]++
      if (now >= warmup) {
        timeInNetworkSum += now - item.createdAt
        reworkSum += item.reworkCount
        exitedAfterWarmup++
      }
      return
    }
    childrenExited[exit]++
    childrenExitedTotal++
    if (now >= warmup) {
      childTimeSum += now - item.createdAt
      childTimeCount++
    }
    // Only the join this child was started for counts; the parent may have moved on.
    const join = parent.join
    if (join === undefined || join !== item.parentJoin) {
      finishedAfterJoin++
      return
    }
    if (++join.done >= join.needed) {
      parent.join = undefined
      waitingForChildren--
      joined++
      if (now >= warmup) {
        joinWaitSum += now - join.startedAt
        joinWaitCount++
      }
      proceed(parent, join.route)
    }
  }

  const enter = (item: WorkItem, route: Route, afterWait: boolean): void => {
    const si = stepIndex.get(route.to)
    if (si === undefined) {
      leave(item, route.to)
      return
    }
    const s = steps[si]
    item.enteredStepAt = now
    item.isRework = route.rework === true
    if (item.isRework) {
      item.reworkCount++
      s.reworkArrived++
    }
    if (afterWait) s.arrivedAfterWait++
    s.arrived++
    if (s.busy < s.capacity) startService(si, item)
    else if (item.isRework && s.cfg.queueOrder === 'rework-first') s.rework.push(item)
    else s.firstPass.push(item)
  }

  model.sources.forEach((src, i) => events.schedule(src.interarrival(rng), { kind: 'arrival', source: i }))
  // Shift changes draw no random numbers, so adding a roster never disturbs the arrival
  // and handle-time streams of an otherwise identical model.
  steps.forEach((s, i) => {
    const t = s.roster?.nextChangeAfter(0) ?? Infinity
    if (t < Infinity) events.schedule(t, { kind: 'shift', step: i })
  })
  // Period boundaries draw no random numbers either, so asking for a timeline never
  // changes what happens in the run.
  if (bucket !== undefined) events.schedule(bucket, { kind: 'period' })

  while (events.size > 0) {
    if ((events.peekTime() as number) > cfg.duration) break
    const ev = events.pop()!
    advance(ev.time)
    now = ev.time
    const p = ev.payload
    if (p.kind === 'arrival') {
      const src = model.sources[p.source]
      arrived++
      arrivedBySource[p.source]++
      const item: WorkItem = { id: nextId++, createdAt: now, enteredStepAt: now, isRework: false, reworkCount: 0, serviceToken: 0, serviceEnd: 0, serviceStart: 0 }
      send(item, pickRoute(src.routes, rng))
      events.schedule(now + src.interarrival(rng), { kind: 'arrival', source: p.source })
    } else if (p.kind === 'departure') {
      if (p.token !== p.item.serviceToken) continue // stopped at a cut-off earlier
      const s = steps[p.step]
      s.inService.delete(p.item.id)
      s.busy--
      s.completed++
      if (now >= warmup) s.completedAfterWarmup++
      if (s.busy < s.capacity) {
        const next = nextInQueue(s)
        if (next) startService(p.step, next)
      }
      send(p.item, pickRoute(s.cfg.routes, rng))
    } else if (p.kind === 'cutoff') {
      const s = steps[p.step]
      // Only stop work if someone is still over the roster and this item is still in hand.
      if (p.token === p.item.serviceToken && s.busy > s.capacity) {
        s.inService.delete(p.item.id)
        s.busy--
        s.cutOffs++
        p.item.remaining = p.item.serviceEnd - now
        p.item.enteredStepAt = now
        p.item.serviceToken++
        s.resume.push(p.item)
      }
    } else if (p.kind === 'return') {
      waitingExternally--
      enter(p.item, p.route, true)
    } else if (p.kind === 'period') {
      closePeriod(now)
      // Multiply rather than add, so boundaries never drift with rounding.
      events.schedule(((timeline as NetworkTimeline).periodEnd.length + 1) * (bucket as number), { kind: 'period' })
    } else {
      const s = steps[p.step]
      const roster = s.roster as Roster
      s.capacity = roster.capacityAt(now)
      // Workers going off shift: any item that cannot finish within the cut-off is
      // stopped at the cut-off. Which items the leavers hold is not modelled, so the
      // longest-held items (oldest start, then lowest id) are taken as theirs.
      const over = s.busy - s.capacity
      if (over > 0) {
        const cutoff = s.cfg.shiftEndCutoffMinutes ?? DEFAULT_SHIFT_END_CUTOFF_MINUTES
        const held = [...s.inService.values()]
          .sort((a, b) => a.serviceStart - b.serviceStart || a.id - b.id)
          .slice(0, over)
        for (const item of held) {
          if (item.serviceEnd > now + cutoff) {
            events.schedule(now + cutoff, { kind: 'cutoff', step: p.step, item, token: item.serviceToken })
          }
        }
      }
      // Workers coming on shift pick up waiting work. Workers going off shift finish
      // their current item; no new work starts while busy >= capacity.
      while (s.busy < s.capacity) {
        const next = nextInQueue(s)
        if (!next) break
        startService(p.step, next)
      }
      events.schedule(roster.nextChangeAfter(now), { kind: 'shift', step: p.step })
    }
  }
  advance(cfg.duration)
  if (timeline && (timeline.periodEnd.length === 0 || timeline.periodEnd[timeline.periodEnd.length - 1] < cfg.duration)) {
    closePeriod(cfg.duration)
  }

  const observed = cfg.duration - warmup
  const stepResults: Record<string, StepResult> = {}
  let wip = 0
  for (const s of steps) {
    const waiting = s.firstPass.length + s.rework.length + s.resume.length
    wip += waiting + s.busy
    const firstPassCount = s.waitCount - s.waitCountRework
    stepResults[s.cfg.id] = {
      arrived: s.arrived,
      reworkArrived: s.reworkArrived,
      arrivedAfterWait: s.arrivedAfterWait,
      completed: s.completed,
      waitingAtEnd: waiting,
      inServiceAtEnd: s.busy,
      meanWait: s.waitCount ? s.waitSum / s.waitCount : 0,
      meanWaitRework: s.waitCountRework ? s.waitSumRework / s.waitCountRework : NaN,
      meanWaitFirstPass: firstPassCount ? (s.waitSum - s.waitSumRework) / firstPassCount : NaN,
      utilisation: s.capacityArea > 0 ? s.busyArea / s.capacityArea : 0,
      rosteredMinutes: s.capacityArea,
      overrunMinutes: s.overrunArea,
      cutOffs: s.cutOffs,
      meanNumberInSystem: s.numberArea / observed,
      throughput: s.completedAfterWarmup / observed,
    }
  }

  const spawn: SpawnResult | undefined = hasSpawn ? {
    spawned,
    childrenExited,
    childrenOpenAtEnd: spawned - childrenExitedTotal,
    joined,
    parentsWaitingAtEnd: waitingForChildren,
    meanJoinWait: joinWaitCount ? joinWaitSum / joinWaitCount : NaN,
    finishedAfterJoin,
    meanChildTime: childTimeCount ? childTimeSum / childTimeCount : NaN,
  } : undefined

  return {
    arrived,
    exited,
    workInProgressAtEnd: wip + waitingExternally + waitingForChildren,
    waitingExternallyAtEnd: waitingExternally,
    meanTimeInNetwork: exitedAfterWarmup ? timeInNetworkSum / exitedAfterWarmup : 0,
    meanReworkPerItem: exitedAfterWarmup ? reworkSum / exitedAfterWarmup : 0,
    steps: stepResults,
    ...(timeline ? { timeline } : {}),
    ...(spawn ? { spawn } : {}),
  }
}
