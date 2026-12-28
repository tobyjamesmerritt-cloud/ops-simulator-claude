/**
 * SIM-44: building a workflow in the app. Every palette and inspector edit goes through
 * these pure functions, so a workflow built from scratch is valid, saves, reloads and runs.
 */
import { describe, it, expect } from 'vitest'
import type { Workflow } from '../src/types'
import {
  addNode, connect, emptyWorkflow, moveNode, nextNodeId, joinExits, percentToRate, rateToPercent, reconnect, splitStep, stepSplits,
  removeConnections, removeNodes, updateNode, NEW_STEP_PARAMS,
} from '../src/canvas/workflow-edit'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { reopen } from './fixtures/reopen'

const SETTINGS: Workflow['settings'] = { granularity: 'day', speed: 1, runDuration: 14 }

function ok(r: ReturnType<typeof connect>): Workflow {
  if (!r.ok) throw new Error(r.reason)
  return r.workflow
}

/** Input -> step -> end point, built only with palette operations. */
function buildSimple(): { w: Workflow; input: string; step: string; end: string } {
  let w = emptyWorkflow(SETTINGS)
  const a = addNode(w, 'input', { x: 0, y: 0 }); w = a.workflow
  const b = addNode(w, 'processor', { x: 200, y: 0 }); w = b.workflow
  const c = addNode(w, 'endpoint', { x: 400, y: 0 }); w = c.workflow
  w = ok(connect(w, a.id, 'claims', b.id, 'claims'))
  w = ok(connect(w, b.id, 'igo', c.id, 'claims'))
  return { w, input: a.id, step: b.id, end: c.id }
}

