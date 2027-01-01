/**
 * Fix my organization (SIM-113): finds what holds the work up, tries ways to fix it by running
 * each on the same seeds, and says which one to take. It only reads the map. Putting a fix on
 * the map is a separate step that the user has to say yes to.
 */
import { sendExtraOutside } from '../canvas/overflow'
import { formatCount, formatMoney } from '../results/results-view'
import type { RunOutcome } from '../run/run-workflow'
import { rangeOf } from '../simulation/des/run-summary'
import { offeredLoads } from '../simulation/des/staffing'
import type { TeamShift } from '../project/project'
import type { Workflow } from '../types'
import { compileWorkflow } from '../utils/compile-workflow'
import { isOutside, paramsOf } from '../utils/new-work-limit'
import { groupPeople, peopleIn, peopleOn, roleIdOf, roleName, rolesOf, staffedSteps, stepsOfRole } from '../utils/roles'
import { allNodes } from '../utils/sub-process'
import { shrinkagePercentOf } from '../utils/shrinkage-setting'
import { hoursADay, workingHoursOf } from '../utils/working-hours'
import { compareRows, type CompareRow, type Done } from './compare'
import { applyChanges, describeChange, leversOf, stepName, type LeverChange } from './levers'
import { findProblems, IDLE_BELOW, idleRoles, type Problem } from './problems'

/** Times a plan is run and adjusted before giving up on it. */
const MAX_ROUNDS = 6
/** Fewer people may make finished items take this many times as long, and no more. */
const SLOWER_AT_MOST = 1.1
const MINUTES_PER_WEEK = 10_080
const MINUTES_PER_HOUR = 60

export interface Fix {
  id: 'limit' | 'right-size' | 'people' | 'outside' | 'time'
  title: string
  why: string
  /** What is different on the map, one line each. */
  lines: string[]
  /** The same as numbers, to try it from a chosen day. Empty when it also draws on the map. */
  changes: LeverChange[]
  /** The map with the fix on it. */
  workflow: Workflow
  rows: CompareRow[]
  /** What happened when it was run. */
  verdict: string
  keepsUp: boolean
  /** Leaves people with little to do. */
  wasteful: boolean
}

export interface Diagnosis {
  /** Null when nothing falls behind and nobody is idle. */
  title: string | null
  facts: string
  /** Other things that fall behind too. */
  also: string[]
  fixes: Fix[]
  /** The fix to take. Null when none is good enough. */
  recommended: Fix['id'] | null
}

export type Runner = (workflow: Workflow) => Promise<RunOutcome>

/** People who share the work of one or more steps: a role, or the people of one step. */
interface Crew {
  name: string
  people: number
  stepIds: string[]
  /** Minutes a week that all of them together can work. */
  capacity: number
  workDays: number
  /** Share of their time that the work needs, if all of it reached them. */
  need: number
  /** The changes that give the crew this many people. */
  resize: (people: number) => LeverChange[]
}

const weekMinutes = (h: TeamShift): number => h.days.length * hoursADay(h) * MINUTES_PER_HOUR

/** Shares out people over the start times as they are now, with at least 1 at each. */
function spread(total: number, now: readonly number[]): number[] {
  const all = now.reduce((a, b) => a + b, 0)
  const exact = now.map((n) => (total * n) / all)
  const out = exact.map((x) => Math.max(1, Math.floor(x)))
  const order = exact.map((x, i) => ({ i, rest: x - Math.floor(x) })).sort((a, b) => b.rest - a.rest)
  for (let k = 0; out.reduce((a, b) => a + b, 0) < total; k++) out[order[k % order.length].i]++
  return out
}

