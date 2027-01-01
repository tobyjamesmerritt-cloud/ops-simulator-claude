/**
 * Multi-step work network: sources feed steps, steps route finished work onward by
 * percentage (e.g. IGO / NIGO / escalate), back to an earlier step as rework, or to
 * a named exit. Each step has c identical workers and an implicit queue. A route may
 * carry an external wait (e.g. waiting for customer documents) that uses no staff,
 * and that wait may be a chase loop: wait, chase, wait again, then give up and move on.
 * A route may also spawn child work items that the item waits for before carrying on
 * (join). Open work can make failure demand: status contacts from outside parties.
 * Steps can share a team of workers, who take the next item from any of them (`TeamConfig`).
 * Work items can be of several types, each with its own times, waits and routes.
 * A route can end the item that takes it and create a new one in its place (`Route.turnsInto`).
 * Every outside wait can say who it is waiting on, and results split each item's time into
 * touch time and waiting by party (`TimeSplit`).
 * A step can limit how much new work it takes in a day or week; work over the limit is
 * taken anyway, held before the step, or diverted elsewhere at a cost (`IntakeLimit`).
 * A step can send work away when it is closed, or once it has waited too long (`SendAway`).
 * Staffing, handle times, arrivals and limits can change partway through a run (`ModelChange`).
 *
 * Time unit: minutes. Pure TypeScript; no UI or browser imports.
 */
import { EventQueue } from './event-queue'
import { createRng, type Rng } from './rng'
import type { Sampler } from './distributions'
import { compileArrivalPattern, validateArrivalPattern, type ArrivalPattern } from './arrival-pattern'
import { compileRoster, MINUTES_PER_DAY, MINUTES_PER_WEEK, validateShifts, weekOffsetOfDate, type Roster, type ShiftTemplate } from './calendar'
import {
  DEFAULT_SHRINKAGE, LOW_SHRINKAGE_WARNING_PERCENT, NO_SHRINKAGE, PresenceTracker, binomial, shrinkageTotals, validateShrinkage,
  type Shrinkage,
} from './shrinkage'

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
   * The external wait for some work types, instead of `wait` (see `NetworkModel.workTypes`).
   * A type not listed uses `wait`, or does not wait when there is none. Only on a step's
   * shared routes: a type with routes of its own sets `wait` on those.
   */
  waitByType?: Record<string, Sampler>
  /** Who the external wait is waiting on, and for what. Needs `wait` or `waitByType`. */
  waitingOn?: WaitLabel
  /**
   * Turns the external wait into a chase loop (see `ChaseLoop`). Needs `wait`, which
   * is reused for every round. `to` is where the item goes once the outside party responds.
   */
  chase?: ChaseLoop
  /**
   * Spawn and join: an item taking this route first starts child work items, waits
   * (using no staff) until the join rule is met, then carries on along the route.
   * Only on step routes.
   */
  spawn?: SpawnConfig
  /**
   * An item taking this route ends here, and a new item takes its place: the new one goes along
   * the route, with its external wait and children, if any. Its type is drawn from these shares,
   * which total exactly 100. It has an age of its own and is new to every limit on new work. It
   * carries on the counts of rework and status contacts per item, and remembers when the first
   * item of its chain was created (`WorkTypeResult.meanTimeFromStart`).
   *
   * One item ends for each one created, so open work and exits add up as if it were one item. If
   * the item was a child, the new one is that child from then on. Only on step routes that are not rework.
   */
  turnsInto?: WorkTypeShare[]
}

/**
 * Who a wait is waiting on. The names come from the model; the engine has none of its own.
 * Waits with the same party and reason are reported together.
 */
