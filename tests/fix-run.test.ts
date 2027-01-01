/** Fix run (SIM-146, REQ-002, REQ-039): change something from a chosen day, run again, compare. */
import { describe, expect, it } from 'vitest'
import { compareRows, describeEffect, type Done } from '../src/fix/compare'
import { applyChanges, describeChange, leversOf, scaleCurve, valueIssue, type Lever, type RunChange } from '../src/fix/levers'
import { findProblems } from '../src/fix/problems'
import { fittingRows, rowsIssue } from '../src/fix/try-state'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { curveMean, type CurveSpec } from '../src/simulation/des/curves'
import { paramsOf } from '../src/utils/new-work-limit'
import { officeMap } from './fixtures/office-map'

const map = officeMap()
const levers = leversOf(map)
const lever = (id: string): Lever => levers.find((l) => l.id === id)!

async function run(change?: RunChange, workflow = map): Promise<Done> {
  const outcome = await runWorkflow(workflow, { replications: 5, change }, inThreadExecutor)
  if (outcome.status !== 'done') throw new Error(outcome.errors.map((e) => e.message).join(' '))
  return outcome
}
const days = (o: Done, until?: number) => o.summary.openByDay.slice(0, until).map((d) => d.mean)

describe('what can be changed', () => {
  it('offers people, limits, times and arrivals, with the numbers on the map', () => {
    expect(levers.map((l) => [l.id, l.who, l.value])).toEqual([
      ['role desk 0', 'Desk', 6],
      ['people check', 'Check', 2],
      ['limit work', 'Work', 2],
      ['time work', 'Work', 100],
      ['time check', 'Check', 100],
      ['arrivals in', 'New work', 40],
    ])
  })

  it('offers each start time of a role by itself', () => {
    const [desk] = map.teams!
    const two = { ...map, teams: [{ ...desk, shifts: [desk.shifts[0], { ...desk.shifts[0], start: '12:00', end: '20:00', headcount: 3 }] }] }
    expect(leversOf(two).slice(0, 2).map((l) => [l.who, l.value])).toEqual([['Desk, starting 09:00', 6], ['Desk, starting 12:00', 3]])
    expect(applyChanges(two, [{ leverId: 'role desk 1', value: 5 }]).teams![0]).toMatchObject({ headcount: 11 })
  })

  it('says a change in words', () => {
    expect(describeChange(lever('role desk 0'), 9)).toBe('Desk: 6 → 9 people')
    expect(describeChange(lever('limit work'), 20)).toBe('Work: 2 → 20 new items a day for each person')
    expect(describeChange(lever('time work'), 80)).toBe('Work: 100 → 80% of the time it takes now')
  })

  it('refuses numbers that make no sense', () => {
    expect(valueIssue(lever('role desk 0'), 2.5)).toMatch(/whole number/)
    expect(valueIssue(lever('limit work'), 0)).toMatch(/more than 0/)
    expect(valueIssue(lever('arrivals in'), NaN)).toMatch(/more than 0/)
    expect(rowsIssue(fittingRows(levers, [{ leverId: 'role desk 0', value: 6 }]))).toBe('Change a number first.')
    expect(fittingRows(levers, [{ leverId: 'role gone 0', value: 6 }])).toEqual([])
  })

  it('leaves the map it starts from alone', () => {
    const before = JSON.stringify(map)
    applyChanges(map, levers.map((l) => ({ leverId: l.id, value: l.value * 2 })))
    expect(JSON.stringify(map)).toBe(before)
  })

  it('scales the average of every kind of curve', () => {
    const curves: CurveSpec[] = [
      { type: 'constant', value: 10 }, { type: 'exponential', mean: 10 }, { type: 'uniform', min: 5, max: 15 },
      { type: 'triangular', min: 2, mode: 10, max: 30 }, { type: 'lognormal', mean: 10, cv: 0.5 },
      { type: 'histogram', bins: [{ from: 0, to: 10, share: 40 }, { from: 10, to: 30, share: 60 }] },
    ]
    for (const c of curves) expect(curveMean(scaleCurve(c, 0.4)), c.type).toBeCloseTo(curveMean(c) * 0.4, 9)
  })

  it('gives a step that uses the touch time of a work type its own time, for that step only', () => {
    const types = [{ id: 't', name: 'T', sharePercent: 100, touches: 2, touchTime: { type: 'constant' as const, value: 40 }, target: { halfClosedDays: 14, mostClosedDays: 30 } }]
    const typed = { ...map, workTypes: types, nodes: map.nodes.map((n) => (n.id === 'work' ? { ...n, params: { ...n.params, timeByType: { t: 'touch' as const } } } : n)) }
    const next = applyChanges(typed, [{ leverId: 'time work', value: 50 }])
    expect(paramsOf(next.nodes.find((n) => n.id === 'work')).timeByType).toEqual({ t: { type: 'constant', value: 10 } })
    expect(next.workTypes).toEqual(types)
  })
})