function crewsOf(workflow: Workflow): Crew[] {
  const { model } = compileWorkflow(workflow)
  if (!model) return []
  const loads = offeredLoads(model)
  const needed = (ids: string[]): number => ids.reduce((n, id) => n + (loads[id] ?? 0), 0) * MINUTES_PER_WEEK
  const roles = rolesOf(workflow).flatMap((r): Crew[] => {
    const stepIds = stepsOfRole(workflow, r.id).map((n) => n.id)
    if (stepIds.length === 0) return []
    const now = r.shifts.map((g) => groupPeople(r, g))
    const capacity = r.shifts.reduce((m, g, i) => m + now[i] * weekMinutes(g), 0) * (1 - r.shrinkagePercent / 100)
    return [{
      name: roleName(r), people: peopleIn(r), stepIds, capacity, need: needed(stepIds) / capacity,
      workDays: new Set(r.shifts.flatMap((g) => g.days)).size,
      resize: (people) => spread(people, now).map((value, i) => ({ leverId: `role ${r.id} ${i}`, value })),
    }]
  })
  const own = staffedSteps(workflow).filter((n) => roleIdOf(n) === undefined).map((n): Crew => {
    const people = paramsOf(n).staffCount ?? NaN
    const hours = paramsOf(n).workingHours ?? workingHoursOf(workflow.settings)
    const capacity = people * weekMinutes(hours) * (1 - shrinkagePercentOf(workflow.settings) / 100)
    return {
      name: stepName(workflow, n), people, stepIds: [n.id], capacity, need: needed([n.id]) / capacity, workDays: hours.days.length,
      resize: (value) => [{ leverId: `people ${n.id}`, value }],
    }
  })
  return [...roles, ...own]
}

/** New changes win over earlier ones to the same thing. What is as it is on the map is left out. */
function merge(workflow: Workflow, ...lists: LeverChange[][]): LeverChange[] {
  const now = new Map(leversOf(workflow).map((l) => [l.id, l.value]))
  return [...new Map(lists.flat().map((c) => [c.leverId, c.value]))]
    .map(([leverId, value]) => ({ leverId, value }))
    .filter((c) => now.get(c.leverId) !== c.value)
}

const done = (o: RunOutcome): Done => {
  if (o.status !== 'done') throw new Error(o.errors.map((e) => e.message).join(' '))
  return o
}

/** Limits for each person that let in all the work, with the same room to spare as the people get. Never lower than now. */
function limitsFor(workflow: Workflow, run: Done, crew: Crew, target: number): LeverChange[] {
  const weeks = run.summary.openByDay.length / 7
  return crew.stepIds.flatMap((id) => {
    const step = staffedSteps(workflow).find((n) => n.id === id)!
    const limit = paramsOf(step).newWorkLimit
    if (!limit) return []
    const offered = run.summary.steps[id].newOffered.p50 / weeks
    const each = offered / (limit.per === 'day' ? crew.workDays : 1) / peopleOn(workflow, step) / target
    return each > limit.perPerson ? [{ leverId: `limit ${id}`, value: Math.ceil(each) }] : []
  })
}

interface Plan { changes: LeverChange[]; outcome: Done }

/** Gives the crews with too little time enough people and raises the limits, then runs it and adjusts until it keeps up. */
async function rightSize(workflow: Workflow, before: Done, first: Crew, target: number, run: Runner): Promise<Plan> {
  const size = (c: Crew): number => Math.max(1, Math.ceil(+((c.people * c.need) / target).toFixed(6)))
  let changes = merge(workflow, first.resize(size(first)))
  const wanted = new Map<string, number>([[first.name, size(first)]])
  const limits = (from: Done): void => {
    for (const c of crewsOf(applyChanges(workflow, changes))) {
      changes = merge(workflow, changes, limitsFor(applyChanges(workflow, changes), from, c, target))
    }
  }
  limits(before)
  const slowest = before.summary.meanTimeInNetwork.p50 * SLOWER_AT_MOST
  // With nothing behind, the only aim is fewer people, so the work must not get slower.
  const trimming = findProblems(before).length === 0
  let outcome = before
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    outcome = done(await run(applyChanges(workflow, changes)))
    const problems = findProblems(outcome)
    const slower = trimming && problems.length === 0 && outcome.summary.meanTimeInNetwork.p50 > slowest
    if (round === MAX_ROUNDS || (problems.length === 0 && !slower)) break
    const crews = crewsOf(workflow)
    const grow = (c: Crew): void => {
      const now = wanted.get(c.name) ?? c.people
      const next = Math.max(now + Math.max(1, Math.ceil(now * 0.1)), size(c))
      wanted.set(c.name, next)
      changes = merge(workflow, changes, c.resize(next))
    }
    if (slower) grow(crews.find((c) => c.name === first.name)!)
    for (const p of problems) {
      if (p.kind !== 'short') continue
      const id = 'roleId' in p ? stepsOfRole(workflow, p.roleId)[0].id : p.stepId
      grow(crews.find((c) => c.stepIds.includes(id))!)
    }
    for (const p of problems) {
      if (p.kind !== 'limit') continue
      const lever = leversOf(applyChanges(workflow, changes)).find((l) => l.id === `limit ${p.stepId}`)!
      changes = merge(workflow, changes, [{ leverId: lever.id, value: Math.ceil(lever.value * 1.15) }])
    }
    limits(outcome)
  }
  return { changes, outcome }
}