export interface WaitLabel {
  party: string
  /** Why the work is waiting, e.g. "documents". */
  reason?: string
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
  /** Who the `wait` is waiting on, as on a route. */
  waitingOn?: WaitLabel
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

/**
 * A chase loop: the item waits on an outside party (e.g. a customer sending documents).
 * Each round is one external wait (the route's `wait`). At the end of a round the
 * party has responded with probability `responsePercent`; if so the item goes to the
 * route's `to` step. If not, and rounds remain, a worker at step `by` makes a chase
 * contact (`contact` handle time, shared with that step's other work and reported as
 * failure demand) and the next round starts. After the last round without a response
 * the item moves on to `giveUpTo` (a step or an exit) without what it was waiting for.
 *
 * `attempts` counts the rounds, including the original request, so chase contacts per
 * item are at most `attempts - 1`, and the share moved on unanswered is
 * (1 - responsePercent/100) ^ attempts.
 */
export interface ChaseLoop {
  /** Step whose workers make the chase contacts (the current owner of the work). */
  by: string
  /** Handle time of one chase contact (minutes). */
  contact: Sampler
  /** Chance (%) that the outside party responds in each round, 0 to 100. */
  responsePercent: number
  /** Rounds of waiting, including the original request. Whole number, 1 or more. */
  attempts: number
  /** Step or exit an item goes to when every round ends without a response. */
  giveUpTo: string
}

/**
 * A source creates work items. Give exactly one of:
 * - `interarrival`: samples the time between arrivals (minutes), the same all the time;
 * - `pattern`: an average per day shaped by weekly, monthly and hourly weights
 *   (see arrival-pattern.ts). Random (Poisson) arrivals within each hour.
 */
export interface SourceConfig {
  id: string
  interarrival?: Sampler
  pattern?: ArrivalPattern
  /**
   * The work types this source creates, with percentage shares that total exactly 100.
   * Needed when the model has more than one work type; with one, every item is that type.
   */
  mix?: WorkTypeShare[]
  routes: Route[]
}

/** "This share of new work items is of this type." */
export interface WorkTypeShare {
  /** An id from `NetworkModel.workTypes`. */
  type: string
  /** Percentage of the items the source creates. */
  share: number
}

/** What one work type does differently at a step. Anything left out uses the step's shared value. */
export interface StepTypeOverride {
  /** Handle time for this type, instead of the step's `service`. */
  service?: Sampler
  /**
   * All the routes for this type, instead of the step's `routes`. Shares total exactly 100.
   * When only the waits differ, use `Route.waitByType` and keep the shared routes.
   */
  routes?: Route[]
  /** What is sent away for this type, instead of the step's `sendAway`. `null`: this type is never sent away. */
  sendAway?: SendAway | null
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
 * Staffing is a fixed number of workers (`servers`, on duty 24/7), a weekly roster of
 * `shifts`, or `unlimited`. Give exactly one.
 *
 * When a shift ends, a worker may keep going on the item in hand for up to
 * `shiftEndCutoffMinutes` (default 15); that extra time is reported as `overrunMinutes`.
 * If the item is still not done at the cut-off, work stops. The unfinished item keeps
 * its remaining handle time and goes ahead of the queue: the first free worker resumes
 * it. Use `Infinity` to always finish the item in hand.
 */
export const DEFAULT_SHIFT_END_CUTOFF_MINUTES = 15

/**
 * What happens to new work that reaches a step whose limit is used up:
 * - `accept`: the step takes it anyway, counted in `overLimit`.
 * - `hold`: it waits, before the step, until the limit allows it in.
 * - `divert`: it goes to `divertTo` instead and never enters the step.
 */
export type WhenFull = 'accept' | 'hold' | 'divert'

export const WHEN_FULL: readonly WhenFull[] = ['accept', 'hold', 'divert']

/**
 * A limit on the new work a step takes in each working day or week.
 *
 * New work is an item's first arrival at the step. Work that comes back (rework, a wait,
 * a chase loop, a return after being diverted), starting inventory at the step, chase contacts and status contacts
 * are not new: the step always takes them and they do not use up the limit.
 *
 * Work arriving while nobody is rostered counts toward the next time somebody is, so a
 * weekend's work counts toward Monday. The limit is for the step as a whole. `count` is
 * a plain number so that a limit per worker can later be worked out elsewhere.
 */
export interface IntakeLimit {
  /** New items taken per period (whole number, 1 or more). */
  count: number
  /** A day, or a week that starts on Monday. */
  per: 'day' | 'week'
  /**
   * Minutes after midnight at which each day (and the week, on its Monday) starts. Default 0.
   * Use the start of the shift when it runs past midnight, so that one shift is one day.
   */
  dayStart?: number
  whenFull: WhenFull
  /** Step or exit that diverted work goes to. Only, and always, with `divert`. */
  divertTo?: string
  /** Cost of each diverted item, in any currency. Default 0. */
  costPerItem?: number
}

/** A time of the week in which a step is open: a shift without people. */
export type OpenWindow = Omit<ShiftTemplate, 'headcount'>

/**
 * Work that a step gives up on, so that somebody else does it (or nobody): what arrives while
 * the step is closed, and what has waited in its queue too long. Give one of the two, or both.
 *
 * - `openHours`: the times the step takes work. An item arriving at any other time is sent
 *   away at once and never enters the step, so an intake limit does not count it. Every moment
 *   is inside these hours or outside them, never both. They are apart from `shifts`: work that
 *   is in the queue at closing time stays there, unless `afterWait` moves it.
 * - `afterWait`: how long an item waits in the queue (minutes) before it leaves, drawn for each
 *   visit; `Infinity` means it never leaves. A worker who comes free at that very moment takes
 *   the item. Work that somebody has started never leaves, also when it was stopped at a shift end.
 *
 * Applies to every arrival at the step, rework included, and to starting inventory in its queue.
 * Chase contacts and status contacts are exempt. Work held by an intake limit was accepted when it
 * arrived: it is let in when the limit allows, whatever the opening hours, and its wait in the
 * queue counts from then.
 */
export interface SendAway {
  openHours?: readonly OpenWindow[]
  afterWait?: Sampler
  /**
   * Where the work goes, with shares totalling 100. A route may be rework and may have an outside
   * wait, which must be more than 0. Without a wait it may not lead straight back to the step.
   */
  routes: Route[]
  /** Cost of each item sent away, in any currency. Default 0. */
  costPerItem?: number
}

/**
 * Workers shared by several steps (`StepConfig.team`). Whoever is free takes the next item
 * from any of those steps: first work stopped at a shift end, then by `priority`, then the item
 * that was created first, among the items next in line at each step under its own `queueOrder`.
 * A worker finishes the item in hand before taking another.
 *
 * A team with several steps chooses once everything due at the same moment has happened, so an
 * item that moves on to the team's next step is weighed against the rest.
 *
 * Staffing is `servers` or `shifts`, exactly as for a step.
 */
export interface TeamConfig {
  id: string
  servers?: number
  shifts?: ShiftTemplate[]
  /**
   * Ids of steps whose work goes first, the most urgent first. Steps left out come after
   * them, together. Default: no step goes first, so the oldest item does.
   */
  priority?: string[]
  /** Keeps part of the team for some of its steps. Default: everyone does every step. */
  split?: TeamSplit
  /** As for a step. */
  shiftEndCutoffMinutes?: number
  /** Default: the model's `defaultShrinkage`. */
  shrinkage?: Shrinkage
}

/**
 * Splits a team in two: a share of the people on duty does `steps`, and the rest does the
 * team's other steps. Nobody helps out on the other side, even with nothing to do.
 *
 * The share is of the people available at that moment, to the nearest whole person (half
 * rounds up), so with few people a small share can be nobody. When it changes, a person
 * finishes the item in hand before changing sides. Until then the other side is short. At the
 * end of a shift, a side hands on only what it has in hand beyond its own people.
 */
export interface TeamSplit {
  /** Steps of this team, at least one but not all of them. */
  steps: string[]
  /**
   * The share (0 to 100) by weekday, Monday first, and by time of day. Each day has the same
   * number of equal slots, each a whole number of minutes: 24 for hours, 48 for half hours.
   */
  percent: number[][]
}

export interface StepConfig {
  id: string
  /** Id of the team in `NetworkModel.teams` that does this step, instead of workers of its own. */
  team?: string
  /** Number of workers on duty around the clock. */
  servers?: number
  /**
   * No limit on workers, so nothing ever queues: the step only takes time. For work done by
   * others whose staffing is not modelled. Instead of `servers` or `shifts`; has no shrinkage.
   */
  unlimited?: boolean
  /** Who does the work of an `unlimited` step. Its time counts as waiting on them. */
  doneBy?: WaitLabel
  /** Weekly roster; capacity at any moment is the sum of headcounts on shift. */
  shifts?: ShiftTemplate[]
  /** Longest a worker keeps working past shift end (minutes). Default 15; `Infinity` = no limit. */
  shiftEndCutoffMinutes?: number
  /** Samples handle time (minutes). */
  service: Sampler
  routes: Route[]
  /** Work types that differ from `service` or `routes` at this step, by work type id. */
  byType?: Record<string, StepTypeOverride>
  queueOrder?: QueueOrder
  /** Paid time not available for work. Default: the model's `defaultShrinkage`. */
  shrinkage?: Shrinkage
  /** Limit on new work. Default: none. */
  intakeLimit?: IntakeLimit
  /** Work sent away when the step is closed or the wait is too long. Default: none. */
  sendAway?: SendAway
}

/**
 * Work already open when the run starts (PRD §3 "starting state"), by step and age.
 * Without it every run starts with an empty shop, which understates backlog and waits
 * for as long as the shop takes to fill up.
 *
 * - Without `waitRemaining`, the items are waiting in the step's queue at time 0 (free
 *   workers start on them straight away). They are counted in the step's
 *   `startingQueue`, not in `arrived`.
 * - With `waitRemaining`, the items are in an external wait at time 0 (e.g. waiting for
 *   a vendor). When the wait ends they arrive at the step like any work coming back
 *   from a wait (counted in `arrived` and `arrivedAfterWait`).
 *
 * Each item then follows the step's routes as normal and draws a full handle time.
 */
export interface StartingInventory {
  /** Step the items are open at. */
  at: string
  /** Number of open items at time 0 (whole number, 0 or more). */
  count: number
  /** Work type of these items. Needed when the model has more than one. */
  type?: string
  /** Minutes since each item was created, as at time 0. Default: 0. Sets queue order. */
  age?: Sampler
  /** Minutes left of an external wait at time 0, after which the item joins `at`. */
  waitRemaining?: Sampler
}

/**
 * Failure demand: outside parties (customers, brokers) contacting you about work that
 * is still open, e.g. "where is my claim?" calls. Each open work item makes contacts at
 * random (a Poisson process) at `perItemPerMinute`. Once the item has gone
 * `escalateAfterMinutes` without an update, the rate is multiplied by `escalationFactor`.
 *
 * Which items make contacts: items created by sources and starting inventory, from
 * the moment they are open until they reach an exit, wherever they are (queue, service,
 * external wait, chase loop, waiting for children). Children do not make contacts of
 * their own: they are part of their parent's work.
 *
 * An update is the item's creation (time 0 for starting inventory) or a worker
 * finishing a touch on it, or on one of its children, at any step, including a chase
 * contact. Each contact is
 * handled by a worker at step `handledBy`, in that step's queue (ordered by the age of
 * the item it is about), takes `contact` minutes, and then ends. Contacts are not work
 * items: they never route on or exit, make no contacts of their own, and do not count
 * as an update. Outbound chase contacts (`ChaseLoop`) are reported separately.
 */
export interface FailureDemand {
  /** Contacts per open item per minute, before any escalation. */
  perItemPerMinute: number
  /** Minutes without an update after which the rate escalates. Default: never. */
  escalateAfterMinutes?: number
  /** Rate multiplier once escalated. Default 1. */
  escalationFactor?: number
  /** Step whose workers handle the contacts. */
  handledBy: string
  /** Handle time of one contact (minutes). */
  contact: Sampler
}

/** New staffing for a step with workers of its own, or for a team. Give `servers` or `shifts`, as for a step. */
export interface StaffingChange {
  servers?: number
  shifts?: ShiftTemplate[]
}

export interface StepChange extends StaffingChange {
  /** Handle time for every type without one of its own in the model (`StepConfig.byType`). */
  service?: Sampler
  /** Handle time by work type id, in place of what the type had here. */
  serviceByType?: Record<string, Sampler>
  /**
   * New `IntakeLimit.count`; `Infinity` lifts the limit. Only for a step that has a limit from the start,
   * because that is when the step begins to record which items are new to it.
   */
  intakeCount?: number
}

/**
 * What is different from a moment in the run on. Anything left out stays as it was, and everything
 * before that moment is exactly as in a run of the same seed without the change.
 *
 * It applies after everything else due at that moment. An item in hand keeps its handle time.
 * Where there are fewer workers, those who leave stop as at the end of a shift. Who is absent or off
 * work is drawn afresh for workers that change. Held work that the new limit has room for is let in as
 * soon as somebody is at work. The next arrival from a changed source is drawn afresh from that moment.
 */
export interface ModelChange {
  /** Minutes from the start of the run, more than 0. Each change has a moment of its own. */
  at: number
  /** By source id: how work arrives. Give `interarrival` or `pattern`, as for a source. */
  sources?: Record<string, Pick<SourceConfig, 'interarrival' | 'pattern'>>
  /** By team id. */
  teams?: Record<string, StaffingChange>
  /** By step id. */
  steps?: Record<string, StepChange>
}

export interface NetworkModel {
  /** Changes partway through the run. `trafficRates` and the staffing search do not count them. Default: none. */
  changes?: ModelChange[]
  sources: SourceConfig[]
  steps: StepConfig[]
  /** Workers shared by several steps. Default: every step has its own. */
  teams?: TeamConfig[]
  /** Named end points, e.g. "closed", "siu-referral". */
  exits: string[]
  /**
   * The party that time in the model's own queues is waiting on. Outside waits may name it
   * too. Default: that time is reported without a party.
   */
  ownParty?: string
  /**
   * Ids of the kinds of work, when they behave differently. Each source gives a new item
   * its type (`SourceConfig.mix`), which it keeps until it exits or turns into a new item
   * (`Route.turnsInto`); children take their parent's type. A type uses a step's shared values except where `StepConfig.byType` or
   * `Route.waitByType` says otherwise. All types share the step's queue and workers.
   * Default: all work is of one kind.
   */
  workTypes?: string[]
  /**
   * Shrinkage for steps without their own. Default: `DEFAULT_SHRINKAGE` (about 21%).
   * Shrinkage is never zero unless set to `NO_SHRINKAGE` on purpose.
   */
  defaultShrinkage?: Shrinkage
  /** Work already open at time 0. Default: none (the run starts empty). */
  startingInventory?: StartingInventory[]
  /** Status contacts about open work (failure demand). Off when absent. */
  failureDemand?: FailureDemand
}

/** The shrinkage that applies to a step's own workers, or to a team. */
export function effectiveShrinkage(model: NetworkModel, step: Pick<StepConfig, 'shrinkage'>): Shrinkage {
  return step.shrinkage ?? model.defaultShrinkage ?? DEFAULT_SHRINKAGE
}

/** The handle time and routes one kind of work gets at a step, with every `byType` choice applied. */
export interface StepBehaviour {
  service: Sampler
  routes: Route[]
  sendAway?: SendAway
}

/** Own properties only, so an id such as "constructor" never finds something built in. */
function ownValue<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record !== undefined && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
}

/** How a step treats a work type. Without a type: the step's shared values. */
export function stepBehaviour(step: StepConfig, type?: string): StepBehaviour {
  if (type === undefined) return { service: step.service, routes: step.routes, sendAway: step.sendAway }
  const own = ownValue(step.byType, type)
  return {
    service: own?.service ?? step.service,
    routes: own?.routes ?? step.routes.map((r) => {
      const wait = ownValue(r.waitByType, type)
      return wait === undefined ? r : { ...r, wait }
    }),
    sendAway: own?.sendAway === undefined ? step.sendAway : own.sendAway ?? undefined,
  }
}

/** The model's work types, or one unnamed type when it has none. */
function workTypesOf(model: NetworkModel): (string | undefined)[] {
  return model.workTypes ?? [undefined]
}

/** A source's mix. Without one, everything is of the model's only type. */
function mixOf(model: NetworkModel, source: SourceConfig): { type: string | undefined; share: number }[] {
  return source.mix ?? [{ type: model.workTypes?.[0], share: 100 }]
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

/**
 * One step's results per period. Arrays have one entry per period.
 *
 * For a step done by a shared team, `rosteredMinutes` and `availableMinutes` are the whole
 * team's. `workableMinutes` leaves out the time the team spent on its other steps, so it is
 * the time that was, or could have been, spent on this one. With a `split` it also leaves out
 * the people kept for the other side.
 */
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
  /** Worker-minutes available for work in the period: rostered minus shrinkage. */
  availableMinutes: number[]
  /**
   * Worker-minutes that were worked or could have been: available time plus time spent
   * finishing items after the worker was due off (break, absence or end of shift).
   */
  workableMinutes: number[]
  /** Full handle time of the items first started in the period (`started`), even if they finish later. */
  handleMinutes: number[]
  /** Total queue wait (minutes) of items whose service started in the period. */
  waitMinutes: number[]
  /** Number of items whose service started in the period. */
  started: number[]
  /** Items held before the step at the end of the period. Only for a step whose limit holds work. */
  heldAtEnd?: number[]
  /** Items that left the queue in the period after waiting too long. Only for a step with `afterWait`. */
  leftAfterWait?: number[]
  /** Of which starting inventory that had been in the queue since time 0, and so was never in `arrived`. */
  leftFromStart?: number[]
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
  /** Items open at the end of the period: waiting, held, in service or in an external wait. */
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

/**
 * One step, after the run. For a step done by a shared team, the figures about paid time
 * (`rosteredMinutes`, `availableMinutes`, `absenceMinutes`, `offWorkMinutes`) are the whole
 * team's, and `utilisation` is the part of the team's time that went to this step, so the
 * steps of a team add up to the team's own `utilisation` in `NetworkResult.teams`.
 */
export interface StepResult {
  /** Items the step took in (first pass + rework), whole run. Not work held before it or diverted. */
  arrived: number
  /** Of which arrived via a rework route. */
  reworkArrived: number
  /** Of which arrived after an external wait on the route. */
  arrivedAfterWait: number
  completed: number
  /**
   * Items that left through an exit and were last worked on here, whole run. Children, contacts
   * and items that turned into others are not counted. An item that took the place of another and
   * then left without more work counts where the first was finished. One no step worked on counts nowhere.
   */
  closed: number
  waitingAtEnd: number
  inServiceAtEnd: number
  /** Mean wait in queue (minutes), services started after warm-up. */
  meanWait: number
  /** Mean wait for rework items only; NaN if none. */
  meanWaitRework: number
  /** Mean wait for first-pass items only; NaN if none. */
  meanWaitFirstPass: number
  /**
   * Busy rostered worker-minutes / worker-minutes that could be worked, after warm-up (0 if
   * there were none). A worker due off (break or absence) finishes the item in hand first;
   * those minutes were worked, so they count on both sides: available + `lateFinishMinutes`.
   * Never above 1. An `unlimited` step is always 1, or 0 with no work: it has as many workers
   * as items in hand.
   */
  utilisation: number
  /** Busy rostered worker-minutes / rostered (paid) worker-minutes after warm-up. */
  utilisationOfRostered: number
  /** Rostered (paid) worker-minutes after warm-up. */
  rosteredMinutes: number
  /** Worker-minutes available for work after warm-up: rostered minus shrinkage. */
  availableMinutes: number
  /**
   * Rostered worker-minutes spent finishing an item after the worker was due off (break or
   * absence), after warm-up. Part of `absenceMinutes` + `offWorkMinutes`, not of `availableMinutes`.
   */
  lateFinishMinutes: number
  /** Rostered worker-minutes lost to whole-day absence after warm-up. */
  absenceMinutes: number
  /** Rostered worker-minutes of present workers spent off work (breaks, meetings...) after warm-up. */
  offWorkMinutes: number
  /** Worker-minutes spent finishing items after a shift ended, after warm-up. */
  overrunMinutes: number
  /** Times work was stopped at the shift-end cut-off and handed on, whole run. */
  cutOffs: number
  /** Chase contacts that reached the step (included in `arrived`), whole run. */
  chaseArrived: number
  /** Chase contacts finished at the step (included in `completed`), whole run. */
  chaseContacts: number
  /** Handle time of the finished chase contacts (minutes): failure demand, whole run. */
  chaseMinutes: number
  /** Failure-demand contacts that reached the step (included in `arrived`), whole run. */
  failureDemandArrived: number
  /** Failure-demand contacts finished at the step (included in `completed`), whole run. */
  failureDemandHandled: number
  /** Handle time of the finished failure-demand contacts (minutes), whole run. */
  failureDemandMinutes: number
  /** Time-average number waiting + in service after warm-up. Work held before the step is not at it. */
  meanNumberInSystem: number
  /** Completions per minute after warm-up. */
  throughput: number
  /** Starting-inventory items placed in this step's queue at time 0 (not in `arrived`). */
  startingQueue: number
  /**
   * New items that reached the step's intake limit, whole run: `newOffered` = `newTaken` +
   * `heldAtEnd` + `diverted`. This and the figures below are 0 for a step without a limit.
   */
  newOffered: number
  /** Of which the step took, `overLimit` included. */
  newTaken: number
  /** Of which taken although the limit was used up (`accept`). */
  overLimit: number
  /** New items that were held at some point (`hold`), whole run. */
  held: number
  /** Of which still held at the end. */
  heldAtEnd: number
  /** Mean minutes held, for held items let in after warm-up; NaN if none. Not part of `meanWait`. */
  meanHeldTime: number
  /** New items sent elsewhere (`divert`), whole run. */
  diverted: number
  /** `diverted` × the limit's `costPerItem`. */
  divertedCost: number
  /**
   * Items sent away because the step was closed, whole run. Not in `arrived`. This and the figures
   * below are present only for a step with `sendAway`.
   */
  sentWhenClosed?: number
  /**
   * Items that left the queue after waiting too long, whole run. They are in `arrived`:
   * arrived + startingQueue = completed + waitingAtEnd + inServiceAtEnd + leftAfterWait.
   */
  leftAfterWait?: number
  /** Mean minutes those items had waited, for the ones that left after warm-up; NaN if none. Not part of `meanWait`. */
  meanWaitBeforeLeaving?: number
  /** Each item sent away × its `costPerItem`, whole run. */
  sentAwayCost?: number
}

/** A shared team, over all its steps. The fields mean the same as in `StepResult`. */
export type TeamResult = Pick<StepResult,
  | 'utilisation' | 'utilisationOfRostered' | 'rosteredMinutes' | 'availableMinutes' | 'lateFinishMinutes'
  | 'absenceMinutes' | 'offWorkMinutes' | 'overrunMinutes' | 'cutOffs' | 'waitingAtEnd' | 'inServiceAtEnd'>

/** One side of a split team, by slot of the week. Minutes, added up over the run after warm-up. */
export interface SplitSideResult {
  /** Worker-minutes the split gives this side. */
  people: number[]
  /** Worker-minutes at work. More than `people` while someone finishes an item after the share fell. */
  busy: number[]
  /** Worker-minutes free with nothing to do. */
  idle: number[]
  /** Item-minutes waiting at the steps of this side. */
  waiting: number[]
}

/** What a team's split did, by slot of the week from Monday 00:00. */
export interface TeamSplitResult {
  slotMinutes: number
  /** Minutes of the run after warm-up that fell in each slot. Divide by it for an average. */
  minutes: number[]
  /** The side that does `TeamSplit.steps`. */
  chosen: SplitSideResult
  rest: SplitSideResult
}

/** How the work open at time 0 fared. Present only when the model has starting inventory. */
export interface StartingInventoryResult {
  /** Items open at time 0. */
  placed: number
  /** Of which have left through an exit (whole run). */
  exited: number
  /** Of which are still open at the end. */
  openAtEnd: number
  /** Mean minutes from time 0 to exit, for items exiting after warm-up (0 if none). */
  meanTimeToExit: number
  /** Mean end-to-end minutes including the age at time 0, items exiting after warm-up (0 if none). */
  meanTimeInNetwork: number
}

/** One work type at one step, whole run. Status contacts (failure demand) are not included. */
export interface WorkTypeStepResult {
  /** Items that reached the step, chase contacts included. */
  arrived: number
  completed: number
  /** Starting-inventory items placed in the queue at time 0 (not in `arrived`). */
  startingQueue: number
  waitingAtEnd: number
  inServiceAtEnd: number
  /** Mean wait in queue (minutes), services started after warm-up; NaN if none. */
  meanWait: number
  /** Number of items whose service started. */
  started: number
  /** Full handle time (minutes) of the items first started. */
  handleMinutes: number
  /** As for the step. Present only for a step with `sendAway`. */
  sentWhenClosed?: number
  leftAfterWait?: number
}

/**
 * One work type's results, whole run unless stated. For every type:
 * arrived + placedAtStart + spawned + created = Σ exited + Σ childrenExited + turnedInto + workInProgressAtEnd.
 */
export interface WorkTypeResult {
  /** Items created by sources. */
  arrived: number
  /** Starting-inventory items open at time 0. */
  placedAtStart: number
  /** Children started. A child has its parent's type. */
  spawned: number
  /** Items created in place of one that ended, children included. Present only when a route has `turnsInto`. */
  created?: number
  /** Items that ended by turning into a new one, children included. Present only when a route has `turnsInto`. */
  turnedInto?: number
  /** Items that left through each exit (children not included). */
  exited: Record<string, number>
  /** Children that reached each exit. */
  childrenExited: Record<string, number>
  /** Items still open at the end, open children included. */
  workInProgressAtEnd: number
  /** Of which in an external wait. */
  waitingExternallyAtEnd: number
  /**
   * Mean minutes from an item's creation until it exits or turns into a new one, ends after
   * warm-up; NaN if none. Work open at time 0, and what it turned into, is not included.
   */
  meanTimeInNetwork: number
  /**
   * The same items, from the creation of the first item of their chain. Equal to
   * `meanTimeInNetwork` for a type no other turns into. Present only when a route has `turnsInto`.
   */
  meanTimeFromStart?: number
  timeSplit: TimeSplit
  steps: Record<string, WorkTypeStepResult>
}

/**
 * Where the time of finished items went: mean minutes per item, over the same items as
 * `meanTimeInNetwork`. `touch` plus all `waits` is the mean end-to-end time. NaN if none finished.
 *
 * While an item waits for its children, its time follows the child that ends the wait: the
 * work on that child is touch time, and its waits are on whoever that child waited on.
 */
export interface TimeSplit {
  /** Items counted. */
  finished: number
  /** Time a worker had the item in hand, chase contacts included. */
  touch: number
  waits: WaitTime[]
}

export interface WaitTime {
  /**
   * - `queue`: ready to be worked on, but no worker had it: in a queue, held before a full
   *   step, or stopped at a shift end. The party is the model's `ownParty`.
   * - `outside`: in an external wait, or at (or held before) an `unlimited` step. One entry
   *   for each label in the model, and one without a party when some have no label.
   */
  kind: 'queue' | 'outside'
  party?: string
  reason?: string
  minutes: number
}

export interface NetworkResult {
  /** Items created by sources, whole run. */
  arrived: number
  /** Items that left through each exit, whole run. */
  exited: Record<string, number>
  /**
   * Items still open at the end: waiting, held before a step, in service, in an external
   * wait or waiting for children; open children included.
   */
  workInProgressAtEnd: number
  /** Of which in an external wait (e.g. waiting for customer documents). */
  waitingExternallyAtEnd: number
  /**
   * Mean end-to-end time (minutes) for items exiting after warm-up. Items created by
   * sources only: starting inventory is reported in `startingInventory`. Children are not included.
   * An item created in place of another counts from its own creation, and the one that ended
   * does not count here (see `WorkTypeResult`).
   */
  meanTimeInNetwork: number
  timeSplit: TimeSplit
  /** Mean number of rework loops per item exiting after warm-up (items created by sources). */
  meanReworkPerItem: number
  /** Chase loops, whole run. All zero when the model has none. */
  chase: ChaseSummary
  /** Status contacts about open work. All zero when the model has no failure demand. */
  failureDemand: FailureDemandSummary
  steps: Record<string, StepResult>
  /** Results by team id. Present only when the model has `teams`. */
  teams?: Record<string, TeamResult>
  /** By team id. Present only when a team has a split. */
  teamSplits?: Record<string, TeamSplitResult>
  /**
   * For each step whose limit holds work: the items held at the end, by the source or step
   * they came from. Present only when the model has such a step.
   */
  heldFrom?: Record<string, Record<string, number>>
  /** Present only when the model has starting inventory. */
  startingInventory?: StartingInventoryResult
  /** Present only when `bucketMinutes` was given. */
  timeline?: NetworkTimeline
  /** Present only when the model has a spawn route. */
  spawn?: SpawnResult
  /** Results by work type id. Present only when the model has `workTypes`. */
  workTypes?: Record<string, WorkTypeResult>
}

export interface ChaseSummary {
  /** Items that entered a chase loop. */
  started: number
  /** Loops that ended with a response. */
  responded: number
  /** Loops that ran out of rounds; the item moved on without a response. */
  movedOnUnanswered: number
}

export interface FailureDemandSummary {
  /** Contacts made, whole run. */
  contacts: number
  /** Contacts finished by a worker, whole run. */
  handled: number
  /** Handle time of the finished contacts (minutes), whole run. */
  minutes: number
  /** Contacts waiting or in service at the end (not counted as open work items). */
  openAtEnd: number
  /**
   * Mean contacts made over its whole life per item exiting after warm-up (items
   * created by sources only, like `meanTimeInNetwork`).
   */
  meanContactsPerItem: number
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

  checkChanges(model, issues)

  // Team ids are a list of their own too: a team may share its id with a step.
  const teamIds = new Set(model.teams?.map((t) => t.id))
  model.teams?.forEach((t, i) => {
    const p = `teams[${i}]`
    if (!t.id) issues.push({ path: p, message: 'id must not be empty' })
    else if (model.teams!.findIndex((x) => x.id === t.id) !== i) issues.push({ path: p, message: `duplicate team "${t.id}"` })
    if (!model.steps.some((s) => s.team === t.id)) issues.push({ path: p, message: `team "${t.id}" does no step` })
    t.priority?.forEach((id, k) => {
      const at = `${p}.priority[${k}]`
      if (!model.steps.some((s) => s.id === id && s.team === t.id)) issues.push({ path: at, message: `"${id}" is not a step of this team` })
      else if (t.priority!.indexOf(id) !== k) issues.push({ path: at, message: `step "${id}" is listed twice` })
    })
    if (t.split !== undefined) checkSplit(t.split, model.steps.filter((s) => s.team === t.id).map((s) => s.id), `${p}.split`, issues)
    checkStaffing(t, p, issues)
  })

  // Work type ids are a list of their own: a type may share its id with a step.
  const typeIds = new Set(model.workTypes)
  if (model.workTypes?.length === 0) issues.push({ path: 'workTypes', message: 'at least one work type is required (or leave workTypes out)' })
  model.workTypes?.forEach((t, i) => {
    if (!t) issues.push({ path: `workTypes[${i}]`, message: 'id must not be empty' })
    else if (model.workTypes!.indexOf(t) !== i) issues.push({ path: `workTypes[${i}]`, message: `duplicate work type "${t}"` })
  })
  const checkType = (t: string, path: string): void => {
    if (!typeIds.has(t)) issues.push({ path, message: `unknown work type "${t}"` })
  }
  const checkMix = (mix: WorkTypeShare[] | undefined, path: string): void => {
    if (mix === undefined) {
      if (typeIds.size > 1) issues.push({ path, message: 'a mix is required when there is more than one work type' })
      return
    }
    let total = 0
    mix.forEach((m, i) => {
      const mp = `${path}[${i}]`
      checkType(m.type, mp)
      if (mix.findIndex((x) => x.type === m.type) !== i) issues.push({ path: mp, message: `work type "${m.type}" is listed twice` })
      if (!(Number.isFinite(m.share) && m.share >= 0)) issues.push({ path: mp, message: `share must be >= 0 (got ${m.share})` })
      else total += m.share
    })
    if (Math.abs(total - 100) > SHARE_TOLERANCE) issues.push({ path, message: `shares must total 100% (got ${total}%)` })
  }

  const checkLabel = (l: WaitLabel, path: string): void => {
    if (typeof l !== 'object' || l === null) {
      issues.push({ path, message: 'must be an object with a party and maybe a reason' })
      return
    }
    if (typeof l.party !== 'string' || l.party === '') issues.push({ path: `${path}.party`, message: 'party must not be empty' })
    if (l.reason !== undefined && (typeof l.reason !== 'string' || l.reason === '')) issues.push({ path: `${path}.reason`, message: 'reason must not be empty (or leave it out)' })
  }

  const checkSpawn = (sp: SpawnConfig, path: string): void => {
    if (!Array.isArray(sp.children) || sp.children.length === 0) {
      issues.push({ path: `${path}.children`, message: 'at least one child is required' })
      return
    }
    sp.children.forEach((c, i) => {
      const cp = `${path}.children[${i}]`
      if (!stepIds.has(c.to) && !exitIds.has(c.to)) issues.push({ path: cp, message: `unknown target "${c.to}"` })
      if (c.wait !== undefined && typeof c.wait !== 'function') issues.push({ path: cp, message: 'wait must be a sampler' })
      if (c.waitingOn !== undefined) {
        if (c.wait === undefined) issues.push({ path: `${cp}.waitingOn`, message: 'only applies to a child with an external wait' })
        checkLabel(c.waitingOn, `${cp}.waitingOn`)
      }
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

  if (model.ownParty !== undefined && (typeof model.ownParty !== 'string' || model.ownParty === '')) issues.push({ path: 'ownParty', message: 'must not be empty (or leave it out)' })

  const checkRoutes = (routes: Route[], path: string, owner: 'source' | 'step' | 'type'): void => {
    const isSource = owner === 'source'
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
      if (r.waitByType !== undefined) {
        const wp = `${rp}.waitByType`
        if (isSource) issues.push({ path: wp, message: 'a source route cannot have an external wait' })
        else if (owner === 'type') issues.push({ path: wp, message: 'these routes are for one work type already; use wait' })
        else if (!stepIds.has(r.to)) issues.push({ path: wp, message: 'a route with an external wait must go to a step' })
        for (const [t, wait] of Object.entries(r.waitByType)) {
          checkType(t, wp)
          if (typeof wait !== 'function') issues.push({ path: `${wp}.${t}`, message: 'wait must be a sampler' })
        }
      }
      if (r.waitingOn !== undefined) {
        if (r.wait === undefined && r.waitByType === undefined) issues.push({ path: `${rp}.waitingOn`, message: 'only applies to a route with an external wait' })
        checkLabel(r.waitingOn, `${rp}.waitingOn`)
      }
      if (r.chase !== undefined) checkChase(r, rp, isSource)
      if (r.spawn !== undefined) {
        if (isSource) issues.push({ path: rp, message: 'a source route cannot spawn children' })
        else checkSpawn(r.spawn, `${rp}.spawn`)
      }
      if (r.turnsInto !== undefined) {
        const tp = `${rp}.turnsInto`
        if (isSource) issues.push({ path: tp, message: 'a source route cannot turn work into other work; use the source\'s mix' })
        if (r.waitByType !== undefined) issues.push({ path: tp, message: 'cannot be combined with waitByType; use wait' })
        if (r.rework) issues.push({ path: tp, message: 'a rework route brings the same work back; it cannot turn it into other work' })
        if (Array.isArray(r.turnsInto)) checkMix(r.turnsInto, tp)
        else issues.push({ path: tp, message: 'must be a list of work type shares' })
      }
      if (!(Number.isFinite(r.share) && r.share >= 0)) issues.push({ path: rp, message: `share must be >= 0 (got ${r.share})` })
      else total += r.share
    })
    if (Math.abs(total - 100) > SHARE_TOLERANCE) {
      issues.push({ path: `${path}.routes`, message: `shares must total 100% (got ${total}%)` })
    }
  }

  const checkChase = (r: Route, rp: string, isSource: boolean): void => {
    const c = r.chase as ChaseLoop
    const cp = `${rp}.chase`
    if (isSource) issues.push({ path: cp, message: 'a source route cannot have a chase loop' })
    if (r.wait === undefined) issues.push({ path: cp, message: 'a chase loop needs the route\'s wait (one wait per round)' })
    if (!stepIds.has(c.by)) issues.push({ path: `${cp}.by`, message: `chase contacts must be made by a step (got "${c.by}")` })
    if (!stepIds.has(c.giveUpTo) && !exitIds.has(c.giveUpTo)) {
      issues.push({ path: `${cp}.giveUpTo`, message: `unknown target "${c.giveUpTo}"` })
    }
    if (typeof c.contact !== 'function') issues.push({ path: `${cp}.contact`, message: 'contact must be a sampler' })
    if (!(Number.isFinite(c.responsePercent) && c.responsePercent >= 0 && c.responsePercent <= 100)) {
      issues.push({ path: `${cp}.responsePercent`, message: `must be in [0, 100] (got ${c.responsePercent})` })
    }
    if (!(Number.isInteger(c.attempts) && c.attempts >= 1)) {
      issues.push({ path: `${cp}.attempts`, message: `must be a whole number, 1 or more (got ${c.attempts})` })
    }
  }

  const checkSendAway = (s: StepConfig, a: SendAway, p: string): void => {
    if (typeof a !== 'object' || a === null || !Array.isArray(a.routes)) {
      issues.push({ path: p, message: 'must be an object with routes' })
      return
    }
    if (s.unlimited) issues.push({ path: p, message: 'a step without a limit on workers is never closed and nothing waits at it' })
    if (a.openHours === undefined && a.afterWait === undefined) issues.push({ path: p, message: 'give openHours, afterWait or both' })
    if (a.openHours !== undefined) {
      if (Array.isArray(a.openHours) && a.openHours.every((w: OpenWindow | null) => Array.isArray(w?.days))) issues.push(...validateShifts(a.openHours.map((w: OpenWindow) => ({ ...w, headcount: 1 })), `${p}.openHours`))
      else issues.push({ path: `${p}.openHours`, message: 'must be a list of windows with days, start and end' })
    }
    if (a.afterWait !== undefined && typeof a.afterWait !== 'function') issues.push({ path: `${p}.afterWait`, message: 'afterWait must be a sampler' })
    if (a.costPerItem !== undefined && !(Number.isFinite(a.costPerItem) && a.costPerItem >= 0)) {
      issues.push({ path: `${p}.costPerItem`, message: `must be a number >= 0 (got ${a.costPerItem})` })
    }
    checkRoutes(a.routes, p, 'type')
    a.routes.forEach((r, i) => {
      for (const key of ['chase', 'spawn', 'turnsInto'] as const) {
        if (r[key] !== undefined) issues.push({ path: `${p}.routes[${i}].${key}`, message: 'not available for work that is sent away' })
      }
    })
  }

  const checkLimit = (s: StepConfig, l: IntakeLimit, p: string): void => {
    if (!(Number.isInteger(l.count) && l.count >= 1)) issues.push({ path: `${p}.count`, message: `must be a whole number, 1 or more (got ${l.count})` })
    if (l.per !== 'day' && l.per !== 'week') issues.push({ path: `${p}.per`, message: `must be "day" or "week" (got "${String(l.per)}")` })
    if (l.dayStart !== undefined && !(Number.isInteger(l.dayStart) && l.dayStart >= 0 && l.dayStart < MINUTES_PER_DAY)) {
      issues.push({ path: `${p}.dayStart`, message: `must be a whole number of minutes from 0 to ${MINUTES_PER_DAY - 1} (got ${l.dayStart})` })
    }
    if (!WHEN_FULL.includes(l.whenFull)) issues.push({ path: `${p}.whenFull`, message: `unknown choice "${String(l.whenFull)}"` })
    if (l.costPerItem !== undefined && !(Number.isFinite(l.costPerItem) && l.costPerItem >= 0)) {
      issues.push({ path: `${p}.costPerItem`, message: `must be a number >= 0 (got ${l.costPerItem})` })
    }
    if (l.whenFull !== 'divert') {
      if (l.divertTo !== undefined) issues.push({ path: `${p}.divertTo`, message: 'only applies when work is diverted' })
      return
    }
    if (l.divertTo === undefined || (!stepIds.has(l.divertTo) && !exitIds.has(l.divertTo))) {
      issues.push({ path: `${p}.divertTo`, message: `unknown target "${String(l.divertTo)}"` })
      return
    }
    // Full steps that divert to each other would pass an item round for ever, in no time.
    const byId = new Map(model.steps.map((x) => [x.id, x]))
    const seen = new Set<string>()
    let next = divertTarget(s)
    while (next !== undefined && next !== s.id && !seen.has(next)) {
      seen.add(next)
      const step = byId.get(next)
      next = step && divertTarget(step)
    }
    if (next === s.id) issues.push({ path: `${p}.divertTo`, message: `diverted work comes straight back to "${s.id}"` })
  }

  model.sources.forEach((s, i) => {
    const p = `sources[${i}]`
    if ((s.interarrival === undefined) === (s.pattern === undefined)) {
      issues.push({ path: p, message: 'give either interarrival or pattern, not both or neither' })
    } else if (s.interarrival !== undefined && typeof s.interarrival !== 'function') {
      issues.push({ path: `${p}.interarrival`, message: 'interarrival must be a sampler' })
    } else if (s.pattern !== undefined) {
      issues.push(...validateArrivalPattern(s.pattern, `${p}.pattern`))
    }
    checkMix(s.mix, `${p}.mix`)
    checkRoutes(s.routes, p, 'source')
  })
  if (model.defaultShrinkage !== undefined) issues.push(...validateShrinkage(model.defaultShrinkage, 'defaultShrinkage'))
  model.steps.forEach((s, i) => {
    const p = `steps[${i}]`
    if (s.unlimited === true) {
      if (s.servers !== undefined || s.shifts !== undefined) issues.push({ path: p, message: 'an unlimited step has no servers or shifts' })
      if (s.shrinkage !== undefined) issues.push({ path: `${p}.shrinkage`, message: 'does not apply to an unlimited step' })
      checkCutoff(s, p, issues)
    } else if (s.team === undefined) checkStaffing(s, p, issues)
    if (s.team !== undefined) {
      if (!teamIds.has(s.team)) issues.push({ path: `${p}.team`, message: `unknown team "${s.team}"` })
      if (s.unlimited || s.servers !== undefined || s.shifts !== undefined || s.shrinkage !== undefined || s.shiftEndCutoffMinutes !== undefined) {
        issues.push({ path: p, message: 'a step done by a team has no staffing, shift end or shrinkage of its own' })
      }
    }
    if (s.queueOrder !== undefined && !QUEUE_ORDERS.includes(s.queueOrder)) {
      issues.push({ path: `${p}.queueOrder`, message: `unknown queue order "${s.queueOrder}"` })
    }
    if (s.doneBy !== undefined) {
      if (!s.unlimited) issues.push({ path: `${p}.doneBy`, message: 'only applies to an unlimited step' })
      checkLabel(s.doneBy, `${p}.doneBy`)
    }
    if (s.intakeLimit !== undefined) checkLimit(s, s.intakeLimit, `${p}.intakeLimit`)
    if (s.sendAway !== undefined) checkSendAway(s, s.sendAway, `${p}.sendAway`)
    checkRoutes(s.routes, p, 'step')
    for (const [t, own] of Object.entries(s.byType ?? {})) {
      const tp = `${p}.byType.${t}`
      checkType(t, tp)
      if (typeof own !== 'object' || own === null) {
        issues.push({ path: tp, message: 'must be an object with service, routes or sendAway' })
        continue
      }
      if (own.service !== undefined && typeof own.service !== 'function') issues.push({ path: `${tp}.service`, message: 'service must be a sampler' })
      if (own.routes !== undefined) checkRoutes(own.routes, tp, 'type')
      if (own.sendAway !== undefined && own.sendAway !== null) checkSendAway(s, own.sendAway, `${tp}.sendAway`)
    }
  })

  model.startingInventory?.forEach((inv, i) => {
    const p = `startingInventory[${i}]`
    if (!stepIds.has(inv.at)) issues.push({ path: `${p}.at`, message: `unknown step "${inv.at}"` })
    if (!(Number.isInteger(inv.count) && inv.count >= 0)) {
      issues.push({ path: `${p}.count`, message: `count must be a whole number, 0 or more (got ${inv.count})` })
    }
    if (inv.type !== undefined) checkType(inv.type, `${p}.type`)
    else if (typeIds.size > 1) issues.push({ path: `${p}.type`, message: 'a type is required when there is more than one work type' })
    if (inv.age !== undefined && typeof inv.age !== 'function') issues.push({ path: `${p}.age`, message: 'age must be a sampler' })
    if (inv.waitRemaining !== undefined && typeof inv.waitRemaining !== 'function') {
      issues.push({ path: `${p}.waitRemaining`, message: 'waitRemaining must be a sampler' })
    }
  })

  const fd = model.failureDemand
  if (fd !== undefined) {
    const p = 'failureDemand'
    if (!stepIds.has(fd.handledBy)) issues.push({ path: `${p}.handledBy`, message: `contacts must be handled by a step (got "${fd.handledBy}")` })
    if (!(Number.isFinite(fd.perItemPerMinute) && fd.perItemPerMinute >= 0)) {
      issues.push({ path: `${p}.perItemPerMinute`, message: `must be a number >= 0 (got ${fd.perItemPerMinute})` })
    }
    if (fd.escalateAfterMinutes !== undefined && (Number.isNaN(fd.escalateAfterMinutes) || fd.escalateAfterMinutes < 0)) {
      issues.push({ path: `${p}.escalateAfterMinutes`, message: 'must be 0 or more (or Infinity)' })
    }
    if (fd.escalationFactor !== undefined && !(Number.isFinite(fd.escalationFactor) && fd.escalationFactor >= 0)) {
      issues.push({ path: `${p}.escalationFactor`, message: `must be a number >= 0 (got ${fd.escalationFactor})` })
    }
    if (typeof fd.contact !== 'function') issues.push({ path: `${p}.contact`, message: 'contact must be a sampler' })
  }

  if (issues.length === 0) issues.push(...instantCircles(model))

  // Every step must be able to reach an exit; otherwise work is trapped forever. With
  // work types, a step is checked for the types that can get there, or for all of them
  // while nothing can.
  if (issues.length === 0) {
    const types = workTypesOf(model)
    const visited = stepsVisited(model)
    const flow = types.map((type) => model.steps.map((s) => stepBehaviour(s, type).routes.filter((r) => r.share > 0)))
    // By type: the steps from which that work, or what it turns into, can reach an exit.
    const canExit = types.map(() => new Set<string>())
    let changed = true
    while (changed) {
      changed = false
      types.forEach((type, ti) => model.steps.forEach((s, i) => {
        if (canExit[ti].has(s.id)) return
        const leads = flow[ti][i].some((r) => typesAlong(r, type).some((t) => {
          const after = canExit[types.indexOf(t)]
          return routeTargets(r).some((to) => exitIds.has(to) || after.has(to))
        }))
        if (!leads) return
        canExit[ti].add(s.id)
        changed = true
      }))
    }
    types.forEach((type, ti) => model.steps.forEach((s, i) => {
      if (canExit[ti].has(s.id)) return
      if (!visited[ti].has(s.id) && visited.some((v) => v.has(s.id))) return
      issues.push({ path: `steps[${i}]`, message: `work ${type === undefined ? '' : `of type "${type}" `}at "${s.id}" can never reach an exit` })
    }))
  }
  return issues
}

function checkChanges(model: NetworkModel, issues: ValidationIssue[]): void {
  const checkStaff = (own: StaffingChange, p: string): void => {
    if (own.servers !== undefined || own.shifts !== undefined) checkStaffing(own, p, issues)
  }
  const known = <T extends { id: string }>(list: readonly T[], id: string, p: string): T | undefined => {
    const found = list.find((x) => x.id === id)
    if (!found) issues.push({ path: p, message: `"${id}" is not in the model` })
    return found
  }
  model.changes?.forEach((c, i) => {
    const path = `changes[${i}]`
    if (!(Number.isFinite(c.at) && c.at > 0)) issues.push({ path: `${path}.at`, message: `must be a number of minutes above 0 (got ${c.at})` })
    else if (model.changes!.findIndex((x) => x.at === c.at) !== i) issues.push({ path: `${path}.at`, message: 'put everything that changes at one moment in one change' })
    for (const [id, own] of Object.entries(c.sources ?? {})) {
      const p = `${path}.sources.${id}`
      known(model.sources, id, p)
      if ((own.interarrival === undefined) === (own.pattern === undefined)) issues.push({ path: p, message: 'give either interarrival or pattern' })
      else if (own.pattern) issues.push(...validateArrivalPattern(own.pattern, `${p}.pattern`))
    }
    for (const [id, own] of Object.entries(c.teams ?? {})) {
      const p = `${path}.teams.${id}`
      if (known(model.teams ?? [], id, p)) checkStaff(own, p)
    }
    for (const [id, own] of Object.entries(c.steps ?? {})) {
      const p = `${path}.steps.${id}`
      const step = known(model.steps, id, p)
      if (!step) continue
      if ((step.team !== undefined || step.unlimited) && (own.servers !== undefined || own.shifts !== undefined)) {
        issues.push({ path: p, message: 'this step has no workers of its own to change' })
      } else checkStaff(own, p)
      for (const t of Object.keys(own.serviceByType ?? {})) {
        if (!model.workTypes?.includes(t)) issues.push({ path: `${p}.serviceByType`, message: `unknown work type "${t}"` })
      }
      const count = own.intakeCount
      if (count === undefined) continue
      if (!step.intakeLimit) issues.push({ path: `${p}.intakeCount`, message: 'only a step with a limit from the start can change it' })
      else if (count !== Infinity && !(Number.isInteger(count) && count >= 1)) issues.push({ path: `${p}.intakeCount`, message: 'must be a whole number, 1 or more, or Infinity' })
    }
  })
}

/** Checks who works: a step's own workers, or a team. */
function checkStaffing(s: Omit<TeamConfig, 'id'>, p: string, issues: ValidationIssue[]): void {
  if (s.servers !== undefined && s.shifts !== undefined) {
    issues.push({ path: p, message: 'give either servers or shifts, not both' })
  } else if (s.shifts !== undefined) {
    issues.push(...validateShifts(s.shifts, `${p}.shifts`))
  } else if (!Number.isInteger(s.servers) || (s.servers as number) < 1) {
    issues.push({ path: `${p}.servers`, message: 'servers must be a positive integer' })
  }
  checkCutoff(s, p, issues)
  if (s.shrinkage !== undefined) issues.push(...validateShrinkage(s.shrinkage, `${p}.shrinkage`))
}

function checkCutoff(s: Pick<TeamConfig, 'shifts' | 'shiftEndCutoffMinutes'>, p: string, issues: ValidationIssue[]): void {
  const c = s.shiftEndCutoffMinutes
  if (c === undefined) return
  if (s.shifts === undefined) issues.push({ path: `${p}.shiftEndCutoffMinutes`, message: 'only applies to steps with shifts' })
  else if (Number.isNaN(c) || c < 0) issues.push({ path: `${p}.shiftEndCutoffMinutes`, message: 'must be 0 or more (or Infinity)' })
}

function checkSplit(split: TeamSplit, own: string[], path: string, issues: ValidationIssue[]): void {
  if (typeof split !== 'object' || split === null || !Array.isArray(split.steps) || !Array.isArray(split.percent)) {
    issues.push({ path, message: 'must be an object with steps and percent' })
    return
  }
  const { steps, percent } = split
  steps.forEach((id, k) => {
    if (!own.includes(id)) issues.push({ path: `${path}.steps[${k}]`, message: `"${id}" is not a step of this team` })
    else if (steps.indexOf(id) !== k) issues.push({ path: `${path}.steps[${k}]`, message: `step "${id}" is listed twice` })
  })
  if (steps.length === 0) issues.push({ path: `${path}.steps`, message: 'at least one step is required' })
  else if (own.every((id) => steps.includes(id))) issues.push({ path: `${path}.steps`, message: 'at least one step of the team must be left for the rest' })
  if (percent.length !== 7 || percent.some((day) => !Array.isArray(day))) {
    issues.push({ path: `${path}.percent`, message: 'must have 7 days, Monday first' })
    return
  }
  const slots = percent[0].length
  if (percent.some((day) => day.length !== slots) || slots === 0 || MINUTES_PER_DAY % slots !== 0) {
    issues.push({ path: `${path}.percent`, message: 'each day must have the same number of equal slots, each a whole number of minutes' })
  }
  percent.forEach((day, d) => day.forEach((v, k) => {
    if (!(typeof v === 'number' && v >= 0 && v <= 100)) issues.push({ path: `${path}.percent[${d}][${k}]`, message: `must be from 0 to 100 (got ${v})` })
  }))
}

/**
 * Non-blocking warnings: steps and teams whose shrinkage is below
 * `LOW_SHRINKAGE_WARNING_PERCENT` (including none at all). The model still runs.
 */
export function shrinkageWarnings(model: NetworkModel): ValidationIssue[] {
  const warnings: ValidationIssue[] = []
  const check = (s: StepConfig | TeamConfig, path: string): void => {
    const total = shrinkageTotals(effectiveShrinkage(model, s)).totalPercent
    if (total < LOW_SHRINKAGE_WARNING_PERCENT) {
      warnings.push({
        path: `${path}.shrinkage`,
        message: total === 0
          ? `no shrinkage at "${s.id}": every rostered minute is assumed available for work`
          : `shrinkage at "${s.id}" is only ${total}% (below ${LOW_SHRINKAGE_WARNING_PERCENT}%)`,
      })
    }
  }
  model.steps.forEach((s, i) => { if (!s.unlimited && s.team === undefined) check(s, `steps[${i}]`) })
  model.teams?.forEach((t, i) => check(t, `teams[${i}]`))
  return warnings
}

/** Where a full step sends new work, if it sends it elsewhere. */
function divertTarget(step: StepConfig): string | undefined {
  return step.intakeLimit?.whenFull === 'divert' ? step.intakeLimit.divertTo : undefined
}

/**
 * Steps that pass work on in no time may not form a circle: an item could go round for ever at
 * one moment. A closed step passes work on only while it is closed, so two steps that cover for each
 * other are fine as long as one of them is open. A circle of limits alone is reported by `checkLimit`.
 * Leaving a queue takes time, so it only may not lead straight back to the same step.
 */
function instantCircles(model: NetworkModel): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  for (const type of workTypesOf(model)) {
    const steps = new Map(model.steps.map((s) => {
      const away = stepBehaviour(s, type).sendAway
      const to = away?.routes.filter((r) => r.share > 0 && r.wait === undefined).map((r) => r.to) ?? []
      return [s.id, { away: to, divertTo: divertTarget(s), hours: away?.openHours && compileOpenHours(away.openHours, 0) }] as const
    }))
    const moments = new Set([...steps.values()].flatMap((s) => s.hours?.changes.map((c) => c.offset) ?? []))
    const comesBack = (id: string, t: number): boolean => {
      const nextFrom = (from: string): string[] => {
        const s = steps.get(from)
        if (s === undefined) return []
        if (s.hours?.capacityAt(t) === 0) return s.away
        return s.divertTo === undefined ? [] : [s.divertTo]
      }
      const seen = new Set<string>()
      const toVisit = [...nextFrom(id)]
      for (let next = toVisit.pop(); next !== undefined; next = toVisit.pop()) {
        if (seen.has(next)) continue
        seen.add(next)
        toVisit.push(...nextFrom(next))
      }
      return seen.has(id)
    }
    model.steps.forEach((s, i) => {
      const { away, hours } = steps.get(s.id)!
      if (away.includes(s.id) || (hours && [...moments].some((t) => hours.capacityAt(t) === 0 && comesBack(s.id, t)))) {
        issues.push({ path: `steps[${i}].sendAway`, message: `work ${type === undefined ? '' : `of type "${type}" `}sent away comes straight back to "${s.id}"` })
      }
    })
  }
  return issues
}

const compileOpenHours = (hours: readonly OpenWindow[], weekOffsetAtStart: number): Roster =>
  compileRoster(hours.map((w) => ({ ...w, headcount: 1 })), weekOffsetAtStart)

/** Where work taking a route can end up next (a chase loop has two outcomes). */
function routeTargets(r: Route): string[] {
  const c = r.chase
  if (c === undefined) return [r.to]
  const out: string[] = []
  if (c.responsePercent > 0) out.push(r.to)
  if (c.responsePercent < 100) out.push(c.giveUpTo)
  return out
}

/** The types an item of `type` can have once it is on a route: its own, or those it turns into. */
function typesAlong(r: Route, type: string | undefined): (string | undefined)[] {
  return r.turnsInto === undefined ? [type] : r.turnsInto.filter((m) => m.share > 0).map((m) => m.type)
}

/** For each of the model's types: the steps that such work can get to, from where work comes in. */
function stepsVisited(model: NetworkModel): Set<string>[] {
  const types = workTypesOf(model)
  const byId = new Map(model.steps.map((s) => [s.id, s]))
  const visited = types.map(() => new Set<string>())
  const toVisit: { type: string | undefined; to: string }[] = []
  for (const src of model.sources) {
    for (const { type, share } of mixOf(model, src)) {
      if (share > 0) for (const r of src.routes) if (r.share > 0) toVisit.push({ type, to: r.to })
    }
  }
  for (const inv of model.startingInventory ?? []) {
    if (inv.count > 0) toVisit.push({ type: inv.type ?? model.workTypes?.[0], to: inv.at })
  }
  for (let next = toVisit.pop(); next !== undefined; next = toVisit.pop()) {
    const { type, to } = next
    const step = byId.get(to)
    const seen = visited[types.indexOf(type)]
    if (step === undefined || seen.has(to)) continue
    seen.add(to)
    const divertTo = divertTarget(step)
    if (divertTo !== undefined) toVisit.push({ type, to: divertTo })
    const { routes, sendAway } = stepBehaviour(step, type)
    for (const r of sendAway?.routes ?? []) if (r.share > 0) toVisit.push({ type, to: r.to })
    for (const r of routes) {
      if (!(r.share > 0)) continue
      const targets = [...routeTargets(r), ...(r.spawn?.children ?? []).filter((c) => meanChildCount(c) > 0).map((c) => c.to)]
      for (const after of typesAlong(r, type)) for (const target of targets) toVisit.push({ type: after, to: target })
    }
  }
  return visited
}

/** Chance a chase loop ends unanswered, and its expected chase contacts per item. */
export function chaseLoopOdds(c: Pick<ChaseLoop, 'responsePercent' | 'attempts'>): { unanswered: number; contacts: number } {
  const q = 1 - c.responsePercent / 100
  let contacts = 0
  for (let k = 1; k < c.attempts; k++) contacts += q ** k
  return { unanswered: q ** c.attempts, contacts }
}

/**
 * Expected failure-demand contacts from one item over `minutes` without an update
 * (the cumulative contact rate). Use it to size failure demand or to check results.
 */
export function expectedContacts(fd: Pick<FailureDemand, 'perItemPerMinute' | 'escalateAfterMinutes' | 'escalationFactor'>, minutes: number): number {
  const r = fd.perItemPerMinute
  if (r === 0 || minutes <= 0) return 0
  const after = fd.escalateAfterMinutes ?? Infinity
  if (minutes <= after) return r * minutes
  return r * after + r * (fd.escalationFactor ?? 1) * (minutes - after)
}

/** Contact rate per minute for an item that has gone `minutes` without an update. */
function contactRate(fd: FailureDemand, minutes: number): number {
  const escalated = minutes >= (fd.escalateAfterMinutes ?? Infinity)
  return escalated ? fd.perItemPerMinute * (fd.escalationFactor ?? 1) : fd.perItemPerMinute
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
  /** Chase the customer while waiting (applies to the waiting share only). */
  chase?: ChaseLoop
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
  if (waiting > 0) {
    routes.push({ to: opts.to, share: waiting, rework: true, wait: opts.wait, ...(opts.chase ? { chase: opts.chase } : {}) })
  }
  if (callback > 0) routes.push({ to: opts.to, share: callback, rework: true })
  return routes
}

/** Picks a route (or a work type) with one uniform draw. Shares are percentages totalling 100. */
function pickByShare<T extends { share: number }>(options: readonly T[], rng: Rng): T {
  const u = rng.next() * 100
  let acc = 0
  for (const o of options) {
    acc += o.share
    if (u < acc) return o
  }
  // Floating-point edge: fall back to the last option with a positive share.
  for (let i = options.length - 1; i >= 0; i--) if (options[i].share > 0) return options[i]
  return options[options.length - 1]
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
  peek(): T | undefined {
    return this.items[this.head]
  }
  /** Takes out one item, looking from the front. */
  remove(x: T): void {
    const i = this.items.indexOf(x, this.head)
    if (i === this.head) this.shift()
    else if (i > 0) this.items.splice(i, 1)
  }
  forEach(visit: (x: T) => void): void {
    for (let i = this.head; i < this.items.length; i++) visit(this.items[i])
  }
}

/** Whether `a` was created before `b`; then lowest id, so that ties are deterministic. */
const isOlder = (a: WorkItem, b: WorkItem): boolean => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id)

/** Min-heap of items by creation time, then id. */
class OldestWorkItemHeap {
  private heap: WorkItem[] = []
  get length(): number {
    return this.heap.length
  }
  push(x: WorkItem): void {
    this.heap.push(x)
    this.up(this.heap.length - 1)
  }
  shift(): WorkItem | undefined {
    const h = this.heap
    if (h.length === 0) return undefined
    const top = h[0]
    const last = h.pop() as WorkItem
    if (h.length > 0) {
      h[0] = last
      this.down(0)
    }
    return top
  }
  remove(x: WorkItem): void {
    const h = this.heap
    const i = h.indexOf(x)
    if (i < 0) return
    const last = h.pop() as WorkItem
    if (i === h.length) return
    h[i] = last
    this.up(i)
    this.down(i)
  }
  private up(i: number): void {
    const h = this.heap
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!isOlder(h[i], h[p])) break
      ;[h[i], h[p]] = [h[p], h[i]]
      i = p
    }
  }
  private down(i: number): void {
    const h = this.heap
    for (;;) {
      const l = 2 * i + 1
      const r = l + 1
      let m = i
      if (l < h.length && isOlder(h[l], h[m])) m = l
      if (r < h.length && isOlder(h[r], h[m])) m = r
      if (m === i) break
      ;[h[i], h[m]] = [h[m], h[i]]
      i = m
    }
  }
  peek(): WorkItem | undefined {
    return this.heap[0]
  }
  forEach(visit: (x: WorkItem) => void): void {
    this.heap.forEach(visit)
  }
}

