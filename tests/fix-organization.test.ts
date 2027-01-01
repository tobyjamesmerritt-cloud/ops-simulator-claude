/** Fix my organization (SIM-113): find the step that holds the work up, and a fix that works. */
import { describe, expect, it } from 'vitest'
import type { Done } from '../src/fix/compare'
import { findFixes, type Diagnosis, type Fix } from '../src/fix/fixes'
import { applyChanges } from '../src/fix/levers'
import { inThreadExecutor, runWorkflow } from '../src/run/run-workflow'
import { createOrgStore } from '../src/store/orgStore'
import type { Workflow } from '../src/types'
import { peopleIn } from '../src/utils/roles'
import { officeMap } from './fixtures/office-map'

const options = { replications: 5 }
const run = (w: Workflow) => runWorkflow(w, options, inThreadExecutor)
async function before(w: Workflow): Promise<Done> {
  const o = await run(w)
  if (o.status !== 'done') throw new Error('invalid')
  return o
}
const fixesFor = async (w: Workflow, target = 85): Promise<Diagnosis> => findFixes(w, await before(w), target, run)
const fix = (d: Diagnosis, id: Fix['id']): Fix | undefined => d.fixes.find((f) => f.id === id)
const desk = (f: Fix): number => peopleIn(f.workflow.teams![0])

// 40 items a day, every day, are 56 on a working day. At 20 minutes each that is 18.7 hours of
// work a day. A person has 7.2 hours after shrinkage, so 2.6 people, or 3.05 at 85% busy.
describe('a limit that holds the work back', () => {
  it('is named as the cause, and raising it is enough when people have time', async () => {
    const d = await fixesFor(officeMap(4))
    expect(d.title).toMatch(/^Work is full/)
    expect(d.recommended).toBe('limit')
    expect(d.fixes[0].id).toBe('limit')
    expect(fix(d, 'limit')!.keepsUp).toBe(true)
  })

  it('is not enough when it only moves the pile to people without time', async () => {
    const d = await fixesFor(officeMap(2))
    expect(fix(d, 'limit')!.keepsUp).toBe(false)
    expect(fix(d, 'limit')!.verdict).toMatch(/only moves the pile\. Desk does not have enough time/)
    expect(d.recommended).toBe('right-size')
    expect(desk(fix(d, 'right-size')!)).toBe(4)
  })

  it('never recommends the crowd of people that a low limit asks for', async () => {
    const d = await fixesFor(officeMap(2))
    const people = fix(d, 'people')!
    expect(desk(people)).toBeGreaterThan(25)
    expect(people.keepsUp).toBe(true)
    expect(people.wasteful).toBe(true)
    expect(people.verdict).toMatch(/leaves people idle/)
  })

  it('offers fewer people when there are far too many and the limit still holds work', async () => {
    const d = await fixesFor(officeMap(20))
    expect(d.recommended).toBe('right-size')
    expect(desk(fix(d, 'right-size')!)).toBe(4)
  })

  it('offers to send the extra outside, with the new vendor and the cost', async () => {
    const d = await fixesFor(officeMap(2))
    const outside = fix(d, 'outside')!
    expect(outside.keepsUp).toBe(true)
    expect(outside.lines).toHaveLength(2)
    expect(outside.verdict).toMatch(/costs \$[\d,]+ over the run/)
    expect(outside.rows.some((r) => r.label === 'Cost of work sent outside' && r.effect === 'worse')).toBe(true)
  })
})

describe('without a limit in the way', () => {
  it('adds the people a role needs, or says how much quicker the work would have to be', async () => {
    const d = await fixesFor(officeMap(2, 100))
    expect(d.title).toMatch(/^Desk does not have enough time/)
    expect(d.recommended).toBe('right-size')
    expect(desk(fix(d, 'right-size')!)).toBe(4)
    expect(fix(d, 'time')!.keepsUp).toBe(true)
    expect(fix(d, 'limit')).toBeUndefined()
  })

  it('points out people with little to do, and keeps the work as fast', async () => {
    const d = await fixesFor(officeMap(15, 100))
    expect(d.title).toMatch(/^Nothing falls behind, but Desk/)
    const fewer = fix(d, 'right-size')!
    expect(desk(fewer)).toBeLessThan(8)
    expect(fewer.keepsUp).toBe(true)
  })

  it('finds nothing to fix on a healthy map', async () => {
    expect(await fixesFor(officeMap(4, 100))).toMatchObject({ title: null, fixes: [], recommended: null })
  })

  it('finds a step with too few people of its own', async () => {
    const map = officeMap(4, 100)
    const slow = { ...map, nodes: map.nodes.map((n) => (n.id === 'check' ? { ...n, params: { ...n.params, meanHandleTime: 30 } } : n)) }
    const d = await fixesFor(slow)
    expect(d.title).toMatch(/^Check does not have enough people/)
    expect(fix(d, 'right-size')!.lines).toEqual([expect.stringMatching(/^Check: 2 → \d people$/)])
    expect(d.recommended).toBe('right-size')
  })
})

describe('what a fix is', () => {
  it('leaves the map alone, lists its changes, and holds the map with them', async () => {
    const map = officeMap(2)
    const copy = JSON.stringify(map)
    const d = await fixesFor(map)
    expect(JSON.stringify(map)).toBe(copy)
    for (const f of d.fixes.filter((x) => x.changes.length > 0)) expect(f.workflow).toEqual(applyChanges(map, f.changes))
  })

  it('gives the same answer every time', async () => {
    expect(await fixesFor(officeMap(2))).toEqual(await fixesFor(officeMap(2)))
  })

  it('needs fewer people when they may be busier', async () => {
    expect(desk(fix(await fixesFor(officeMap(2), 95), 'right-size')!)).toBeLessThan(desk(fix(await fixesFor(officeMap(2), 60), 'right-size')!))
  })
})

describe('the search', () => {
  it('can be cancelled, and then writes nothing', async () => {
    const store = createOrgStore()
    const map = officeMap(2)
    const going = store.getState().start(map, options, await before(map), 85, { executor: inThreadExecutor, parts: 1 })
    expect(store.getState().phase).toBe('running')
    store.getState().cancel()
    await going
    expect(store.getState()).toMatchObject({ phase: 'idle', diagnosis: null })
  })
})
