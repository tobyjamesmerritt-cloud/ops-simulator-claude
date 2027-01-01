/** The People tab (SIM-147, REQ-042): occupancy, people needed, and what each person finished and closed. */
import { describe, expect, it } from 'vitest'
import type { Workflow } from '../src/types'
import { addNode, connect, updateNode } from '../src/canvas/workflow-edit'
import { buildPeopleView, peopleFor, shrinkageLoss } from '../src/results/people-view'
import { DEFAULT_TARGET_OCCUPANCY, isOccupancy, readTargetOccupancy } from '../src/results/target-occupancy'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { addRole, setStepRole, updateGroup } from '../src/utils/roles'

/** Input, `steps` in a row, end point, over 4 weeks from a Monday. Each step has 2 people and takes 20 minutes. */
function line(perDay: number, steps = 2): Workflow {
  let w: Workflow = { nodes: [], connections: [], settings: { granularity: 'day', speed: 1, runDuration: 28, startDate: '2027-01-04', shrinkagePercent: 10 } }
  for (const type of ['input', ...Array<'processor'>(steps).fill('processor'), 'endpoint'] as const) w = addNode(w, type, { x: w.nodes.length * 300, y: 0 }).workflow
  w = updateNode(w, 'input-1', { params: { demandRate: perDay } })
  for (let i = 1; i <= steps; i++) w = updateNode(w, `step-${i}`, { label: `Step ${i}`, params: { staffCount: 2, meanHandleTime: 20 } })
  const ids = w.nodes.map((n) => n.id)
  for (let i = 1; i < ids.length; i++) {
    const r = connect(w, ids[i - 1], i === 1 ? 'claims' : 'igo', ids[i], 'claims')
    if (!r.ok) throw new Error(r.reason)
    w = r.workflow
  }
  return w
}
/** One role does every step. */
function withRole(people: number, perDay: number): Workflow {
  const w = setStepRole(addRole(line(perDay), 'step-1').workflow, 'step-2', 'role-1')
  return updateGroup(w, w.teams![0], 0, { headcount: people })
}
const run = async (w: Workflow) => {
  const o = await runWorkflow(w, { replications: 6 }, inThreadExecutor)
  if (o.status !== 'done') throw new Error(o.errors.map((e) => e.message).join())
  return o
}