interface WorkItemQueue {
  readonly length: number
  push(x: WorkItem): void
  shift(): WorkItem | undefined
  /** What `shift` would return. */
  peek(): WorkItem | undefined
  /** Takes out one item from anywhere in the queue. */
  remove(x: WorkItem): void
  /** Visits everything waiting, in no particular order. */
  forEach(visit: (x: WorkItem) => void): void
}

interface WorkItem {
  id: number
  /** Position in the model's work types; 0 when it has none. */
  type: number
  createdAt: number
  /** When the first item of its chain was created, if this one took the place of another. */
  chainFrom?: number
  /** The item that took the place of this one. */
  becameItem?: WorkItem
  /** Position of the step that last finished normal work on it, or on the item it took the place of. */
  lastWorkedAt?: number
  /** Time the item joined its current step's queue. */
  enteredStepAt: number
  /** Whether the current visit came via a rework route. */
  isRework: boolean
  reworkCount: number
  /** Open at time 0 (starting inventory) rather than created by a source. */
  starting?: boolean
  /** In the queue it was placed in at time 0. */
  placed?: boolean
  /** The last moment it was sent away, and how often at that moment. */
  sentAt?: { time: number; times: number }
  /** Handle time still to do after being stopped at a shift-end cut-off. */
  remaining?: number
  /** Changes whenever service starts or stops, so stale events can be ignored. */
  serviceToken: number
  /** When the current service is due to finish. */
  serviceEnd: number
  /** When the current service started. */
  serviceStart: number
  /** Set while the item is in a chase loop: the route that started it and the round. */
  chase?: { route: Route; round: number }
  /** The current visit is a chase contact, not normal work at the step. */
  chaseContact?: boolean
  /** Full handle time drawn for the current visit. */
  visitHandle?: number
  /** Set on children: the item that spawned this one. */
  parent?: WorkItem
  /** Set while this item waits for its children. */
  join?: JoinWait
  /** Set on children: the parent's join this child counts towards (none if it need not wait). */
  parentJoin?: JoinWait
  /** Set on a failure-demand contact: the work item it is about. */
  contactFor?: WorkItem
  /** Last update (creation or finished touch); failure demand escalates from here. */
  lastUpdate?: number
  /** Failure-demand contacts this item has made. */
  contacts?: number
  /** Set when the item leaves through an exit (stops its failure demand). */
  closed?: boolean
  /** Source or step the item last came from. */
  from: string
  /** Steps with an intake limit that this item has come to, by position; it is not new to them. */
  seenAt?: Set<number>
  /** Minutes up to `chargedTo`, by time bucket: 0 is touch time, the rest are the waits in order. */
  spent?: number[]
  chargedTo?: number
  /** Set while the item is held before a full step: how it was arriving, and since when. */
  hold?: { route: Route; afterWait: boolean; since: number }
}

