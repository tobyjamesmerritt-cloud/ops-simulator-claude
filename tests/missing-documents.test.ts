/**
 * SIM-32 (REQ-032): the "Missing documents" setting on a step compiles onto the engine's
 * chase loop, keeps the routing split at exactly 100%, opens and saves with the project,
 * and runs with the shares and chase work that the settings imply.
 */
import { describe, it, expect } from 'vitest'
import type { Connection, Workflow, WorkflowNode } from '../src/types'
import { compileWorkflow, runLengthMinutes } from '../src/utils/compile-workflow'
import { chaseLoopOdds, runNetwork } from '../src/simulation/des/network'
import { createRng } from '../src/simulation/des/rng'
import { curveFromSpec } from '../src/simulation/des/curves'
import {
  MISSING_DOCUMENTS_DEFAULTS, chaseRounds, defaultMissingDocuments, unansweredShare, type MissingDocuments,
} from '../src/utils/missing-documents'
import { lognormalFromTypicalSlow, Z90 } from '../src/utils/typical-slow'
import { emptyProject, currentWorkflow, withCurrentWorkflow } from '../src/project/project'
import { parseProject, ProjectFileError, serializeProject } from '../src/project/project-file'

const at = { x: 0, y: 0 }
const input = (id: string, demandRate: number): WorkflowNode =>
  ({ id, type: 'input', position: at, label: id, params: { demandRate, demandUnit: 'hour', demandProfile: 'flat', startTime: 0 } })
const step = (id: string, p: Record<string, unknown> = {}): WorkflowNode => ({
  id, type: 'processor', position: at, label: id,
  params: { staffCount: 1, meanHandleTime: 1, handleTimeDist: 'flat', igoRate: 1, nigoRate: 0, escalationRate: 0, reworkMultiplier: 1, ...p },
})
const junction = (id: string): WorkflowNode => ({ id, type: 'junction', position: at, label: id })
const end = (id: string): WorkflowNode => ({ id, type: 'endpoint', position: at, label: id })
const conn = (fromNode: string, fromPort: Connection['fromPort'], toNode: string, toPort: Connection['toPort'] = 'claims'): Connection =>
  ({ id: `${fromNode}.${fromPort}->${toNode}`, fromNode, fromPort, toNode, toPort })
const wf = (nodes: WorkflowNode[], connections: Connection[], runDuration = 100): Workflow =>
  ({ nodes, connections, settings: { granularity: 'hour', speed: 1, runDuration } })

const md = (change: Partial<MissingDocuments> = {}): MissingDocuments => ({ ...defaultMissingDocuments(), ...change })

/** in -> a -> done, plus an adjuster step for unanswered work. */
function intake(missing: MissingDocuments | undefined, split: Record<string, number> = {}, runDuration = 100): Workflow {
  const extra = split.nigoRate ? [conn('a', 'nigo', 'a'), conn('a', 'escalate', 'adj')] : []
  return wf(
    [input('in', 10), step('a', { staffCount: 5, meanHandleTime: 10, ...split, ...(missing ? { missingDocuments: missing } : {}) }), step('adj', { staffCount: 2 }), end('done')],
    [conn('in', 'claims', 'a'), conn('a', 'igo', 'done'), conn('adj', 'igo', 'done'), ...extra],
    runDuration,
  )
}
const messages = (w: Workflow): string => compileWorkflow(w).errors.map((e) => e.message).join(' | ')

describe('typical (slow) times', () => {
  it('gives a lognormal with that median and 90th percentile', () => {
    const c = lognormalFromTypicalSlow(5, 14)
    const sigma = Math.sqrt(Math.log(1 + c.cv * c.cv))
    const median = c.mean / Math.sqrt(1 + c.cv * c.cv)
    expect(median).toBeCloseTo(5, 10)
    expect(median * Math.exp(Z90 * sigma)).toBeCloseTo(14, 10)
  })

  it('samples to the same median and 90th percentile', () => {
    const draw = curveFromSpec(lognormalFromTypicalSlow(5, 14))
    const rng = createRng(11)
    const xs = Array.from({ length: 40_000 }, () => draw(rng)).sort((a, b) => a - b)
    expect(xs[Math.floor(xs.length * 0.5)]).toBeGreaterThan(4.8)
    expect(xs[Math.floor(xs.length * 0.5)]).toBeLessThan(5.2)
    expect(xs[Math.floor(xs.length * 0.9)]).toBeGreaterThan(13.3)
    expect(xs[Math.floor(xs.length * 0.9)]).toBeLessThan(14.7)
  })

  it('refuses a slow time that is not above the typical one', () => {
    expect(() => lognormalFromTypicalSlow(5, 5)).toThrow()
    expect(() => lognormalFromTypicalSlow(0, 5)).toThrow()
  })
})