function verdictOf(before: Done, after: Done, wasteful: string[]): { verdict: string; keepsUp: boolean } {
  const problems = findProblems(after)
  const was = findProblems(before)[0]
  const same = (p: Problem): boolean => JSON.stringify([p.kind, 'stepId' in p && p.stepId, 'roleId' in p && p.roleId]) ===
    JSON.stringify([was?.kind, was && 'stepId' in was && was.stepId, was && 'roleId' in was && was.roleId])
  const cost = rangeOf(after.perRun.cost.map((v, i) => v - before.perRun.cost[i])).p50
  const costs = cost > 0 ? ` Sending work outside costs ${formatMoney(cost)} over the run.` : ''
  const open = `${formatCount(after.summary.workInProgressAtEnd.p50)} items are open at the end, against ${formatCount(before.summary.workInProgressAtEnd.p50)} now.${costs}`
  const idle = wasteful.length > 0 ? ` But it leaves people idle: ${wasteful.join(', ')}.` : ''
  if (problems.length === 0) return { verdict: `Keeps up. ${open}${idle}`, keepsUp: true }
  return {
    verdict: `${same(problems[0]) ? 'Not enough.' : 'It only moves the pile.'} ${problems[0].title} ${open}${idle}`,
    keepsUp: false,
  }
}

/** How many steps are done by others. */
const vendors = (w: Workflow): number => allNodes(w.nodes).filter(isOutside).length

const percent = (share: number): string => `${Math.round(share * 100)}% busy`

/**
 * Names the problem and runs the fixes for it. `onStep` says what is being tried, for the user to
 * follow. `run` must use the same seeds and number of repeats as `before`.
 */