describe('a run with a change', () => {
  const values: Record<string, number> = { 'role desk 0': 12, 'people check': 1, 'limit work': 1, 'time work': 300, 'time check': 600, 'arrivals in': 90 }

  it('is the run of the changed map when it starts on day 1', async () => {
    const changes = [{ leverId: 'limit work', value: 20 }, { leverId: 'role desk 0', value: 9 }]
    expect((await run({ fromDay: 1, changes })).summary).toEqual((await run(undefined, applyChanges(map, changes))).summary)
  })

  it('keeps every day before the change as it was, whatever is changed, and changes what follows', async () => {
    const before = await run()
    for (const l of levers) {
      const after = await run({ fromDay: 8, changes: [{ leverId: l.id, value: values[l.id] }] })
      expect(days(after, 7), l.id).toEqual(days(before, 7))
      expect(days(after), l.id).not.toEqual(days(before))
    }
  })

  it('scales a number for each month as a whole, from the day of the change on', async () => {
    const volumes = { per: 'month' as const, values: [1200, 900, ...Array<number>(10).fill(600)] }
    const monthly = { ...map, nodes: map.nodes.map((n) => (n.id === 'in' ? { ...n, params: { ...n.params, volumes } } : n)) }
    expect(leversOf(monthly).find((l) => l.kind === 'arrivals')).toMatchObject({ value: 100, unit: '% of the work that arrives now' })
    const before = await run(undefined, monthly)
    const after = await run({ fromDay: 8, changes: [{ leverId: 'arrivals in', value: 200 }] }, monthly)
    const arrived = (o: Done, from: number, to: number) => o.summary.arrivedByDay.slice(from, to).reduce((n, d) => n + d.mean, 0)
    expect(arrived(after, 0, 7)).toBe(arrived(before, 0, 7))
    expect(arrived(after, 7, 21) / arrived(before, 7, 21)).toBeCloseTo(2, 0)
  })

  it('raises a limit for each person when people are added', async () => {
    const before = await run()
    const after = await run({ fromDay: 8, changes: [{ leverId: 'role desk 0', value: 30 }] })
    expect(before.limits.work.count).toBe(12)
    expect(after.limits.work.count).toBe(60)
    expect(after.summary.steps.work.newTaken.p50).toBeGreaterThan(before.summary.steps.work.newTaken.p50 * 1.5)
  })
})

describe('the comparison', () => {
  it('shows no difference between a run and itself', async () => {
    const o = await run()
    expect(compareRows(o, o).every((r) => r.effect === 'none' && /^0( |$)/.test(r.difference.mid))).toBe(true)
  })

  it('compares repeat with repeat, and says which way is better', async () => {
    const before = await run()
    const after = await run({ fromDay: 1, changes: [{ leverId: 'limit work', value: 20 }] })
    const rows = compareRows(before, after)
    const row = (label: string) => rows.find((r) => r.label === label)!
    expect(row('Open at end')).toMatchObject({ effect: 'better' })
    expect(row('Finished')).toMatchObject({ effect: 'better' })
    expect(row('Held before full steps at end').after.mid).toBe('0')
    expect(row('Busy: Desk').effect).toBe('none')
    expect(before.perRun.openAtEnd).toHaveLength(5)
    expect(describeEffect(before, after, 1)).toMatch(/Every step keeps up/)
  })

  it('does not call lead time worse when more old work got finished', async () => {
    const rows = compareRows(await run(), await run({ fromDay: 8, changes: [{ leverId: 'limit work', value: 20 }] }))
    expect(rows.find((r) => r.label === 'Finished')!.effect).toBe('better')
    expect(rows.find((r) => r.label.startsWith('Lead time'))!.effect).not.toBe('worse')
  })

  it('names the full step as the problem, not its idle people', async () => {
    const problems = findProblems(await run())
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ kind: 'limit', stepId: 'work', roleId: 'desk' })
    expect(problems[0].facts).toMatch(/the limit is the cause/)
  })

  it('does not blame the days before a later change', async () => {
    const before = await run()
    const change = { leverId: 'limit work', value: 20 }
    expect(describeEffect(before, await run({ fromDay: 8, changes: [change] }), 8)).toMatch(/Over the last week, open work went from/)
    expect(describeEffect(before, await run({ fromDay: 20, changes: [change] }), 20)).toMatch(/too few days/)
  })
})