describe('people results', () => {
  it('make 120 people with work for a few obvious, and agree with a hand calculation', async () => {
    const o = await run(withRole(120, 60))
    const [crew] = o.people.crews
    // 60 a day x 2 steps x 20 min = 40 h a day, every day. 120 people x 8 h x 5/7 x 90% = 617 h.
    expect(crew.load.mean).toBeGreaterThan(0.06)
    expect(crew.load.mean).toBeLessThan(0.07)
    expect(crew.working.mean + crew.free.mean + crew.away.mean).toBeCloseTo(1, 6)
    expect(crew.away.mean).toBeCloseTo(0.1, 1)
    // The run ends on a Sunday, so the last weekend's work is still waiting: 26 days of work
    // x 60 x 2 steps, shared by 120 people over 20 working days, is 1.3 each.
    expect(crew.finishedPerPersonDay.p50).toBeCloseTo((60 * 26 * 2) / (120 * 20), 1)
    expect(crew.closedPerPersonDay.p50).toBeCloseTo((60 * 26) / (120 * 20), 1)

    const [row] = buildPeopleView(o, 85).rows
    expect(row.people).toBe('120 people')
    // 0.0648 x 120 / 85% = 9.1, so 10 at most give or take the luck of the runs.
    expect(Number(row.needed.mid)).toBeGreaterThanOrEqual(9)
    expect(Number(row.needed.mid)).toBeLessThanOrEqual(10)
    expect(row.story).toMatch(/^At 85% occupancy the work needs about \d+ people, 11\d fewer than now\.$/)
    expect(Number(row.time.find((t) => t.id === 'free')!.people)).toBeGreaterThan(95)
  })

  it('give the steps of a role their part of its time, and credit a closed item to the last step only', async () => {
    const [crew] = (await run(withRole(10, 60))).people.crews
    expect(crew.steps.map((s) => s.id)).toEqual(['step-1', 'step-2'])
    expect(crew.steps[0].occupancy.mean + crew.steps[1].occupancy.mean).toBeCloseTo(crew.occupancy.mean, 6)
    expect(crew.steps[0].closed.p50).toBe(0)
    expect(crew.steps[1].closed.p50).toBe(crew.closed.p50)
  })

  it('cover steps with their own people, and every closed item is counted once', async () => {
    const o = await run(line(20))
    expect(o.people.crews.map((c) => [c.name, c.people, c.isRole])).toEqual([['Step 1', 2, false], ['Step 2', 2, false]])
    const closed = o.people.crews.reduce((n, c) => n + c.closed.mean, 0) + o.people.closedOutside.mean
    expect(closed).toBeCloseTo(Object.values(o.summary.exited).reduce((n, r) => n + r.mean, 0), 6)
    expect(buildPeopleView(o, 85).rows.every((r) => r.hours === '')).toBe(true)
  })

  it('count work that others did last as closed outside', async () => {
    const o = await run(updateNode(line(20), 'step-2', { params: { outside: true } }))
    expect(o.people.crews.map((c) => c.id)).toEqual(['step-1'])
    expect(o.people.crews[0].closed.p50).toBe(0)
    expect(o.people.closedOutside.mean).toBeCloseTo(Object.values(o.summary.exited)[0].mean, 6)
  })

  it('say how many more are needed when there is too much work', async () => {
    const o = await run(withRole(4, 120))
    const [row] = buildPeopleView(o, 85).rows
    expect(row.overload.level).toBe('yes')
    // All of it is 80 h a day for 20.6 h of time, or 18 people. Half sits at the first step and has
    // not reached the second, so the number is a least one and says so.
    expect(row.story).toMatch(/^More work than they can do\. At 85% occupancy the work needs at least 1\d people, \d+ more than now\.$/)
    expect(Number(row.needed.mid)).toBeLessThanOrEqual(19)
    expect(buildPeopleView(o, 85).caution).toMatch(/can’t keep up, so the steps after that get less work/)
  })

  it('say that a limit on new work is why people are free', async () => {
    const w = updateNode(line(60), 'step-1', { params: { staffCount: 6, newWorkLimit: { perPerson: 2, per: 'day', whenFull: 'hold', costPerItem: 0 } } })
    const [first, second] = buildPeopleView(await run(w), 85).rows
    expect(first.limited[0]).toMatch(/^The limit on new work at Step 1 keeps work from them: [\d,]+ were still held/)
    expect(second.limited).toEqual([])
  })

  it('say when work went outside, because the people needed leave it out', async () => {
    let w = updateNode(line(240, 1), 'step-1', { params: { sendOut: { afterHours: true, longestWait: 60, costPerItem: 5 } } })
    const vendor = addNode(w, 'processor', { x: 300, y: 300 })
    w = updateNode(vendor.workflow, vendor.id, { params: { outside: true } })
    for (const [from, port, to] of [['step-1', 'overflow', vendor.id], [vendor.id, 'igo', 'end-1']] as const) {
      const r = connect(w, from, port, to, 'claims')
      if (!r.ok) throw new Error(r.reason)
      w = r.workflow
    }
    const [row] = buildPeopleView(await run(w), 85).rows
    expect(row.limited).toHaveLength(1)
    expect(row.limited[0]).toMatch(/^Step 1 sent work outside: [\d,]+ after hours and [\d,]+ after waiting too long\./)
  })

  it('let the busier side of a split decide how many people are needed', async () => {
    const w = withRole(10, 60)
    const even = await run(w)
    const split = await run({ ...w, teams: [{ ...w.teams![0], split: { name: 'Calls', restName: 'Claims', steps: ['step-1'], percent: 80 } }] })
    // Each step needs half of the work. The side with 20% of the people is 2.5 times as busy as the whole.
    expect(split.people.crews[0].load.p50 / even.people.crews[0].load.p50).toBeGreaterThan(2.2)
    expect(split.people.crews[0].load.p50 / even.people.crews[0].load.p50).toBeLessThan(2.8)
  })

  it('have words for no work at all', async () => {
    const o = await run(line(20))
    const none = { ...o.people.crews[0], load: { ...o.people.crews[0].load, p50: 0 } }
    expect(buildPeopleView({ ...o, people: { ...o.people, crews: [none] } }, 85).rows[0].story).toBe('No work reached them.')
  })
})