/** A step's intake limit during a run. */
interface LimitState {
  cfg: IntakeLimit
  /** The working day or week being counted; see `IntakeCalendar`. */
  period: number
  used: number
  /** The one counted before it, for new staffing that makes an earlier day a working day. */
  previous?: { period: number; used: number }
  held: WorkItemQueue
  offered: number
  taken: number
  overLimit: number
  heldCount: number
  diverted: number
  heldTimeSum: number
  heldTimeCount: number
}

/** More than any real model sends one item away at one moment; past it, the run would never end. */
const MOST_SENT_AT_ONCE = 1000

/** Work a step sent away during a run. */
interface AwayState {
  whenClosed: number
  afterWait: number
  /** Of which placed in the queue at time 0. */
  fromStart: number
  waitSum: number
  waitCount: number
  cost: number
}

/** Which working day or week a moment counts toward, for an intake limit. */
class IntakeCalendar {
  private readonly length: number
  private readonly offset: number
  constructor(limit: IntakeLimit, private readonly roster: Roster | undefined, weekOffsetAtStart: number) {
    this.length = limit.per === 'day' ? MINUTES_PER_DAY : MINUTES_PER_WEEK
    this.offset = weekOffsetAtStart - (limit.dayStart ?? 0)
  }

  /** `t`, or when nobody is rostered then, the next moment somebody is. */
  workingTime(t: number): number {
    const { roster } = this
    if (roster === undefined) return t
    let at = t
    while (roster.capacityAt(at) === 0) at = roster.nextChangeAfter(at)
    return at
  }