describe('workflow edits (SIM-44)', () => {
  it('a workflow built from the palette compiles and runs without errors', () => {
    const { w } = buildSimple()
    const r = compileWorkflow(w)
    expect(r.errors).toEqual([])
    expect(r.model?.steps).toHaveLength(1)
  })

  it('round-trips through Save and Open unchanged', () => {
    const { w } = buildSimple()
    expect(reopen(w)).toEqual(w)
  })

  it('gives each new node a unique, readable id', () => {
    let w = emptyWorkflow(SETTINGS)
    w = addNode(w, 'processor', { x: 0, y: 0 }).workflow
    w = addNode(w, 'processor', { x: 0, y: 0 }).workflow
    expect(w.nodes.map((n) => n.id)).toEqual(['step-1', 'step-2'])
    w = removeNodes(w, ['step-1'])
    expect(nextNodeId(w, 'processor')).toBe('step-1')
  })

  it('new steps start fully configured, with routing totalling 100%', () => {
    const p = NEW_STEP_PARAMS
    expect(p.igoRate + p.nigoRate + p.escalationRate).toBe(1)
    const { w, step } = buildSimple()
    expect(w.nodes.find((n) => n.id === step)?.params).toEqual(NEW_STEP_PARAMS)
  })

  it('does not change the workflow it was given', () => {
    const { w, step } = buildSimple()
    const before = JSON.stringify(w)
    updateNode(w, step, { label: 'x', params: { staffCount: 9 } })
    moveNode(w, step, { x: 9, y: 9 })
    removeNodes(w, [step])
    expect(JSON.stringify(w)).toBe(before)
  })

  it('edits merge into existing settings', () => {
    const { w, step } = buildSimple()
    const next = updateNode(w, step, { label: 'Triage', params: { staffCount: 4 } })
    const n = next.nodes.find((x) => x.id === step)!
    expect(n.label).toBe('Triage')
    expect(n.params).toEqual({ ...NEW_STEP_PARAMS, staffCount: 4 })
  })

  it('removing a node removes its connections', () => {
    const { w, step } = buildSimple()
    const next = removeNodes(w, [step])
    expect(next.connections).toEqual([])
    expect(next.nodes.map((n) => n.type)).toEqual(['input', 'endpoint'])
  })

  it('removes a single connection', () => {
    const { w } = buildSimple()
    const next = removeConnections(w, [w.connections[0].id])
    expect(next.connections).toHaveLength(1)
  })

  describe('connections are typed and checked (hard constraint 6)', () => {
    const { w, input, step, end } = buildSimple()
    const reason = (r: ReturnType<typeof connect>): string => (r.ok ? 'ok' : r.reason)

    it('rejects a port the node does not have', () => {
      expect(reason(connect(w, input, 'igo', step, 'claims'))).toMatch(/cannot send/)
      expect(reason(connect(w, step, 'nigo', end, 'flowA'))).toMatch(/cannot receive/)
    })
    it('rejects work into an input or out of an end point', () => {
      expect(reason(connect(w, step, 'nigo', input, 'claims'))).toMatch(/cannot receive/)
      expect(reason(connect(w, end, 'claims', step, 'claims'))).toMatch(/cannot send/)
    })
    it('rejects a second connection from the same port', () => {
      expect(reason(connect(w, step, 'igo', end, 'claims'))).toMatch(/already connected/)
    })
    it('rejects a node connecting to itself and unknown nodes', () => {
      expect(reason(connect(w, step, 'nigo', step, 'claims'))).toMatch(/itself/)
      expect(reason(connect(w, step, 'nigo', 'nope', 'claims'))).toMatch(/both ends/)
    })
    it('accepts NIGO back to an earlier step (rework)', () => {
      const b = addNode(w, 'processor', { x: 0, y: 0 })
      const r = connect(b.workflow, step, 'nigo', b.id, 'claims')
      expect(r.ok).toBe(true)
    })
  })

  describe('one exit until the work splits (SIM-108)', () => {
    const { w, step, end } = buildSimple()

    it('a new step has one exit', () => expect(stepSplits(w, step)).toBe(false))
    it('splitting keeps the line and totals 100%', () => {
      const next = splitStep(w, step)
      expect(stepSplits(next, step)).toBe(true)
      expect(next.connections).toEqual(w.connections)
      expect(compileWorkflow(next).errors.map((e) => e.message).join()).not.toMatch(/add up to/)
    })
    it('using one exit again gives back the same map', () => {
      let next = splitStep(w, step)
      next = ok(connect(next, step, 'nigo', end, 'claims'))
      expect(joinExits(next, step)).toEqual(w)
    })
    it('a step whose only line starts at the amber dot can be put right in one click', () => {
      const amber = ok(reconnect(w, w.connections[1].id, step, 'nigo', end, 'claims'))
      expect(stepSplits(amber, step)).toBe(true)
      expect(compileWorkflow(amber).model).toBeNull()
      const fixed = joinExits(amber, step)
      expect(fixed).toEqual(w)
      expect(compileWorkflow(fixed).errors).toEqual([])
    })
  })

  describe('moving a line (SIM-103)', () => {
    const { w, input, step, end } = buildSimple()
    const [first, second] = w.connections
    const extra = addNode(w, 'endpoint', { x: 0, y: 0 })

    it('moves the far end to another node and keeps the other lines', () => {
      const next = ok(reconnect(extra.workflow, second.id, step, 'igo', extra.id, 'claims'))
      expect(next.connections).toHaveLength(2)
      expect(next.connections[0]).toEqual(first)
      expect(next.connections[1]).toMatchObject({ fromNode: step, fromPort: 'igo', toNode: extra.id })
    })
    it('moves the near end to another output of the same step', () => {
      const next = ok(reconnect(w, second.id, step, 'nigo', end, 'claims'))
      expect(next.connections[1]).toMatchObject({ fromPort: 'nigo', toNode: end })
    })
    it('leaves the old port free, and a new line there gets its own id', () => {
      const moved = ok(reconnect(w, second.id, step, 'nigo', end, 'claims'))
      const next = ok(connect(moved, step, 'igo', end, 'claims'))
      expect(new Set(next.connections.map((c) => c.id)).size).toBe(3)
    })
    it('allows putting the end back where it was', () => {
      expect(ok(reconnect(w, second.id, step, 'igo', end, 'claims'))).toEqual(w)
    })
    it('follows the same rules as a new line (hard constraint 6)', () => {
      const both = ok(connect(extra.workflow, step, 'nigo', extra.id, 'claims'))
      expect(reconnect(both, second.id, step, 'nigo', end, 'claims')).toMatchObject({ ok: false })
      expect(reconnect(w, second.id, step, 'igo', input, 'claims')).toMatchObject({ ok: false })
      expect(reconnect(w, 'gone', step, 'igo', end, 'claims')).toMatchObject({ ok: false })
    })
  })

  describe('percent entry for routing (hard constraint 5)', () => {
    it('typed percentages that total 100 compile as exactly 100%', () => {
      for (const [igo, nigo, esc] of [[85, 15, 0], [33.3, 33.3, 33.4], [70.25, 19.75, 10], [0.1, 0.2, 99.7]]) {
        const { w, step } = buildSimple()
        let next = updateNode(w, step, {
          params: { igoRate: percentToRate(igo), nigoRate: percentToRate(nigo), escalationRate: percentToRate(esc) },
        })
        const extra = addNode(next, 'endpoint', { x: 0, y: 0 })
        next = ok(connect(extra.workflow, step, 'nigo', extra.id, 'claims'))
        next = ok(connect(next, step, 'escalate', extra.id, 'claims'))
        const errors = compileWorkflow(next).errors.map((e) => e.message)
        expect(errors.filter((m) => m.includes('add up to'))).toEqual([])
      }
    })
    it('converts back to the same percentage', () => {
      for (const v of [0, 0.1, 15, 33.3, 85, 100]) expect(rateToPercent(percentToRate(v))).toBe(v)
    })
    it('a total that is off is still reported', () => {
      const { w, step } = buildSimple()
      const next = updateNode(w, step, { params: { igoRate: percentToRate(90) } })
      expect(compileWorkflow(next).errors.map((e) => e.message).join()).toMatch(/must add up to exactly 100%/)
    })
  })

  it('a cleared number box is reported at run time, not guessed', () => {
    const { w, step } = buildSimple()
    const saved = reopen(updateNode(w, step, { params: { staffCount: NaN } }))
    expect(compileWorkflow(saved).errors.map((e) => e.message).join()).toMatch(/"People on the step"/)
  })
})