describe('missing documents: defaults (Reference Scenario v1.0)', () => {
  it('are 15% of work, reply in 5 (14) days, 70% reply each time, up to 3 chases, 8 minutes a chase', () => {
    expect(MISSING_DOCUMENTS_DEFAULTS.sharePercent).toBe(15)
    const reply = MISSING_DOCUMENTS_DEFAULTS.replyTimeCurve as { type: string; mean: number; cv: number }
    expect(reply).toEqual({ type: 'lognormal', mean: 6.9, cv: 0.95 })
    const median = reply.mean / Math.sqrt(1 + reply.cv ** 2)
    expect(Math.abs(median - 5)).toBeLessThan(0.05)
    expect(Math.abs(median * Math.exp(Z90 * Math.sqrt(Math.log(1 + reply.cv ** 2))) - 14)).toBeLessThan(0.15)
    expect(MISSING_DOCUMENTS_DEFAULTS.replyPercent).toBe(70)
    expect(MISSING_DOCUMENTS_DEFAULTS.chases).toBe(3)
    expect(MISSING_DOCUMENTS_DEFAULTS.chaseTimeCurve).toEqual({ type: 'constant', value: 8 })
    expect(MISSING_DOCUMENTS_DEFAULTS.unansweredTo).toBe('')
  })

  it('hand out a fresh copy each time, so editing one step does not change another', () => {
    const a = defaultMissingDocuments()
    ;(a.chaseTimeCurve as { value: number }).value = 99
    expect(defaultMissingDocuments().chaseTimeCurve).toEqual({ type: 'constant', value: 8 })
  })

  it('3 chases are 4 waits, so 0.3^4 of the work never gets a reply', () => {
    expect(chaseRounds(3)).toBe(4)
    expect(unansweredShare(MISSING_DOCUMENTS_DEFAULTS)).toBeCloseTo(0.3 ** 4, 12)
  })
})

describe('missing documents: compiling', () => {
  it('changes nothing when the setting is off', () => {
    const r = compileWorkflow(intake(undefined))
    expect(r.errors).toEqual([])
    expect(r.model!.steps.find((s) => s.id === 'a')!.routes).toEqual([{ to: 'done', share: 100 }])
  })

  it('takes its share first and keeps the rest of the split, totalling exactly 100% (hard constraint 5)', () => {
    const r = compileWorkflow(intake(md(), { igoRate: 0.8, nigoRate: 0.15, escalationRate: 0.05 }))
    expect(r.errors).toEqual([])
    const routes = r.model!.steps.find((s) => s.id === 'a')!.routes
    expect(routes.map((x) => [x.to, +x.share.toFixed(9)])).toEqual([['a', 15], ['done', 68], ['a', 12.75], ['adj', 4.25]])
    expect(routes.reduce((s, x) => s + x.share, 0)).toBeCloseTo(100, 12)
  })

  it('sends replied work back to the step as rework, chased by the step itself', () => {
    const r = compileWorkflow(intake(md({ unansweredTo: 'adj' })))
    const [loop] = r.model!.steps.find((s) => s.id === 'a')!.routes
    expect(loop).toMatchObject({ to: 'a', share: 15, rework: true })
    expect(loop.chase).toMatchObject({ by: 'a', responsePercent: 70, attempts: 4, giveUpTo: 'adj' })
  })

  it('reads the reply time in days and the chase time in minutes', () => {
    const r = compileWorkflow(intake(md({ replyTimeCurve: { type: 'constant', value: 2 }, chaseTimeCurve: { type: 'constant', value: 8 } })))
    const [loop] = r.model!.steps.find((s) => s.id === 'a')!.routes
    const rng = createRng(1)
    expect(loop.wait!(rng)).toBe(2 * 1440)
    expect(loop.chase!.contact(rng)).toBe(8)
  })

  it('sends unanswered work where in-good-order work goes, unless told otherwise, through junctions', () => {
    const w = wf(
      [input('in', 10), step('a', { missingDocuments: md() }), junction('j'), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'j', 'flowA'), conn('j', 'merged', 'done')],
    )
    const r = compileWorkflow(w)
    expect(r.errors).toEqual([])
    expect(r.model!.steps[0].routes[0].chase!.giveUpTo).toBe('done')
  })

  it('leaves out the loop at 0% and keeps the split as it was', () => {
    const r = compileWorkflow(intake(md({ sharePercent: 0 })))
    expect(r.errors).toEqual([])
    expect(r.model!.steps.find((s) => s.id === 'a')!.routes).toEqual([{ to: 'done', share: 100 }])
  })

  it('names each value that is missing or out of range', () => {
    expect(messages(intake(md({ sharePercent: 100 })))).toMatch(/missing documents: "Share of finished work" must be .* under 100/)
    expect(messages(intake(md({ sharePercent: NaN })))).toMatch(/"Share of finished work"/)
    expect(messages(intake(md({ replyPercent: 120 })))).toMatch(/"Chance of a reply each time" must be a percentage from 0 to 100/)
    expect(messages(intake(md({ chases: 1.5 })))).toMatch(/"Chases at most" must be a whole number/)
    expect(messages(intake(md({ replyTimeCurve: { type: 'constant', value: -1 } })))).toMatch(/customer reply time/)
    expect(messages(intake(md({ chaseTimeCurve: { type: 'nope' } as never })))).toMatch(/time per chase/)
    expect(messages(intake(md({ unansweredTo: 'gone' })))).toMatch(/no longer on the map/)
    expect(messages(intake(md({ unansweredTo: 'in' })))).toMatch(/no longer on the map/)
    expect(compileWorkflow(intake(md({ replyPercent: 120 }))).model).toBeNull()
  })

  it('asks where unanswered work goes when the step has no in-good-order line', () => {
    const w = wf(
      [input('in', 10), step('a', { igoRate: 0, escalationRate: 1, missingDocuments: md() }), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'escalate', 'done')],
    )
    expect(messages(w)).toMatch(/choose where work goes when the customer never replies/)
    const fixed = wf(w.nodes.map((n) => (n.id === 'a' ? { ...n, params: { ...n.params, missingDocuments: md({ unansweredTo: 'done' }) } } : n)), w.connections)
    expect(messages(fixed)).toBe('')
  })
})