describe('the target occupancy (REQ-065)', () => {
  it('changes the people needed, in whole people', () => {
    expect(peopleFor(0.5, 10, 100)).toBe(5)
    expect(peopleFor(0.5, 10, 85)).toBe(6)
    expect(peopleFor(1.7, 10, 85)).toBe(20)
    expect(peopleFor(0, 10, 85)).toBe(0)
  })

  it('is remembered, and anything unusable gives the default', () => {
    const saved = (value: string | null) => readTargetOccupancy(() => ({ getItem: () => value }))
    expect(saved('70')).toBe(70)
    for (const bad of [null, '', 'x', '0', '140']) expect(saved(bad)).toBe(DEFAULT_TARGET_OCCUPANCY)
    expect(readTargetOccupancy(() => { throw new Error('blocked') })).toBe(DEFAULT_TARGET_OCCUPANCY)
    expect(isOccupancy(NaN)).toBe(false)
  })
})

describe('people lost to shrinkage (SIM-121, REQ-053)', () => {
  it('match a hand calculation: 106 people at 21% leave about 84, and 22 are lost', () => {
    const loss = shrinkageLoss(106, 21)
    // 106 × 0.79 = 83.74.
    expect(loss).toMatchObject({ paid: 106, percent: 21, available: 84, lost: 22 })
    expect(loss.text).toBe('You pay for 106 people. At 21% shrinkage, about 84 are available for work and 22 are not.')
  })

  it('add up to the people paid for, and keep a decimal for small teams', () => {
    for (const [paid, percent] of [[106, 21], [120, 10], [7, 35], [3, 10], [15, 50], [1, 10], [11, 4.5]]) {
      const { available, lost } = shrinkageLoss(paid, percent)
      expect(available + lost).toBeCloseTo(paid, 9)
    }
    expect(shrinkageLoss(3, 10).text).toBe('You pay for 3 people. At 10% shrinkage, about 2.7 are available for work and 0.3 are not.')
    expect(shrinkageLoss(11, 4.5).text).toBe('You pay for 11 people. At 4.5% shrinkage, about 10.5 are available for work and 0.5 are not.')
    expect(shrinkageLoss(40, 10).text).toBe('You pay for 40 people. At 10% shrinkage, about 36 are available for work and 4 are not.')
    expect(shrinkageLoss(2, 0).text).toBe('You pay for 2 people. With no shrinkage, all of them are available for work.')
  })

  it('use the role’s own shrinkage for a role, and the project’s for a step’s own people', async () => {
    const role = withRole(120, 60)
    const [r] = buildPeopleView(await run({ ...role, teams: [{ ...role.teams![0], shrinkagePercent: 25 }] }), 85).rows
    expect(r.shrinkage.text).toBe('You pay for 120 people. At 25% shrinkage, about 90 are available for work and 30 are not.')
    const own = buildPeopleView(await run(line(20)), 85).rows
    // line() sets the project to 10%, and each step has 2 people.
    expect(own.map((x) => x.shrinkage.text)).toEqual(Array(2).fill('You pay for 2 people. At 10% shrinkage, about 1.8 are available for work and 0.2 are not.'))
  })

  it('agree with what the run measured as away, give or take luck', async () => {
    const o = await run(withRole(120, 60))
    const [row] = buildPeopleView(o, 85).rows
    expect(o.people.crews[0].away.mean * 120).toBeCloseTo(row.shrinkage.lost, -1)
  })
})