export async function findFixes(
  workflow: Workflow,
  before: Done,
  targetBusyPercent: number,
  run: Runner,
  onStep: (text: string) => void = () => undefined,
): Promise<Diagnosis> {
  const target = targetBusyPercent / 100
  const problems = findProblems(before)
  const problem = problems[0]
  const crews = crewsOf(workflow)
  const idle = idleRoles(before).map((id) => crews.find((c) => c.stepIds.includes(stepsOfRole(workflow, id)[0].id))!)
    .find((c) => Math.ceil((c.people * c.need) / target) < c.people)
  if (!problem && !idle) return { title: null, facts: '', also: [], fixes: [], recommended: null }

  const stepId = !problem ? idle!.stepIds[0] : 'stepId' in problem ? problem.stepId : stepsOfRole(workflow, problem.roleId)[0].id
  const crew = crews.find((c) => c.stepIds.includes(stepId))!
  const step = staffedSteps(workflow).find((n) => n.id === stepId)!
  const levers = leversOf(workflow)
  const fixes: Fix[] = []

  const add = (fix: Pick<Fix, 'id' | 'title' | 'why' | 'changes' | 'workflow'> & { lines?: string[] }, outcome: Done): void => {
    // Only people the fix adds or that the problem is about. Others were idle before it too.
    const touched = outcome.roles.filter((r) => stepsOfRole(workflow, r.id).some((n) => crew.stepIds.includes(n.id)))
    const wasted = touched.filter((r) => outcome.summary.teams![r.id].utilisation.p50 < IDLE_BELOW && peopleIn(r) > 1)
      .map((r) => `${roleName(r)} is ${percent(outcome.summary.teams![r.id].utilisation.p50)}`)
    if (touched.length === 0 && crew.people > 0) {
      const busy = outcome.summary.steps[stepId].utilisation.p50
      const people = peopleOn(fix.workflow, staffedSteps(fix.workflow).find((n) => n.id === stepId)!)
      if (busy < IDLE_BELOW && people > 1) wasted.push(`${crew.name} is ${percent(busy)}`)
    }
    fixes.push({
      ...fix,
      lines: fix.lines ?? fix.changes.map((c) => describeChange(levers.find((l) => l.id === c.leverId)!, c.value)),
      rows: compareRows(before, outcome),
      wasteful: wasted.length > 0,
      ...verdictOf(before, outcome, wasted),
    })
  }
  const attempt = async (fix: Omit<Parameters<typeof add>[0], 'workflow'>): Promise<void> => {
    const changed = applyChanges(workflow, fix.changes)
    add({ ...fix, workflow: changed }, done(await run(changed)))
  }

  const limit = problem?.kind === 'limit' ? paramsOf(step).newWorkLimit! : undefined
  if (limit) {
    const raise = limitsFor(workflow, before, crew, target).filter((c) => c.leverId === `limit ${stepId}`)
    if (raise.length > 0) {
      onStep('Raising the limit')
      await attempt({
        id: 'limit', title: 'Raise the limit only', changes: raise,
        why: 'Lets all the work in with the people you have.',
      })
    }
  }

  onStep(limit ? 'Raising the limit and working out the people for it' : 'Working out the right number of people')
  const plan = await rightSize(workflow, before, crew, target, run)
  const onlyLimit = fixes.find((f) => JSON.stringify(merge(workflow, f.changes, plan.changes)) === JSON.stringify(merge(workflow, f.changes)))
  if (!onlyLimit || merge(workflow, plan.changes).length !== onlyLimit.changes.length) {
    add({
      id: 'right-size',
      title: limit ? 'Raise the limit, with the right number of people' : problem ? 'Add the people the work needs' : 'Fewer people, same work',
      why: `People for the work that comes in, aiming at ${targetBusyPercent}% busy.`,
      changes: plan.changes, workflow: applyChanges(workflow, plan.changes),
    }, plan.outcome)
  }

  if (limit) {
    onStep('Adding people and leaving the limit')
    const s = before.summary.steps[stepId]
    const people = Math.ceil((crew.people * s.newOffered.p50) / s.newTaken.p50 / target)
    if (Number.isFinite(people)) {
      await attempt({ id: 'people', title: 'Add people only', changes: merge(workflow, crew.resize(people)), why: 'Keeps the limit and adds people until it lets everything in.' })
    }
    onStep('Sending the extra work outside')
    const outside = sendExtraOutside(workflow, stepId)
    // A map that can't take it, for example without a place for the vendor's work to go, has no such fix.
    if (compileWorkflow(outside).model) {
      const outcome = done(await run(outside))
      add({
        id: 'outside', title: 'Send the extra work outside', changes: [], workflow: outside,
        why: `Keeps the limit and the people. Each item sent outside costs ${formatMoney(limit.costPerItem)}.`,
        lines: [`${stepName(workflow, step)}: work over the limit goes to a vendor instead of being held`,
          ...(vendors(outside) > vendors(workflow) ? ['A new vendor step is added for it'] : [])],
      }, outcome)
    }
  } else if (problem && crew.need > target) {
    const percentOfNow = Math.floor((100 * target) / crew.need)
    if (percentOfNow >= 1) {
      onStep('Making the work quicker')
      await attempt({
        id: 'time', title: 'Same people, less time for each item', changes: crew.stepIds.map((id) => ({ leverId: `time ${id}`, value: percentOfNow })),
        why: 'How much quicker the work would have to get, for example by removing a hand-off. It shows the goal, not how to reach it.',
      })
    }
  }

  const order: Fix['id'][] = ['limit', 'right-size', 'outside', 'people']
  const good = order.map((id) => fixes.find((f) => f.id === id)).find((f) => f?.keepsUp && !f.wasteful)
  return {
    title: problem ? problem.title : `Nothing falls behind, but ${idle!.name} has more people than the work needs.`,
    facts: problem ? problem.facts : `${idle!.name}: ${idle!.people} people, ${percent(idle!.need)}. That costs money without making the work faster.`,
    also: problems.slice(1).map((p) => p.title),
    fixes: good ? [good, ...fixes.filter((f) => f !== good)] : fixes,
    recommended: good?.id ?? null,
  }
}