describe('missing documents: running', () => {
  // 50% reply each time and 1 chase: a quarter never reply, half a chase per loop.
  const settings = md({ replyPercent: 50, chases: 1, replyTimeCurve: { type: 'constant', value: 1 }, unansweredTo: 'adj' })
  const workflow = intake(settings, {}, 24 * 120)
  const model = compileWorkflow(workflow).model!
  const r = runNetwork(model, { duration: runLengthMinutes(workflow.settings), seed: 3 })

  it('moves on unanswered the share the settings imply', () => {
    expect(r.chase.started).toBeGreaterThan(3000)
    expect(r.chase.movedOnUnanswered / r.chase.started).toBeCloseTo(unansweredShare(settings), 1)
    expect(Math.abs(r.chase.movedOnUnanswered / r.chase.started - 0.25)).toBeLessThan(0.03)
  })

  it('puts the chase work on the step: chases per loop and minutes per chase', () => {
    const a = r.steps.a
    const expected = chaseLoopOdds({ responsePercent: 50, attempts: chaseRounds(1) }).contacts
    expect(Math.abs(a.chaseContacts / r.chase.started - expected)).toBeLessThan(0.04)
    expect(a.chaseMinutes).toBeCloseTo(a.chaseContacts * 8, 6)
  })

  it('sends unanswered work to the chosen step and conserves work', () => {
    expect(r.steps.adj.arrived).toBe(r.chase.movedOnUnanswered)
    const exited = Object.values(r.exited).reduce((s, x) => s + x, 0)
    expect(r.arrived).toBe(exited + r.workInProgressAtEnd)
  })

  it('gives the same result for the same seed', () => {
    const again = runNetwork(compileWorkflow(workflow).model!, { duration: runLengthMinutes(workflow.settings), seed: 3 })
    expect(again.chase).toEqual(r.chase)
    expect(again.steps.a.chaseMinutes).toBe(r.steps.a.chaseMinutes)
  })
})

describe('missing documents: the project file', () => {
  const withSetting = (missing: unknown) => {
    const w = intake(md({ unansweredTo: 'adj' }))
    const nodes = w.nodes.map((n) => (n.id === 'a' ? { ...n, params: { ...n.params, missingDocuments: missing } } : n))
    return withCurrentWorkflow(emptyProject(w.settings), { ...w, nodes })
  }

  it('saves and opens the setting unchanged', () => {
    const project = withSetting(md({ unansweredTo: 'adj', sharePercent: 12.5 }))
    const back = parseProject(serializeProject(project))
    expect(currentWorkflow(back).nodes.find((n) => n.id === 'a')!.params!.missingDocuments).toEqual(md({ unansweredTo: 'adj', sharePercent: 12.5 }))
  })

  it('keeps an empty box empty, to be reported at Run', () => {
    const back = parseProject(serializeProject(withSetting(md({ chases: NaN }))))
    const value = currentWorkflow(back).nodes.find((n) => n.id === 'a')!.params!.missingDocuments as MissingDocuments
    expect(value.chases).toBeNaN()
    expect(messages(currentWorkflow(back))).toMatch(/"Chases at most"/)
  })

  it('refuses a file whose setting has the wrong shape, naming the place', () => {
    const open = (missing: unknown): string => {
      try {
        parseProject(serializeProject(withSetting(missing)))
      } catch (e) {
        expect(e).toBeInstanceOf(ProjectFileError)
        return (e as Error).message
      }
      throw new Error('the file was accepted')
    }
    expect(open('yes')).toMatch(/currentState\.nodes\[2\]\.missingDocuments must be a step setting/)
    expect(open({ ...md(), chases: 'three' })).toMatch(/missingDocuments needs chases as a number/)
    expect(open({ ...md(), replyTimeCurve: { type: 'wobbly' } })).toMatch(/missingDocuments\.replyTimeCurve must be a curve/)
    expect(open({ ...md(), unansweredTo: 5 })).toMatch(/needs unansweredTo as text/)
  })
})