  /**
   * Counts from the start of the minute. Shifts and days start on whole minutes, so this is
   * exact, where a fraction moved to the shift start could land a hair before it: the day before.
   */
  periodAt(t: number): number {
    return Math.floor((this.workingTime(Math.floor(t)) + this.offset) / this.length)
  }

  /** First moment of work in the period after the one `t` counts toward. */
  nextOpening(t: number): number {
    return this.workingTime((this.periodAt(t) + 1) * this.length - this.offset)
  }
}

interface JoinWait {
  /** Route to carry on along once the join rule is met. */
  route: Route
  /** Children needed before carrying on. */
  needed: number
  done: number
  startedAt: number
}

/** Running totals for one work type. */
interface TypeState {
  arrived: number
  placed: number
  spawned: number
  created: number
  turnedInto: number
  exited: Record<string, number>
  childrenExited: Record<string, number>
  waitingExternally: number
  waitingForChildren: number
  /** Held before a full step. */
  held: number
  timeInNetworkSum: number
  timeFromStartSum: number
  /** Items that turned into another included. */
  endedAfterWarmup: number
  /** Minutes of those items, by position in the run's time buckets. */
  spent: number[]
  /** By step position. */
  steps: { arrived: number; completed: number; startingQueue: number; waitSum: number; waitCount: number; started: number; handle: number; sentWhenClosed: number; leftAfterWait: number }[]
}

/** One side of a split team. */
interface Side {
  /** Its steps, by position. */
  steps: number[]
  /** Items in hand at them. */
  busy: number
  result: SplitSideResult
}

interface SplitState {
  slotMinutes: number
  /** The share by slot of the week. */
  percent: number[]
  /** The slot of the week in which the run starts. */
  firstSlot: number
  minutes: number[]
  chosen: Side
  rest: Side
}

/** The workers of one step, or of a team that several steps share. */
interface Crew {
  cfg: StepConfig | TeamConfig
  /** Goes up when its staffing changes, so that events of the old staffing are ignored. */
  version: number
  unlimited: boolean
  /** The steps they do, by position. */
  steps: number[]
  /** Undefined for fixed 24/7 staffing. */
  roster: Roster | undefined
  /** Workers on the roster right now (paid). */
  rostered: number
  /** Of which not absent. */
  present: number
  /** Present workers currently off work (breaks, meetings...). */
  offWork: number
  /** Workers available for work right now: present minus off work. */
  capacity: number
  /** Undefined when the step has no shrinkage. */
  presence: PresenceTracker | undefined
  offWorkProbability: number
  split: SplitState | undefined
  /** Workers with an item in hand, over all their steps. */
  busy: number
  busyArea: number
  capacityArea: number
  availableArea: number
  lateFinishArea: number
  absenceArea: number
  offWorkArea: number
  overrunArea: number
}

interface StepState {
  cfg: StepConfig
  crew: Crew
  /** The side of a split team that does it. */
  side: Side | undefined
  /** Place in the team's `priority`; the lowest goes first. */
  rank: number
  /** Handle time and routes by work type position. */
  behaviour: StepBehaviour[]
  limit: LimitState | undefined
  /** What was sent away. Absent when no type is ever sent away from here. */
  away: AwayState | undefined
  /** By work type position: when the step takes that work. Undefined means always. */
  openHours: (Roster | undefined)[]
  calendar: IntakeCalendar | undefined
  /** Items being worked on at this step. */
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
  chaseArrived: number
  chaseContacts: number
  chaseMinutes: number
  fdArrived: number
  fdHandled: number
  fdMinutes: number
  startingQueue: number
  arrived: number
  reworkArrived: number
  arrivedAfterWait: number
  completed: number
  waitSum: number
  waitCount: number
  waitSumRework: number
  waitCountRework: number
  busyArea: number
  lateFinishArea: number
  overrunArea: number
  numberArea: number
  completedAfterWarmup: number
  closed: number
  /** Whole-run totals (not cut by warm-up), used for the timeline. */
  busyAll: number
  capacityAll: number
  availableAll: number
  workableAll: number
  handleAll: number
  waitAll: number
  startedAll: number
}

function newSplit(split: TeamSplit, steps: StepConfig[], team: string, weekOffsetAtStart: number): SplitState {
  const percent = split.percent.flat()
  const slotMinutes = MINUTES_PER_WEEK / percent.length
  const zeros = (): number[] => percent.map(() => 0)
  const side = (chosen: boolean): Side => ({
    steps: steps.flatMap((s, i) => (s.team === team && split.steps.includes(s.id) === chosen ? [i] : [])),
    busy: 0,
    result: { people: zeros(), busy: zeros(), idle: zeros(), waiting: zeros() },
  })
  return { slotMinutes, percent, firstSlot: weekOffsetAtStart / slotMinutes, minutes: zeros(), chosen: side(true), rest: side(false) }
}

type Ev =
  | { kind: 'arrival'; source: number; version: number }
  | { kind: 'departure'; step: number; item: WorkItem; token: number }
  | { kind: 'cutoff'; step: number; item: WorkItem; token: number }
  | { kind: 'leave'; step: number; item: WorkItem; token: number }
  | { kind: 'shift'; crew: number; version: number }
  | { kind: 'shrinkage'; crew: number; version: number }
  | { kind: 'slot'; crew: number }
  | { kind: 'intake'; step: number; version: number; last?: boolean; extra?: boolean }
  | { kind: 'change'; change: ModelChange; last?: boolean }
  | { kind: 'return'; item: WorkItem; route: Route }
  | { kind: 'contact'; item: WorkItem }
  | { kind: 'period' }

/**
 * Expected visits per minute to each step (traffic equations), from mean source
 * rates and routing shares. Used to validate the engine and for quick estimates.
 * External waits on routes delay work but do not change these long-run rates. Chase
 * loops add their expected chase contacts to the chasing step's visits (a chase
 * contact is a visit, but it does not follow that step's routes).
 * A spawn adds its expected children to their start steps; the parent carries on too.
 * Failure-demand contacts are not included: they depend on how long work stays open.
 * Intake limits and work sent away (`SendAway`) are not included either: these are the rates as if
 * every step took all its work.
 */
export function trafficRates(model: NetworkModel, meanInterarrival: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of model.steps) out[s.id] = 0
  for (const { rates } of trafficRatesByType(model, meanInterarrival)) for (const s of model.steps) out[s.id] += rates[s.id]
  return out
}

/** `trafficRates` for each work type apart: one entry per type, or one without a `type` when the model has none. */
export function trafficRatesByType(model: NetworkModel, meanInterarrival: Record<string, number>): { type?: string; rates: Record<string, number> }[] {
  assertValid(model)
  const types = workTypesOf(model)
  const ids = model.steps.map((s) => s.id)
  const external = types.map((type) => {
    const into: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]))
    for (const src of model.sources) {
      const m = meanInterarrival[src.id]
      if (!(m > 0)) throw new Error(`trafficRates: mean interarrival for "${src.id}" must be > 0`)
      const share = mixOf(model, src).find((x) => x.type === type)?.share ?? 0
      for (const r of src.routes) into[r.to] += ((r.share / 100) / m) * (share / 100)
    }
    return into
  })
  // Every way work moves on: this fraction of the visits by a type to a step become visits by
  // `toType` to `to`.
  const moves: { type: number; step: string; toType: number; to: string; perVisit: number }[] = []
  /** Chase contacts are apart: the item goes back to waiting, it does not follow the chasing step's routes. */
  const contacts: typeof moves = []
  types.forEach((own, type) => model.steps.forEach((s) => {
    for (const r of stepBehaviour(s, own).routes) {
      const along = r.turnsInto?.map((m) => ({ toType: types.indexOf(m.type), part: m.share / 100 })) ?? [{ toType: type, part: 1 }]
      for (const { toType, part } of along) {
        const on = (list: typeof moves, to: string, perVisit: number): void => {
          if (ids.includes(to) && perVisit > 0) list.push({ type, step: s.id, toType, to, perVisit: (r.share / 100) * part * perVisit })
        }
        for (const c of r.spawn?.children ?? []) on(moves, c.to, meanChildCount(c))
        if (r.chase === undefined) {
          on(moves, r.to, 1)
          continue
        }
        const odds = chaseLoopOdds(r.chase)
        on(moves, r.to, 1 - odds.unanswered)
        on(moves, r.chase.giveUpTo, odds.unanswered)
        on(contacts, r.chase.by, odds.contacts)
      }
    }
  }))
  let rates = external
  for (let iter = 0; iter < 100_000; iter++) {
    const next = external.map((x) => ({ ...x }))
    for (const m of moves) next[m.toType][m.to] += rates[m.type][m.step] * m.perVisit
    const delta = Math.max(...next.flatMap((x, t) => ids.map((id) => Math.abs(x[id] - rates[t][id]))))
    rates = next
    // Work that multiplies has no steady rate.
    if (!Number.isFinite(delta)) break
    if (delta >= 1e-14) continue
    const visits = rates.map((x) => ({ ...x }))
    for (const c of contacts) visits[c.toType][c.to] += rates[c.type][c.step] * c.perVisit
    return types.map((type, t) => ({ ...(type === undefined ? {} : { type }), rates: visits[t] }))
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
  // Shrinkage draws come from their own stream and a step without shrinkage schedules no
  // extra events, so a model with NO_SHRINKAGE runs exactly as it did before shrinkage.
  const shrinkRng = createRng((cfg.seed ^ 0x5a17c0de) >>> 0)
  const events = new EventQueue<Ev>()
  const stepIndex = new Map(model.steps.map((s, i) => [s.id, i]))
  const typeIds = workTypesOf(model)
  const typeIndex = new Map(typeIds.map((t, i) => [t, i]))
  // In the order of the steps, so that steps without teams draw absences as they always did.
  const crews: Crew[] = []
  const crewOfTeam = new Map<string, Crew>()
  const newCrew = (c: StepConfig | TeamConfig): Crew => {
    const unlimited = 'unlimited' in c && c.unlimited === true
    const roster = c.shifts ? compileRoster(c.shifts, weekOffsetAtStart) : undefined
    const totals = shrinkageTotals(unlimited ? NO_SHRINKAGE : effectiveShrinkage(model, c))
    const rostered = roster ? roster.capacityAt(0) : unlimited ? 0 : (c.servers as number)
    const crew: Crew = {
      cfg: c, version: 0, unlimited, steps: [], roster, rostered, present: rostered, offWork: 0,
      capacity: unlimited ? Infinity : rostered,
      presence: totals.totalPercent > 0
        ? new PresenceTracker(c, weekOffsetAtStart, totals.absenceProbability, totals.offWorkProbability > 0)
        : undefined,
      offWorkProbability: totals.offWorkProbability,
      split: 'split' in c && c.split !== undefined ? newSplit(c.split, model.steps, c.id, weekOffsetAtStart) : undefined,
      busy: 0, busyArea: 0, capacityArea: 0, availableArea: 0, lateFinishArea: 0, absenceArea: 0, offWorkArea: 0, overrunArea: 0,
    }
    crews.push(crew)
    return crew
  }
  const crewOf = (s: StepConfig): Crew => {
    if (s.team === undefined) return newCrew(s)
    let crew = crewOfTeam.get(s.team)
    if (crew === undefined) {
      crew = newCrew(model.teams!.find((t) => t.id === s.team)!)
      crewOfTeam.set(s.team, crew)
    }
    return crew
  }
  const rankIn = (c: StepConfig | TeamConfig, id: string): number => {
    const place = ('priority' in c && c.priority?.indexOf(id)) as number | undefined | false
    return typeof place === 'number' && place >= 0 ? place : Infinity
  }
  const steps: StepState[] = model.steps.map((s, i) => {
    const crew = crewOf(s)
    crew.steps.push(i)
    const newQueue = (): WorkItemQueue => (s.queueOrder === 'oldest-at-step' ? new Fifo<WorkItem>() : new OldestWorkItemHeap())
    return {
      cfg: s,
      crew,
      side: crew.split && (crew.split.chosen.steps.includes(i) ? crew.split.chosen : crew.split.rest),
      rank: rankIn(crew.cfg, s.id),
      behaviour: typeIds.map((t) => stepBehaviour(s, t)),
      limit: s.intakeLimit && {
        cfg: s.intakeLimit, period: -Infinity, used: 0, held: newQueue(),
        offered: 0, taken: 0, overLimit: 0, heldCount: 0, diverted: 0, heldTimeSum: 0, heldTimeCount: 0,
      },
      away: typeIds.some((t) => stepBehaviour(s, t).sendAway) ? { whenClosed: 0, afterWait: 0, fromStart: 0, waitSum: 0, waitCount: 0, cost: 0 } : undefined,
      openHours: typeIds.map((t) => {
        const hours = stepBehaviour(s, t).sendAway?.openHours
        return hours && compileOpenHours(hours, weekOffsetAtStart)
      }),
      calendar: s.intakeLimit && new IntakeCalendar(s.intakeLimit, crew.roster, weekOffsetAtStart),
      busy: 0,
      firstPass: newQueue(),
      rework: newQueue(),
      resume: [],
      inService: new Map<number, WorkItem>(),
      cutOffs: 0,
      chaseArrived: 0,
      chaseContacts: 0,
      chaseMinutes: 0,
      fdArrived: 0,
      fdHandled: 0,
      fdMinutes: 0,
      startingQueue: 0,
      arrived: 0,
      reworkArrived: 0,
      arrivedAfterWait: 0,
      completed: 0,
      closed: 0,
      waitSum: 0,
      waitCount: 0,
      waitSumRework: 0,
      waitCountRework: 0,
      busyArea: 0,
      lateFinishArea: 0,
      overrunArea: 0,
      numberArea: 0,
      completedAfterWarmup: 0,
      busyAll: 0,
      capacityAll: 0,
      availableAll: 0,
      workableAll: 0,
      handleAll: 0,
      waitAll: 0,
      startedAll: 0,
    }
  })
  const exited: Record<string, number> = {}
  for (const e of model.exits) exited[e] = 0

  // Types come from their own random stream, so types that all behave alike leave the run
  // exactly as it is without types.
  const typeRng = createRng((cfg.seed ^ 0x7e9e5a1d) >>> 0)
  const indexed = (mix: { type: string | undefined; share: number }[]): { index: number; share: number }[] =>
    mix.map((m) => ({ index: typeIndex.get(m.type) as number, share: m.share }))
  const mixes = model.sources.map((src) => indexed(mixOf(model, src)))
  const pickType = (mix: { index: number; share: number }[]): number => (mix.length === 1 ? mix[0].index : pickByShare(mix, typeRng).index)
  const noExits = (): Record<string, number> => Object.fromEntries(model.exits.map((e) => [e, 0]))
  const types: TypeState[] = typeIds.map(() => ({
    arrived: 0, placed: 0, spawned: 0, created: 0, turnedInto: 0, exited: noExits(), childrenExited: noExits(),
    waitingExternally: 0, waitingForChildren: 0, held: 0, timeInNetworkSum: 0, timeFromStartSum: 0, endedAfterWarmup: 0, spent: [],
    steps: steps.map(() => ({ arrived: 0, completed: 0, startingQueue: 0, waitSum: 0, waitCount: 0, started: 0, handle: 0, sentWhenClosed: 0, leftAfterWait: 0 })),
  }))

  let now = 0
  let lastT = 0
  let nextId = 0
  let arrived = 0
  let timeInNetworkSum = 0
  let reworkSum = 0
  let exitedAfterWarmup = 0
  let waitingExternally = 0
  /** Items held before full steps right now. */
  let held = 0
  const chase: ChaseSummary = { started: 0, responded: 0, movedOnUnanswered: 0 }
  const start = { placed: 0, exited: 0, exitedAfterWarmup: 0, timeToExitSum: 0, timeInNetworkSum: 0 }
  const arrivedBySource = model.sources.map(() => 0)
  // Spawn and join.
  const hasTurnsInto = steps.some((s) => s.behaviour.some((b) => b.routes.some((r) => r.turnsInto !== undefined)))
  const hasSpawn = steps.some((s) => s.behaviour.some((b) => b.routes.some((r) => r.spawn !== undefined)))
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

  // Where time goes. Each item's time is charged to one bucket at a time, whenever what is
  // happening to it changes, so the buckets always add up to its time in the network.
  const TOUCH = 0, QUEUE = 1
  const waitBuckets: Omit<WaitTime, 'minutes'>[] = [{ kind: 'queue', party: model.ownParty }]
  const bucketOf = (label: WaitLabel | undefined): number => {
    const known = waitBuckets.findIndex((b) => b.kind === 'outside' && b.party === label?.party && b.reason === label?.reason)
    return 1 + (known >= 0 ? known : waitBuckets.push({ kind: 'outside', party: label?.party, reason: label?.reason }) - 1)
  }
  /** Where time in hand at each step goes. */
  const workBucket = steps.map((s) => (s.cfg.unlimited ? bucketOf(s.cfg.doneBy) : TOUCH))
  const waitBucket = new Map<Route | ChildSpec, number>()
  for (const s of steps) for (const b of s.behaviour) for (const r of [...b.routes, ...(b.sendAway?.routes ?? [])]) {
    for (const x of [r, ...(r.spawn?.children ?? [])]) if (x.wait !== undefined) waitBucket.set(x, bucketOf(x.waitingOn))
  }
  /** Charges the time since the last change. Status contacts and starting inventory are not in the split. */
  const charge = (item: WorkItem, bucket: number): void => {
    if (item.contactFor || item.starting) return
    const spent = (item.spent ??= [])
    spent[bucket] = (spent[bucket] ?? 0) + now - (item.chargedTo ?? item.createdAt)
    item.chargedTo = now
  }
  /** Minutes of all items finished after warm-up, by bucket. */
  const spentSum: number[] = []
  const addSpent = (to: number[], from: number[]): void => from.forEach((minutes, bucket) => { to[bucket] = (to[bucket] ?? 0) + minutes })
  const timeSplit = (spent: number[], finished: number): TimeSplit => {
    const mean = (bucket: number): number => (finished ? (spent[bucket] ?? 0) / finished : NaN)
    return {
      finished,
      touch: mean(TOUCH),
      waits: waitBuckets.map((b, i) => ({ ...b, minutes: mean(i + 1) })),
    }
  }

  // Failure demand has its own random stream and draws nothing from the main one, so a
  // model without it (or at rate 0) runs exactly as before. Switched on, contacts still
  // change the order of later events, so the rest of the run differs in its details.
  const fd = model.failureDemand !== undefined && model.failureDemand.perItemPerMinute > 0 ? model.failureDemand : undefined
  const fdRng = createRng((cfg.seed ^ 0xfa11de3d) >>> 0)
  const fdStep = fd ? (stepIndex.get(fd.handledBy) as number) : -1
  // Contacts are drawn by thinning: candidates come at the highest rate the item can
  // reach, and each is kept with chance (rate now / highest rate). The rate then depends
  // on the time since the last update at the moment of the candidate, so an update never
  // needs the item's pending event moved, and each open item has one pending event.
  const fdPeakRate = fd ? fd.perItemPerMinute * Math.max(1, fd.escalationFactor ?? 1) : 0
  let fdContacts = 0
  let fdOpen = 0
  let fdNextId = 0
  let contactsSumAfterWarmup = 0

  // Timeline: at each period boundary, record the change in the running totals.
  const timeline: NetworkTimeline | undefined = bucket === undefined ? undefined : {
    bucketMinutes: bucket,
    periodEnd: [],
    arrivedBySource: Object.fromEntries(model.sources.map((s) => [s.id, []])),
    exited: Object.fromEntries(model.exits.map((e) => [e, []])),
    openAtEnd: [],
    waitingExternallyAtEnd: [],
    steps: Object.fromEntries(model.steps.map((s) => [s.id, {
      ...(s.intakeLimit?.whenFull === 'hold' ? { heldAtEnd: [] } : {}),
      ...(typeIds.some((t) => stepBehaviour(s, t).sendAway?.afterWait) ? { leftAfterWait: [], leftFromStart: [] } : {}),
      arrived: [], completed: [], waitingAtEnd: [], inServiceAtEnd: [],
      busyMinutes: [], rosteredMinutes: [], availableMinutes: [], workableMinutes: [], handleMinutes: [], waitMinutes: [], started: [],
    }])),
    ...(hasSpawn ? { children: { spawned: [], exited: [], waitingForChildrenAtEnd: [] } } : {}),
  }
  const prevChildren = { spawned: 0, exited: 0 }
  const prevSource = model.sources.map(() => 0)
  const prevExit: Record<string, number> = Object.fromEntries(model.exits.map((e) => [e, 0]))
  const prevStep = model.steps.map(() => ({ arrived: 0, completed: 0, busy: 0, capacity: 0, available: 0, workable: 0, handle: 0, wait: 0, started: 0, leftAfterWait: 0, leftFromStart: 0 }))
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
    let open = waitingExternally + waitingForChildren + held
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
      out.availableMinutes.push(s.availableAll - prev.available)
      out.workableMinutes.push(s.workableAll - prev.workable)
      out.handleMinutes.push(s.handleAll - prev.handle)
      out.waitMinutes.push(s.waitAll - prev.wait)
      out.started.push(s.startedAll - prev.started)
      if (s.limit) out.heldAtEnd?.push(s.limit.held.length)
      if (s.away) {
        out.leftAfterWait?.push(s.away.afterWait - prev.leftAfterWait)
        out.leftFromStart?.push(s.away.fromStart - prev.leftFromStart)
      }
      prevStep[i] = { arrived: s.arrived, completed: s.completed, busy: s.busyAll, capacity: s.capacityAll, available: s.availableAll, workable: s.workableAll, handle: s.handleAll, wait: s.waitAll, started: s.startedAll, leftAfterWait: s.away?.afterWait ?? 0, leftFromStart: s.away?.fromStart ?? 0 }
    })
    // Contacts sit in step queues but are not open work items.
    tl.openAtEnd.push(open - fdOpen)
    tl.waitingExternallyAtEnd.push(waitingExternally)
  }

  /** The slot of the week at `now`. Between two events it can't change. */
  const slotNow = (split: SplitState): number => (split.firstSlot + Math.floor(now / split.slotMinutes)) % split.percent.length

  /** Available workers that the split gives a side right now. */
  const sidePeople = (c: Crew, split: SplitState, side: Side): number => {
    const chosen = Math.round((c.capacity * split.percent[slotNow(split)]) / 100)
    return side === split.chosen ? chosen : c.capacity - chosen
  }

  /**
   * Items a side can have in hand right now. Someone still finishing an item of the other
   * side can't be in two places, so it may be less than its people.
   */
  const sideRoom = (c: Crew, split: SplitState, side: Side): number =>
    Math.max(0, Math.min(sidePeople(c, split, side), c.capacity - (c.busy - side.busy)))

  const measureSplit = (c: Crew, split: SplitState, dt: number): void => {
    const slot = slotNow(split)
    split.minutes[slot] += dt
    for (const side of [split.chosen, split.rest]) {
      const r = side.result
      r.people[slot] += sidePeople(c, split, side) * dt
      r.busy[slot] += side.busy * dt
      r.idle[slot] += Math.max(0, sideRoom(c, split, side) - side.busy) * dt
      r.waiting[slot] += side.steps.reduce((n, si) => n + steps[si].firstPass.length + steps[si].rework.length + steps[si].resume.length, 0) * dt
    }
  }

  const advance = (t: number): void => {
    if (bucket !== undefined && t > lastT) {
      const dtAll = t - lastT
      for (const s of steps) {
        s.busyAll += s.busy * dtAll
        // An unlimited step has exactly as many workers as it has items in hand.
        const c = s.crew
        const capacity = c.unlimited ? c.busy : c.capacity
        s.capacityAll += (c.unlimited ? c.busy : c.rostered) * dtAll
        s.availableAll += capacity * dtAll
        if (c.split && s.side) {
          s.workableAll += (Math.max(s.side.busy, sideRoom(c, c.split, s.side)) - (s.side.busy - s.busy)) * dtAll
        } else s.workableAll += (Math.max(c.busy, capacity) - (c.busy - s.busy)) * dtAll
      }
    }
    const from = Math.max(lastT, warmup)
    const to = Math.max(t, warmup)
    if (to > from) {
      const dt = to - from
      for (const c of crews) {
        const rostered = c.unlimited ? c.busy : c.rostered
        const capacity = c.unlimited ? c.busy : c.capacity
        const onRoster = Math.min(c.busy, rostered)
        const lateFinish = Math.max(0, onRoster - capacity)
        c.busyArea += onRoster * dt
        c.overrunArea += (c.busy - onRoster) * dt
        c.capacityArea += rostered * dt
        c.availableArea += capacity * dt
        c.lateFinishArea += lateFinish * dt
        c.absenceArea += (c.rostered - c.present) * dt
        c.offWorkArea += c.offWork * dt
        if (c.split) measureSplit(c, c.split, dt)
        if (c.busy === 0) continue
        // Which of a team's workers do overtime is not modelled, so its steps share it by the
        // work in hand. A step with its own workers gets all of it.
        for (const si of c.steps) {
          const s = steps[si]
          s.busyArea += ((s.busy * onRoster) / c.busy) * dt
          s.overrunArea += ((s.busy * (c.busy - onRoster)) / c.busy) * dt
          s.lateFinishArea += ((s.busy * lateFinish) / c.busy) * dt
        }
      }
      for (const s of steps) {
        s.numberArea += (s.busy + s.firstPass.length + s.rework.length + s.resume.length) * dt
      }
    }
    lastT = t
  }

  const changeInHand = (s: StepState, by: 1 | -1): void => {
    s.busy += by
    s.crew.busy += by
    if (s.side) s.side.busy += by
  }

  const startService = (si: number, item: WorkItem): void => {
    const s = steps[si]
    changeInHand(s, 1)
    // Nothing queues at an unlimited step; work held before it waits on whoever does it.
    charge(item, s.cfg.unlimited ? workBucket[si] : QUEUE)
    const resumed = item.remaining !== undefined
    // A status contact is not a work item, so it is left out of the work type's figures.
    const typeStep = item.contactFor ? undefined : types[item.type].steps[si]
    // Wait is measured up to the first start; time parked after a cut-off is not counted.
    if (!resumed) {
      s.waitAll += now - item.enteredStepAt
      s.startedAll++
      if (typeStep) typeStep.started++
      if (now >= warmup) {
        const wait = now - item.enteredStepAt
        s.waitSum += wait
        s.waitCount++
        if (typeStep) {
          typeStep.waitSum += wait
          typeStep.waitCount++
        }
        if (item.isRework) {
          s.waitSumRework += wait
          s.waitCountRework++
        }
      }
    }
    // A resumed item uses its remaining time and draws no random number.
    let duration: number
    if (resumed) duration = item.remaining as number
    else {
      if (item.contactFor) duration = (fd as FailureDemand).contact(fdRng)
      else duration = item.chaseContact ? (item.chase as { route: Route }).route.chase!.contact(rng) : s.behaviour[item.type].service(rng)
      item.visitHandle = duration
      s.handleAll += duration
      if (typeStep) typeStep.handle += duration
    }
    item.remaining = undefined
    item.serviceToken++
    item.serviceStart = now
    item.serviceEnd = now + duration
    s.inService.set(item.id, item)
    events.schedule(item.serviceEnd, { kind: 'departure', step: si, item, token: item.serviceToken })
  }

  const isFree = (c: Crew): boolean => c.busy < c.capacity

  /** The item `nextInQueue` would take from a step, stopped work aside. */
  const peekQueue = (s: StepState): WorkItem | undefined => s.rework.peek() ?? s.firstPass.peek()

  /** Below 0 when the team puts the first step before the second, 0 when it makes no difference. */
  const rankLead = (a: number, b: number): number => (steps[a].rank === steps[b].rank ? 0 : steps[a].rank - steps[b].rank)

  /** The steps that a free worker may go to: with a split, those of a side with someone to spare. */
  const openSteps = (c: Crew): number[] => {
    if (!c.split) return c.steps
    const { chosen, rest } = c.split
    const chosenOpen = chosen.busy < sideRoom(c, c.split, chosen)
    const restOpen = rest.busy < sideRoom(c, c.split, rest)
    if (chosenOpen && restOpen) return c.steps
    return chosenOpen ? chosen.steps : restOpen ? rest.steps : []
  }

  /** The step that a free worker goes to next; undefined when nothing is waiting. See `TeamConfig`. */
  const nextStep = (c: Crew): number | undefined => {
    if (c.steps.length === 1) return c.steps[0]
    let best: number | undefined
    let first: WorkItem | undefined
    const open = openSteps(c)
    for (const si of open) {
      const stopped = steps[si].resume[0]
      if (!stopped) continue
      // Work is often stopped at the same moment. Then it goes in the order of any other work.
      const lead = first === undefined || best === undefined
        ? -1
        : stopped.enteredStepAt - first.enteredStepAt || rankLead(si, best) || (isOlder(stopped, first) ? -1 : 1)
      if (lead < 0) [best, first] = [si, stopped]
    }
    if (best !== undefined) return best
    for (const si of open) {
      const item = peekQueue(steps[si])
      if (!item) continue
      const lead = best === undefined ? -1 : rankLead(si, best)
      if (lead < 0 || (lead === 0 && isOlder(item, first as WorkItem))) [best, first] = [si, item]
    }
    return best
  }

  const nextInQueue = (s: StepState): WorkItem | undefined => {
    if (s.resume.length > 0) return s.resume.shift()
    if (s.cfg.queueOrder === 'rework-first') return s.rework.shift() ?? s.firstPass.shift()
    // oldest-first / oldest-at-step: a single queue is kept in `firstPass`.
    return s.firstPass.shift()
  }

  /**
   * Recomputes who is available. Absence is drawn per shift; off-work time is
   * redrawn only when `redrawOffWork` (at block and shift boundaries).
   */
  const refreshCapacity = (s: Crew, redrawOffWork: boolean): void => {
    s.rostered = s.roster ? s.roster.capacityAt(now) : (s.cfg.servers as number)
    if (!s.presence) {
      s.present = s.rostered
      s.offWork = 0
    } else {
      s.present = s.presence.presentAt(now, shrinkRng)
      s.offWork = redrawOffWork ? binomial(s.present, s.offWorkProbability, shrinkRng) : Math.min(s.offWork, s.present)
    }
    s.capacity = s.present - s.offWork
  }

  /** Teams with several steps that have work to choose from, once this moment is over. */
  const choosing = new Set<Crew>()

  /** Starts an item if a worker is free, or puts it in the queue. */
  const startOrQueue = (si: number, item: WorkItem): void => {
    const s = steps[si]
    const shared = s.crew.steps.length > 1
    if (!shared && isFree(s.crew)) {
      startService(si, item)
      return
    }
    if (item.isRework && s.cfg.queueOrder === 'rework-first') s.rework.push(item)
    else s.firstPass.push(item)
    if (shared) choosing.add(s.crew)
  }

  // Work that is sent away has its own random stream, so a model without it runs exactly as before.
  const awayRng = createRng((cfg.seed ^ 0x0ff10ad5) >>> 0)
  /** Items whose longest wait is over. They leave once this moment is over, unless someone started on them. */
  let leaving: { step: number; item: WorkItem; token: number }[] = []

  /** An item starts at a step or joins its queue, where it may not wait for ever. */
  const startOrWait = (si: number, item: WorkItem): void => {
    const token = item.serviceToken
    startOrQueue(si, item)
    const longest = steps[si].behaviour[item.type].sendAway?.afterWait
    if (longest === undefined || item.serviceToken !== token) return
    const wait = longest(awayRng)
    if (!(wait >= 0)) throw new Error(`sendAway at "${steps[si].cfg.id}": afterWait must be 0 or more (got ${wait})`)
    if (wait < Infinity) events.schedule(now + wait, { kind: 'leave', step: si, item, token })
  }

  const sendAway = (si: number, item: WorkItem): void => {
    const s = steps[si]
    const { routes, costPerItem } = s.behaviour[item.type].sendAway as SendAway
    ;(s.away as AwayState).cost += costPerItem ?? 0
    item.from = s.cfg.id
    // Steps that take no time could pass an item round without the clock moving.
    item.sentAt = item.sentAt?.time === now ? { time: now, times: item.sentAt.times + 1 } : { time: now, times: 1 }
    if (item.sentAt.times > MOST_SENT_AT_ONCE) throw new Error(`sendAway at "${s.cfg.id}": the same work is sent round and round in no time`)
    const route = pickByShare(routes, awayRng)
    if (route.wait === undefined) {
      enter(item, route, false)
      return
    }
    const wait = route.wait(awayRng)
    if (!(wait > 0)) throw new Error(`sendAway at "${s.cfg.id}": the wait on a route must be more than 0 (got ${wait})`)
    waitExternally(item, route, now + wait)
  }

  /** Sends away the items that nobody started on in time. */
  const leaveQueues = (): void => {
    const due = leaving
    leaving = []
    for (const { step: si, item, token } of due) {
      if (item.serviceToken !== token) continue
      item.serviceToken++
      const s = steps[si]
      const away = s.away as AwayState
      ;(item.isRework && s.cfg.queueOrder === 'rework-first' ? s.rework : s.firstPass).remove(item)
      charge(item, QUEUE)
      away.afterWait++
      if (item.placed) away.fromStart++
      item.placed = false
      types[item.type].steps[si].leftAfterWait++
      if (now >= warmup) {
        away.waitSum += now - item.enteredStepAt
        away.waitCount++
      }
      sendAway(si, item)
    }
  }

  /** Free workers take waiting work: now, or at the end of this moment for a team with several steps. */
  const offerWork = (c: Crew): void => {
    if (c.steps.length > 1) choosing.add(c)
    else startWaitingWork(c)
  }

  const startWaitingWork = (c: Crew): void => {
    while (isFree(c)) {
      const si = nextStep(c)
      const next = si === undefined ? undefined : nextInQueue(steps[si])
      if (next === undefined) break
      startService(si as number, next)
    }
  }

  /** Counts an item that ended, after warm-up, in the times of its type. */
  const countTime = (item: WorkItem): void => {
    const type = types[item.type]
    type.timeInNetworkSum += now - item.createdAt
    type.timeFromStartSum += now - (item.chainFrom ?? item.createdAt)
    type.endedAfterWarmup++
    if (item.spent) addSpent(type.spent, item.spent)
  }

  /** Ends an item and creates the one that takes its place. */
  const turnInto = (item: WorkItem, mix: { index: number; share: number }[]): WorkItem => {
    item.closed = true
    types[item.type].turnedInto++
    if (item.parent === undefined && !item.starting && now >= warmup) countTime(item)
    const type = pickType(mix)
    types[type].created++
    const next: WorkItem = {
      id: nextId++, type, createdAt: now, chainFrom: item.chainFrom ?? item.createdAt, enteredStepAt: now, isRework: false, reworkCount: item.reworkCount,
      serviceToken: 0, serviceEnd: 0, serviceStart: 0, lastUpdate: now, from: item.from, lastWorkedAt: item.lastWorkedAt,
      ...(item.starting && { starting: true }),
      // A child's time becomes its parent's, so it carries on from the child it replaces.
      ...(item.parent ? { parent: item.parent, parentJoin: item.parentJoin, spent: item.spent, chargedTo: item.chargedTo } : { contacts: item.contacts }),
    }
    item.becameItem = next
    if (fd && !item.parent) scheduleCandidate(next)
    return next
  }

  const send = (arriving: WorkItem, route: Route): void => {
    const item = route.turnsInto === undefined ? arriving : turnInto(arriving, indexed(route.turnsInto))
    if (route.spawn !== undefined) spawnChildren(item, route, route.spawn)
    else proceed(item, route)
  }

  /** Puts an item into an external wait, at the end of which it comes back along the route. */
  const waitExternally = (item: WorkItem, route: Route, until: number): void => {
    waitingExternally++
    types[item.type].waitingExternally++
    events.schedule(until, { kind: 'return', item, route })
  }

  /** Moves an item along a route: through its external wait, if any, then on. */
  const proceed = (item: WorkItem, route: Route): void => {
    if (route.wait !== undefined) {
      if (route.chase !== undefined) {
        chase.started++
        item.chase = { route, round: 1 }
      }
      waitExternally(item, route, now + route.wait(rng))
      return
    }
    enter(item, route, false)
  }

  /** End of a chase round: responded, chase again, or move on unanswered. */
  const endChaseRound = (item: WorkItem, route: Route): void => {
    const c = route.chase as ChaseLoop
    const state = item.chase as { route: Route; round: number }
    if (rng.next() * 100 < c.responsePercent) {
      chase.responded++
      item.chase = undefined
      enter(item, route, true)
    } else if (state.round < c.attempts) {
      const si = stepIndex.get(c.by) as number
      const s = steps[si]
      item.chaseContact = true
      item.enteredStepAt = now
      item.isRework = false
      s.arrived++
      types[item.type].steps[si].arrived++
      s.chaseArrived++
      startOrQueue(si, item)
    } else {
      chase.movedOnUnanswered++
      item.chase = undefined
      enter(item, { to: c.giveUpTo, share: 0 }, true)
    }
  }

  // Each child spec is sent along a route of its own (start step or exit, optional wait).
  const childRoutes = new Map<ChildSpec, Route>()
  const childRoute = (c: ChildSpec): Route => {
    let r = childRoutes.get(c)
    if (r === undefined) {
      r = { to: c.to, share: 100, ...(c.wait !== undefined ? { wait: c.wait } : {}) }
      childRoutes.set(c, r)
      if (c.wait !== undefined) waitBucket.set(r, waitBucket.get(c) as number)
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
    types[parent.type].waitingForChildren++
    startChildren(parent, join, sp, counts)
  }

  const startChildren = (parent: WorkItem, join: JoinWait, sp: SpawnConfig, counts: number[]): void => {
    sp.children.forEach((c, i) => {
      for (let k = 0; k < counts[i]; k++) {
        spawned++
        types[parent.type].spawned++
        const child: WorkItem = {
          id: nextId++, type: parent.type, createdAt: now, enteredStepAt: now, isRework: false, reworkCount: 0,
          serviceToken: 0, serviceEnd: 0, serviceStart: 0, parent, parentJoin: join, from: parent.from,
        }
        proceed(child, childRoute(c))
      }
    })
  }

  const leave = (item: WorkItem, exit: string): void => {
    const parent = item.parent
    const type = types[item.type]
    if (parent === undefined) {
      exited[exit]++
      type.exited[exit]++
      item.closed = true
      if (item.lastWorkedAt !== undefined) steps[item.lastWorkedAt].closed++
      if (item.starting) {
        start.exited++
        if (now >= warmup) {
          start.exitedAfterWarmup++
          start.timeToExitSum += now
          start.timeInNetworkSum += now - (item.chainFrom ?? item.createdAt)
        }
      } else if (now >= warmup) {
        timeInNetworkSum += now - item.createdAt
        reworkSum += item.reworkCount
        contactsSumAfterWarmup += item.contacts ?? 0
        exitedAfterWarmup++
        // Work sent straight to an exit spent no time on anything.
        if (item.spent) addSpent(spentSum, item.spent)
        countTime(item)
      }
      return
    }
    childrenExited[exit]++
    type.childrenExited[exit]++
    childrenExitedTotal++
    if (now >= warmup) {
      childTimeSum += now - (item.chainFrom ?? item.createdAt)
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
      // This child was started when the parent began to wait, so its time is the parent's wait.
      // The time of the items it took the place of is part of it.
      if (item.spent) addSpent((parent.spent ??= []), item.spent)
      parent.chargedTo = now
      waitingForChildren--
      types[parent.type].waitingForChildren--
      joined++
      if (now >= warmup) {
        joinWaitSum += now - join.startedAt
        joinWaitCount++
      }
      proceed(parent, join.route)
    }
  }

  /** An item arrives at the end of a route: at an exit, or at a step, whose limit may stop it. */
  const enter = (item: WorkItem, route: Route, afterWait: boolean): void => {
    const si = stepIndex.get(route.to)
    if (si === undefined) {
      leave(item, route.to)
      return
    }
    if (steps[si].openHours[item.type]?.capacityAt(now) === 0) {
      ;(steps[si].away as AwayState).whenClosed++
      types[item.type].steps[si].sentWhenClosed++
      sendAway(si, item)
      return
    }
    const l = steps[si].limit
    if (l !== undefined && !item.seenAt?.has(si)) {
      l.offered++
      ;(item.seenAt ??= new Set()).add(si)
      startPeriod(si)
      // Work already held goes first, also in a period that has not opened yet.
      const full = l.held.length > 0 || l.used >= l.cfg.count
      if (full && l.cfg.whenFull === 'hold') {
        item.hold = { route, afterWait, since: now }
        l.held.push(item)
        l.heldCount++
        held++
        types[item.type].held++
        return
      }
      if (full && l.cfg.whenFull === 'divert') {
        l.diverted++
        item.from = steps[si].cfg.id
        enter(item, { to: l.cfg.divertTo as string, share: 0 }, afterWait)
        return
      }
      if (full) l.overLimit++
      countIn(si)
    }
    joinStep(item, si, route, afterWait)
  }

  /** Starts counting afresh when `now` belongs to a later working day or week. */
  const startPeriod = (si: number): void => {
    const s = steps[si]
    const l = s.limit as LimitState
    const period = (s.calendar as IntakeCalendar).periodAt(now)
    if (period <= l.period) return
    l.previous = { period: l.period, used: l.used }
    l.period = period
    l.used = 0
  }

  /** Uses up one place of the limit. */
  const countIn = (si: number): void => {
    const l = steps[si].limit as LimitState
    l.used++
    l.taken++
  }

  /** A new working day or week: lets in held work, up to the limit. */
  const letIn = (si: number): void => {
    const l = steps[si].limit as LimitState
    startPeriod(si)
    while (l.used < l.cfg.count) {
      const item = l.held.shift()
      if (item === undefined) break
      const { route, afterWait, since } = item.hold as NonNullable<WorkItem['hold']>
      item.hold = undefined
      held--
      types[item.type].held--
      if (now >= warmup) {
        l.heldTimeSum += now - since
        l.heldTimeCount++
      }
      countIn(si)
      joinStep(item, si, route, afterWait)
    }
  }

  /** An item joins a step: someone starts on it, or it waits in the queue. */
  const joinStep = (item: WorkItem, si: number, route: Route, afterWait: boolean): void => {
    const s = steps[si]
    item.enteredStepAt = now
    item.placed = false
    item.isRework = route.rework === true
    if (item.isRework) {
      item.reworkCount++
      s.reworkArrived++
    }
    if (afterWait) s.arrivedAfterWait++
    s.arrived++
    types[item.type].steps[si].arrived++
    startOrWait(si, item)
  }

  /** Starts an open item's failure demand: its first candidate contact. */
  const scheduleCandidate = (item: WorkItem): void => {
    events.schedule(now - Math.log(1 - fdRng.next()) / fdPeakRate, { kind: 'contact', item })
  }

  const makeContact = (about: WorkItem): void => {
    about.contacts = (about.contacts ?? 0) + 1
    fdContacts++
    fdOpen++
    const s = steps[fdStep]
    s.arrived++
    s.fdArrived++
    // Ordered by the age of the item it is about (like other work about that item).
    const c: WorkItem = {
      id: -++fdNextId, type: about.type, createdAt: about.createdAt, enteredStepAt: now, isRework: false, reworkCount: 0,
      serviceToken: 0, serviceEnd: 0, serviceStart: 0, contactFor: about, from: about.from,
    }
    startOrQueue(fdStep, c)
  }

  // Time of the next arrival from each source. Sources without a pattern draw exactly
  // as before, so existing models give identical results.
  const arrivalsOf = (src: Pick<SourceConfig, 'interarrival' | 'pattern'>): ((t: number) => number) => {
    if (src.pattern === undefined) {
      const gap = src.interarrival as Sampler
      return (t) => t + gap(rng)
    }
    const process = compileArrivalPattern(src.pattern, cfg.startDate)
    return (t) => process.next(t, rng)
  }
  const nextArrival = model.sources.map(arrivalsOf)
  const sourceVersion = model.sources.map(() => 0)
  const scheduleArrival = (source: number): void => {
    const t = nextArrival[source](now)
    if (t < Infinity) events.schedule(t, { kind: 'arrival', source, version: sourceVersion[source] })
  }
  model.sources.forEach((_src, i) => scheduleArrival(i))
  // First among the events of their moment, so that the second time round they come after the
  // others but before the opening of a new working day.
  for (const change of model.changes ?? []) events.schedule(change.at, { kind: 'change', change })
  // Shift changes draw no random numbers, so adding a roster never disturbs the arrival
  // and handle-time streams of an otherwise identical model.
  const scheduleShift = (c: Crew): void => {
    const t = c.roster?.nextChangeAfter(now) ?? Infinity
    if (t < Infinity) events.schedule(t, { kind: 'shift', crew: crews.indexOf(c), version: c.version })
  }
  crews.forEach(scheduleShift)
  // Period boundaries draw no random numbers either, so asking for a timeline never
  // changes what happens in the run. Only boundaries before the end are events: the
  // last period is closed after the loop, once every event at the end time has run
  // (a break or shift change exactly at the end would otherwise be missed).
  if (bucket !== undefined && bucket < cfg.duration) events.schedule(bucket, { kind: 'period' })
  // Held work is let in when a new working day or week starts. No random numbers here either.
  const scheduleOpening = (step: number): void => {
    const s = steps[step]
    if (s.limit?.cfg.whenFull === 'hold') events.schedule((s.calendar as IntakeCalendar).nextOpening(now), { kind: 'intake', step, version: s.crew.version })
  }
  steps.forEach((_s, i) => scheduleOpening(i))
  // Shrinkage: initial absences and off-work, then a change event at every shift and
  // off-work block boundary.
  const scheduleShrinkage = (c: Crew): void => {
    if (c.presence) events.schedule(c.presence.nextChangeAfter(now), { kind: 'shrinkage', crew: crews.indexOf(c), version: c.version })
  }
  for (const c of crews) {
    if (!c.presence) continue
    refreshCapacity(c, true)
    scheduleShrinkage(c)
  }
  // A run starts at midnight, so the slots of a split change at whole multiples of their length.
  crews.forEach((c, i) => {
    if (c.split) events.schedule(c.split.slotMinutes, { kind: 'slot', crew: i })
  })

  // Starting inventory. Ages and remaining waits come from their own random stream, so
  // they never shift the arrival and handle-time draws. Models without it are unchanged.
  if (model.startingInventory?.some((inv) => inv.count > 0)) {
    const startRng = createRng((cfg.seed ^ 0x1a7e57a7) >>> 0)
    const draw = (sampler: Sampler, what: string): number => {
      const v = sampler(startRng)
      if (!(v >= 0 && Number.isFinite(v))) throw new Error(`startingInventory: ${what} must be a finite number >= 0 (got ${v})`)
      return v
    }
    for (const inv of model.startingInventory) {
      const si = stepIndex.get(inv.at) as number
      const type = inv.type === undefined ? 0 : (typeIndex.get(inv.type) as number)
      for (let k = 0; k < inv.count; k++) {
        const age = inv.age ? draw(inv.age, 'age') : 0
        const item: WorkItem = {
          id: nextId++, type, createdAt: -age, enteredStepAt: 0, isRework: false, reworkCount: 0,
          starting: true, serviceToken: 0, serviceEnd: 0, serviceStart: 0, lastUpdate: 0, contacts: 0, from: inv.at,
          ...(steps[si].limit ? { seenAt: new Set([si]) } : {}),
        }
        start.placed++
        types[type].placed++
        if (fd) scheduleCandidate(item)
        if (inv.waitRemaining) {
          waitExternally(item, { to: inv.at, share: 100 }, draw(inv.waitRemaining, 'waitRemaining'))
        } else {
          const s = steps[si]
          s.startingQueue++
          types[type].steps[si].startingQueue++
          item.placed = true
          startOrWait(si, item)
        }
      }
    }
  }

  /**
   * Workers going off shift: any item that cannot finish within the cut-off is
   * stopped at the cut-off. Which items the leavers hold is not modelled, so the
   * longest-held items (oldest start, then lowest id) are taken as theirs.
   */
  const stopLeavers = (c: Crew, most = Infinity): void => {
    const over = Math.min(most, c.busy - c.capacity)
    if (over <= 0) return
    const cutoff = c.cfg.shiftEndCutoffMinutes ?? DEFAULT_SHIFT_END_CUTOFF_MINUTES
    const longestHeld = (at: number[]): { step: number; item: WorkItem }[] =>
      at.flatMap((step) => [...steps[step].inService.values()].map((item) => ({ step, item })))
        .sort((a, b) => a.item.serviceStart - b.item.serviceStart || a.item.id - b.item.id)
    // With a split, each side gives up only what it has beyond its own people.
    const split = c.split
    const held = (split
      ? [split.chosen, split.rest].flatMap((side) => longestHeld(side.steps).slice(0, Math.max(0, side.busy - sidePeople(c, split, side))))
          .sort((a, b) => a.item.serviceStart - b.item.serviceStart || a.item.id - b.item.id)
      : longestHeld(c.steps)).slice(0, over)
    for (const { step, item } of held) {
      if (item.serviceEnd > now + cutoff) {
        events.schedule(now + cutoff, { kind: 'cutoff', step, item, token: item.serviceToken })
      }
    }
  }

  /** Lets in held work when somebody is next at work, apart from the regular openings if `extra`. */
  const openWhenWorking = (step: number, extra?: true): void => {
    const s = steps[step]
    if (s.limit?.cfg.whenFull === 'hold') events.schedule((s.calendar as IntakeCalendar).workingTime(now), { kind: 'intake', step, version: s.crew.version, extra })
  }

  /** New staffing: events of the old one no longer count, and workers over the new number stop. */
  const changeStaffing = (c: Crew, { servers, shifts }: StaffingChange): void => {
    const before = c.rostered
    c.cfg = { ...c.cfg, servers, shifts }
    c.version++
    c.roster = shifts && compileRoster(shifts, weekOffsetAtStart)
    const totals = shrinkageTotals(effectiveShrinkage(model, c.cfg))
    if (c.presence) c.presence = new PresenceTracker(c.cfg, weekOffsetAtStart, totals.absenceProbability, totals.offWorkProbability > 0)
    refreshCapacity(c, true)
    scheduleShift(c)
    scheduleShrinkage(c)
    for (const si of c.steps) {
      const s = steps[si]
      if (!s.limit) continue
      s.calendar = new IntakeCalendar(s.limit.cfg, c.roster, weekOffsetAtStart)
      // Work that came after hours may have been counted toward a day that is no longer the next one.
      const period = s.calendar.periodAt(now)
      if (period < s.limit.period) {
        if (s.limit.previous?.period === period) s.limit.used += s.limit.previous.used
        s.limit.period = period
      }
      // The period that `now` counts toward may not have opened yet. If it has, this changes nothing.
      openWhenWorking(si)
    }
    // Someone who is only drawn onto a break or absent finishes the item in hand, as always.
    stopLeavers(c, Math.max(0, before - c.rostered))
  }

  const applyChange = (change: ModelChange): void => {
    for (const [id, arrivals] of Object.entries(change.sources ?? {})) {
      const i = model.sources.findIndex((src) => src.id === id)
      nextArrival[i] = arrivalsOf(arrivals)
      sourceVersion[i]++
      scheduleArrival(i)
    }
    const changesStaff = (x: StaffingChange): boolean => x.servers !== undefined || x.shifts !== undefined
    for (const [id, staffing] of Object.entries(change.teams ?? {})) {
      const crew = crewOfTeam.get(id)
      // A team without steps does nothing in a run.
      if (crew && changesStaff(staffing)) changeStaffing(crew, staffing)
    }
    for (const [id, own] of Object.entries(change.steps ?? {})) {
      const si = stepIndex.get(id) as number
      const s = steps[si]
      if (changesStaff(own)) changeStaffing(s.crew, own)
      s.behaviour = s.behaviour.map((b, i) => {
        const type = typeIds[i]
        const shared = type !== undefined && ownValue(s.cfg.byType, type)?.service !== undefined ? undefined : own.service
        return { ...b, service: (type === undefined ? undefined : ownValue(own.serviceByType, type)) ?? shared ?? b.service }
      })
      if (own.intakeCount !== undefined) {
        const l = s.limit as LimitState
        l.cfg = { ...l.cfg, count: own.intakeCount }
        openWhenWorking(si, true)
      }
    }
    // After every part of the change, so that nobody starts on work under half of it.
    crews.forEach(offerWork)
  }

  while (events.size > 0 || choosing.size > 0 || leaving.length > 0) {
    if ((choosing.size > 0 || leaving.length > 0) && !(events.size > 0 && (events.peekTime() as number) <= now)) {
      // Free workers choose first, so that an item leaves only when nobody could take it.
      if (choosing.size > 0) {
        const ready = [...choosing]
        choosing.clear()
        ready.forEach(startWaitingWork)
      } else leaveQueues()
      continue
    }
    if ((events.peekTime() as number) > cfg.duration) break
    const ev = events.pop()!
    advance(ev.time)
    now = ev.time
    const p = ev.payload
    if (p.kind === 'arrival') {
      if (p.version !== sourceVersion[p.source]) continue
      const src = model.sources[p.source]
      arrived++
      arrivedBySource[p.source]++
      const type = pickType(mixes[p.source])
      types[type].arrived++
      const item: WorkItem = {
        id: nextId++, type, createdAt: now, enteredStepAt: now, isRework: false, reworkCount: 0, serviceToken: 0, serviceEnd: 0,
        serviceStart: 0, lastUpdate: now, contacts: 0, from: src.id,
      }
      if (fd) scheduleCandidate(item)
      send(item, pickByShare(src.routes, rng))
      scheduleArrival(p.source)
    } else if (p.kind === 'departure') {
      if (p.token !== p.item.serviceToken) continue // stopped at a cut-off earlier
      const s = steps[p.step]
      charge(p.item, workBucket[p.step])
      s.inService.delete(p.item.id)
      changeInHand(s, -1)
      s.completed++
      if (now >= warmup) s.completedAfterWarmup++
      offerWork(s.crew)
      if (p.item.contactFor) {
        // A status contact ends here: it does not route on and is not an update.
        s.fdHandled++
        s.fdMinutes += p.item.visitHandle as number
        fdOpen--
        continue
      }
      types[p.item.type].steps[p.step].completed++
      // A finished touch (a chase contact included) is an update: it restarts the
      // failure-demand clock. Work on a child (e.g. an exposure) updates its parents too.
      for (let it: WorkItem | undefined = p.item; it !== undefined; it = it.parent) {
        // A child still open after its parent moved on may have an ended parent.
        while (it.becameItem) it = it.becameItem
        it.lastUpdate = now
      }
      if (p.item.chaseContact) {
        // Chase contact made: the item goes back to waiting for the next round.
        const state = p.item.chase as { route: Route; round: number }
        p.item.chaseContact = false
        s.chaseContacts++
        s.chaseMinutes += p.item.visitHandle as number
        state.round++
        waitExternally(p.item, state.route, now + (state.route.wait as Sampler)(rng))
        continue
      }
      p.item.from = s.cfg.id
      p.item.lastWorkedAt = p.step
      send(p.item, pickByShare(s.behaviour[p.item.type].routes, rng))
    } else if (p.kind === 'cutoff') {
      const s = steps[p.step]
      // Only stop work if someone is still over the roster and this item is still in hand.
      if (p.token === p.item.serviceToken && s.crew.busy > s.crew.capacity) {
        charge(p.item, workBucket[p.step])
        s.inService.delete(p.item.id)
        changeInHand(s, -1)
        s.cutOffs++
        p.item.remaining = p.item.serviceEnd - now
        p.item.enteredStepAt = now
        p.item.serviceToken++
        s.resume.push(p.item)
      }
    } else if (p.kind === 'leave') {
      if (p.token === p.item.serviceToken) leaving.push(p)
    } else if (p.kind === 'return') {
      charge(p.item, waitBucket.get(p.route) ?? QUEUE)
      waitingExternally--
      types[p.item.type].waitingExternally--
      if (p.route.chase !== undefined) endChaseRound(p.item, p.route)
      else enter(p.item, p.route, true)
    } else if (p.kind === 'contact') {
      if (p.item.closed) continue
      const f = fd as FailureDemand
      const rate = contactRate(f, now - (p.item.lastUpdate as number))
      if (rate === fdPeakRate || fdRng.next() * fdPeakRate < rate) makeContact(p.item)
      scheduleCandidate(p.item)
    } else if (p.kind === 'shrinkage') {
      const c = crews[p.crew]
      if (p.version !== c.version) continue
      // Workers going on a break or absent finish the item in hand; no cut-off applies.
      refreshCapacity(c, true)
      offerWork(c)
      scheduleShrinkage(c)
    } else if (p.kind === 'slot') {
      const c = crews[p.crew]
      offerWork(c)
      events.schedule(now + (c.split as SplitState).slotMinutes, { kind: 'slot', crew: p.crew })
    } else if (p.kind === 'change') {
      // Behind everything else due now, as with held work: a timeline period ending at this moment closes first.
      if (p.last) applyChange(p.change)
      else events.schedule(now, { ...p, last: true })
    } else if (p.kind === 'intake') {
      if (p.version !== steps[p.step].crew.version) continue
      if (!p.last) {
        // Go behind everything else due now, so that a timeline period ending at this moment
        // closes before the held work is let in.
        events.schedule(now, { ...p, last: true })
        continue
      }
      letIn(p.step)
      if (!p.extra) scheduleOpening(p.step)
    } else if (p.kind === 'period') {
      closePeriod(now)
      // Multiply rather than add, so boundaries never drift with rounding.
      const next = ((timeline as NetworkTimeline).periodEnd.length + 1) * (bucket as number)
      if (next < cfg.duration) events.schedule(next, { kind: 'period' })
    } else {
      const c = crews[p.crew]
      if (p.version !== c.version) continue
      refreshCapacity(c, false)
      stopLeavers(c)
      // Workers coming on shift pick up waiting work. Workers going off shift finish
      // their current item; no new work starts while busy >= capacity.
      offerWork(c)
      scheduleShift(c)
    }
  }
  advance(cfg.duration)
  // The last period always closes here, after every event at the end time.
  if (timeline) closePeriod(cfg.duration)

  const observed = cfg.duration - warmup
  const stepResults: Record<string, StepResult> = {}
  let wip = 0
  for (const s of steps) {
    const waiting = s.firstPass.length + s.rework.length + s.resume.length
    const { crew } = s
    /** Time that could be worked: available, or finishing an item after being due off. */
    const workable = crew.availableArea + crew.lateFinishArea
    wip += waiting + s.busy
    const firstPassCount = s.waitCount - s.waitCountRework
    stepResults[s.cfg.id] = {
      arrived: s.arrived,
      reworkArrived: s.reworkArrived,
      arrivedAfterWait: s.arrivedAfterWait,
      completed: s.completed,
      closed: s.closed,
      waitingAtEnd: waiting,
      inServiceAtEnd: s.busy,
      meanWait: s.waitCount ? s.waitSum / s.waitCount : 0,
      meanWaitRework: s.waitCountRework ? s.waitSumRework / s.waitCountRework : NaN,
      meanWaitFirstPass: firstPassCount ? (s.waitSum - s.waitSumRework) / firstPassCount : NaN,
      utilisation: workable > 0 ? s.busyArea / workable : 0,
      utilisationOfRostered: crew.capacityArea > 0 ? s.busyArea / crew.capacityArea : 0,
      rosteredMinutes: crew.capacityArea,
      availableMinutes: crew.availableArea,
      lateFinishMinutes: s.lateFinishArea,
      absenceMinutes: crew.absenceArea,
      offWorkMinutes: crew.offWorkArea,
      overrunMinutes: s.overrunArea,
      cutOffs: s.cutOffs,
      chaseArrived: s.chaseArrived,
      chaseContacts: s.chaseContacts,
      chaseMinutes: s.chaseMinutes,
      failureDemandArrived: s.fdArrived,
      failureDemandHandled: s.fdHandled,
      failureDemandMinutes: s.fdMinutes,
      meanNumberInSystem: s.numberArea / observed,
      throughput: s.completedAfterWarmup / observed,
      startingQueue: s.startingQueue,
      newOffered: s.limit?.offered ?? 0,
      newTaken: s.limit?.taken ?? 0,
      overLimit: s.limit?.overLimit ?? 0,
      held: s.limit?.heldCount ?? 0,
      heldAtEnd: s.limit?.held.length ?? 0,
      meanHeldTime: s.limit?.heldTimeCount ? s.limit.heldTimeSum / s.limit.heldTimeCount : NaN,
      diverted: s.limit?.diverted ?? 0,
      divertedCost: (s.limit?.diverted ?? 0) * (s.cfg.intakeLimit?.costPerItem ?? 0),
      ...(s.away && {
        sentWhenClosed: s.away.whenClosed,
        leftAfterWait: s.away.afterWait,
        meanWaitBeforeLeaving: s.away.waitCount ? s.away.waitSum / s.away.waitCount : NaN,
        sentAwayCost: s.away.cost,
      }),
    }
  }

  const teamResult = (c: Crew): TeamResult => {
    const own = c.steps.map((si) => steps[si])
    const workable = c.availableArea + c.lateFinishArea
    return {
      utilisation: workable > 0 ? c.busyArea / workable : 0,
      utilisationOfRostered: c.capacityArea > 0 ? c.busyArea / c.capacityArea : 0,
      rosteredMinutes: c.capacityArea,
      availableMinutes: c.availableArea,
      lateFinishMinutes: c.lateFinishArea,
      absenceMinutes: c.absenceArea,
      offWorkMinutes: c.offWorkArea,
      overrunMinutes: c.overrunArea,
      cutOffs: own.reduce((n, s) => n + s.cutOffs, 0),
      waitingAtEnd: own.reduce((n, s) => n + stepResults[s.cfg.id].waitingAtEnd, 0),
      inServiceAtEnd: c.busy,
    }
  }

  const heldFrom: Record<string, Record<string, number>> = {}
  for (const s of steps) {
    if (s.limit?.cfg.whenFull !== 'hold') continue
    const from: Record<string, number> = {}
    s.limit.held.forEach((x) => { from[x.from] = (from[x.from] ?? 0) + 1 })
    heldFrom[s.cfg.id] = from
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

  /** Counts the work really left in queues and in hand, so conservation by type is a true check. */
  const workTypeResults = (): Record<string, WorkTypeResult> => {
    const left = types.map(() => steps.map(() => ({ waiting: 0, inService: 0 })))
    steps.forEach((s, si) => {
      const waiting = (x: WorkItem): void => { if (!x.contactFor) left[x.type][si].waiting++ }
      s.firstPass.forEach(waiting)
      s.rework.forEach(waiting)
      s.resume.forEach(waiting)
      s.inService.forEach((x) => { if (!x.contactFor) left[x.type][si].inService++ })
    })
    return Object.fromEntries(types.map((t, ti) => [typeIds[ti] as string, {
      arrived: t.arrived,
      placedAtStart: t.placed,
      spawned: t.spawned,
      ...(hasTurnsInto && { created: t.created, turnedInto: t.turnedInto }),
      exited: t.exited,
      childrenExited: t.childrenExited,
      workInProgressAtEnd: left[ti].reduce((n, x) => n + x.waiting + x.inService, 0) + t.waitingExternally + t.waitingForChildren + t.held,
      waitingExternallyAtEnd: t.waitingExternally,
      meanTimeInNetwork: t.endedAfterWarmup ? t.timeInNetworkSum / t.endedAfterWarmup : NaN,
      ...(hasTurnsInto && { meanTimeFromStart: t.endedAfterWarmup ? t.timeFromStartSum / t.endedAfterWarmup : NaN }),
      timeSplit: timeSplit(t.spent, t.endedAfterWarmup),
      steps: Object.fromEntries(t.steps.map((x, si) => [steps[si].cfg.id, {
        arrived: x.arrived,
        completed: x.completed,
        startingQueue: x.startingQueue,
        waitingAtEnd: left[ti][si].waiting,
        inServiceAtEnd: left[ti][si].inService,
        meanWait: x.waitCount ? x.waitSum / x.waitCount : NaN,
        started: x.started,
        handleMinutes: x.handle,
        ...(steps[si].away && { sentWhenClosed: x.sentWhenClosed, leftAfterWait: x.leftAfterWait }),
      }])),
    }]))
  }

  return {
    arrived,
    exited,
    // Contacts in step queues or in service are not open work items.
    workInProgressAtEnd: wip - fdOpen + waitingExternally + waitingForChildren + held,
    waitingExternallyAtEnd: waitingExternally,
    meanTimeInNetwork: exitedAfterWarmup ? timeInNetworkSum / exitedAfterWarmup : 0,
    timeSplit: timeSplit(spentSum, exitedAfterWarmup),
    meanReworkPerItem: exitedAfterWarmup ? reworkSum / exitedAfterWarmup : 0,
    chase,
    failureDemand: {
      contacts: fdContacts,
      handled: steps.reduce((n, s) => n + s.fdHandled, 0),
      minutes: steps.reduce((n, s) => n + s.fdMinutes, 0),
      openAtEnd: fdOpen,
      meanContactsPerItem: exitedAfterWarmup ? contactsSumAfterWarmup / exitedAfterWarmup : 0,
    },
    steps: stepResults,
    ...(model.teams !== undefined ? { teams: Object.fromEntries(model.teams.map((t) => [t.id, teamResult(crewOfTeam.get(t.id)!)])) } : {}),
    ...(crews.some((c) => c.split) ? {
      teamSplits: Object.fromEntries(crews.filter((c) => c.split).map(({ cfg: { id }, split }) => {
        const { slotMinutes, minutes, chosen, rest } = split as SplitState
        return [id, { slotMinutes, minutes, chosen: chosen.result, rest: rest.result }]
      })),
    } : {}),
    ...(Object.keys(heldFrom).length > 0 ? { heldFrom } : {}),
    ...(model.startingInventory !== undefined ? {
      startingInventory: {
        placed: start.placed,
        exited: start.exited,
        openAtEnd: start.placed - start.exited,
        meanTimeToExit: start.exitedAfterWarmup ? start.timeToExitSum / start.exitedAfterWarmup : 0,
        meanTimeInNetwork: start.exitedAfterWarmup ? start.timeInNetworkSum / start.exitedAfterWarmup : 0,
      },
    } : {}),
    ...(timeline ? { timeline } : {}),
    ...(spawn ? { spawn } : {}),
    ...(model.workTypes !== undefined ? { workTypes: workTypeResults() } : {}),
  }
}
