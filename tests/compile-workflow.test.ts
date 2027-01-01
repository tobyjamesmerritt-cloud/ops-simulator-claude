/**
 * The canvas workflow compiles into the discrete-event model, and the compiled model
 * gives the same answers as queueing theory and as the hand-built reference scenario.
 */
import { describe, it, expect } from 'vitest'
import type { Connection, Workflow, WorkflowNode } from '../src/types'
import { compileWorkflow, BELL_HANDLE_TIME_CV } from '../src/utils/compile-workflow'
import { runLengthMinutes } from '../src/utils/run-period'
import { runNetwork, trafficRates } from '../src/simulation/des/network'
import { replicate } from '../src/simulation/des/replications'
import { createRng } from '../src/simulation/des/rng'
import { mmc } from '../src/simulation/des/queueing-theory'
import { AUTO_CLAIMS_PER_MINUTE, DAY, referenceAutoPd } from './fixtures/reference-auto-pd'
import { AROUND_THE_CLOCK } from '../src/utils/working-hours'
import { NO_SHRINKAGE } from '../src/simulation/des/shrinkage'

function expectClose(sim: { mean: number; ci95: number }, theory: number): void {
  const tolerance = Math.max(3 * sim.ci95, 0.05 * Math.abs(theory))
  expect(Math.abs(sim.mean - theory)).toBeLessThanOrEqual(tolerance)
}

const at = { x: 0, y: 0 }
const input = (id: string, demandRate: number, demandUnit: 'hour' | 'day' = 'hour'): WorkflowNode =>
  ({ id, type: 'input', position: at, label: id, params: { demandRate, demandUnit, demandProfile: 'flat', startTime: 0 } })
const step = (id: string, p: Record<string, unknown>): WorkflowNode => ({
  id, type: 'processor', position: at, label: id,
  params: { staffCount: 1, meanHandleTime: 1, handleTimeDist: 'flat', igoRate: 1, nigoRate: 0, escalationRate: 0, reworkMultiplier: 1, ...p },
})
const junction = (id: string): WorkflowNode => ({ id, type: 'junction', position: at, label: id })
const end = (id: string): WorkflowNode => ({ id, type: 'endpoint', position: at, label: id })
const conn = (fromNode: string, fromPort: Connection['fromPort'], toNode: string, toPort: Connection['toPort'] = 'claims'): Connection =>
  ({ id: `${fromNode}.${fromPort}->${toNode}`, fromNode, fromPort, toNode, toPort })
// Staff on duty 24/7, because these tests compare with steady-state queueing theory.
const wf = (nodes: WorkflowNode[], connections: Connection[]): Workflow =>
  ({ nodes, connections, settings: { granularity: 'hour', speed: 1, runDuration: 100, workingHours: AROUND_THE_CLOCK } })

const messages = (w: Workflow): string => compileWorkflow(w).errors.map((e) => e.message).join(' | ')

const REPS = 30

describe('compile workflow: structure', () => {
  it('compiles input -> step -> end point', () => {
    const r = compileWorkflow(wf(
      [input('in', 30), step('a', { staffCount: 2, meanHandleTime: 3 }), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'done')],
    ))
    expect(r.errors).toEqual([])
    expect(r.model!.sources.map((s) => s.routes)).toEqual([[{ to: 'a', share: 100 }]])
    expect(r.model!.steps.map((s) => [s.id, s.servers, s.routes])).toEqual([['a', 2, [{ to: 'done', share: 100 }]]])
    expect(r.model!.exits).toEqual(['done'])
  })

  it('removes junctions: work goes straight to the junction target, through chains', () => {
    const r = compileWorkflow(wf(
      [input('in', 30), step('a', { igoRate: 0.5, escalationRate: 0.5 }), step('b', {}), junction('j1'), junction('j2'), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'j1', 'flowA'), conn('a', 'escalate', 'b'), conn('b', 'igo', 'j1', 'flowB'),
        conn('j1', 'merged', 'j2'), conn('j2', 'merged', 'done')],
    ))
    expect(r.errors).toEqual([])
    const a = r.model!.steps.find((s) => s.id === 'a')!
    expect(a.routes).toEqual([{ to: 'done', share: 50 }, { to: 'b', share: 50 }])
    expect(r.model!.steps.find((s) => s.id === 'b')!.routes).toEqual([{ to: 'done', share: 100 }])
  })

  it('marks NIGO back to a step as rework, and NIGO to an end point as an exit', () => {
    const r = compileWorkflow(wf(
      [input('in', 30), step('a', { igoRate: 0.8, nigoRate: 0.2 }), step('b', { igoRate: 0.9, nigoRate: 0.1 }), end('done'), end('rejected')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'b'), conn('a', 'nigo', 'a'), conn('b', 'igo', 'done'), conn('b', 'nigo', 'rejected')],
    ))
    expect(r.errors).toEqual([])
    expect(r.model!.steps[0].routes).toEqual([{ to: 'b', share: 80 }, { to: 'a', share: 20, rework: true }])
    expect(r.model!.steps[1].routes).toEqual([{ to: 'done', share: 90 }, { to: 'rejected', share: 10 }])
  })

  it('keeps labels and the overload multiple for each step', () => {
    const nodes = [input('in', 30), step('a', { failThreshold: 10 }), end('done')]
    nodes[1].label = 'First notice of loss'
    const r = compileWorkflow(wf(nodes, [conn('in', 'claims', 'a'), conn('a', 'igo', 'done')]))
    expect(r.labels.a).toBe('First notice of loss')
    expect(r.overloadMultiple).toEqual({ a: 10 })
  })

  it('run length follows the granularity', () => {
    expect(runLengthMinutes({ granularity: 'minute', speed: 1, runDuration: 90 })).toBe(90)
    expect(runLengthMinutes({ granularity: 'hour', speed: 1, runDuration: 100 })).toBe(6000)
    expect(runLengthMinutes({ granularity: 'day', speed: 1, runDuration: 30 })).toBe(30 * DAY)
  })
})

describe('compile workflow: errors (nothing defaulted silently)', () => {
  const base = (p: Record<string, unknown>, extra: Connection[] = []) => wf(
    [input('in', 30), step('a', p), end('done')],
    [conn('in', 'claims', 'a'), conn('a', 'igo', 'done'), ...extra],
  )

  it('rejects an IGO / NIGO / escalate split that does not total 100%', () => {
    expect(messages(base({ igoRate: 0.85, nigoRate: 0.1 }, [conn('a', 'nigo', 'a')]))).toMatch(/add up to 95%\. They must add up to exactly 100%/)
    expect(messages(base({ igoRate: 1.2, nigoRate: -0.2 }, [conn('a', 'nigo', 'a')]))).toMatch(/"Not in good order \(NIGO\)" must be a percentage from 0 to 100/)
  })

  it('rejects a share that has no connection', () => {
    expect(messages(base({ igoRate: 0.9, escalationRate: 0.1 }))).toMatch(/10% of its work leaves by the red dot, "Escalated", but that dot has no line/)
  })

  it('a line drawn from the wrong dot is one message that says how to fix it (SIM-106)', () => {
    const r = compileWorkflow(wf(
      [input('in', 30), step('Good', {}), end('done')],
      [conn('in', 'claims', 'Good'), conn('Good', 'nigo', 'done')],
    ))
    expect(r.warnings).toEqual([])
    expect(r.errors.map((e) => e.message)).toEqual([
      'Step "Good": 100% of its work leaves by the green dot, "In good order (IGO)", but that dot has no line. ' +
      'Its line starts at the amber dot, which gets 0%. Move the start of that line to the green dot, or select the step and choose "Use one exit".',
    ])
  })

  it('rejects missing staff, handle time or shape instead of guessing', () => {
    expect(messages(base({ staffCount: 0 }))).toMatch(/"People on the step"/)
    expect(messages(base({ staffCount: 2.5 }))).toMatch(/"People on the step"/)
    expect(messages(base({ meanHandleTime: undefined }))).toMatch(/average handle time/)
    expect(messages(base({ handleTimeDist: 'spiky' }))).toMatch(/handle time shape/)
    expect(messages(base({ failThreshold: 0 }))).toMatch(/"Overload at backlog"/)
  })

  it('rejects bad inputs', () => {
    const w = base({})
    w.nodes[0].params = { demandRate: 0, demandUnit: 'year' }
    expect(messages(w)).toMatch(/"Work arriving" must be more than 0.*demand unit/)
    expect(messages(wf([input('in', 5), end('done')], [conn('in', 'claims', 'done')]))).toMatch(/straight to an end point/)
    expect(messages(wf([input('in', 5), step('a', {}), end('done')], [conn('a', 'igo', 'done')]))).toMatch(/has no line/)
  })

  it('rejects connections of the wrong type', () => {
    const w = base({}, [conn('done', 'merged', 'a'), conn('a', 'merged', 'done'), conn('a', 'escalate', 'in'), conn('ghost', 'igo', 'a')])
    const m = messages(w)
    expect(m).toMatch(/a endpoint cannot send work from port "merged"/)
    expect(m).toMatch(/a processor cannot send work from port "merged"/)
    expect(m).toMatch(/a input cannot receive work/)
    expect(m).toMatch(/unknown node "ghost"/)
  })

  it('rejects two connections from one port, junction loops and dead-end junctions', () => {
    expect(messages(base({}, [conn('a', 'igo', 'a')]))).toMatch(/more than one connection/)
    const loop = wf(
      [input('in', 30), step('a', {}), junction('j1'), junction('j2'), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'j1'), conn('j1', 'merged', 'j2'), conn('j2', 'merged', 'j1')],
    )
    expect(messages(loop)).toMatch(/junctions form a loop/)
    const dead = wf([input('in', 30), step('a', {}), junction('j'), end('done')], [conn('in', 'claims', 'a'), conn('a', 'igo', 'j')])
    expect(messages(dead)).toMatch(/junction "j" has no outgoing connection/)
  })

  it('passes the engine check: work that can never finish is an error', () => {
    const w = wf(
      [input('in', 30), step('a', {}), step('b', {}), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'b'), conn('b', 'igo', 'a')],
    )
    const r = compileWorkflow(w)
    expect(r.model).toBeNull()
    expect(r.errors.map((e) => e.message).join()).toMatch(/Step "a": its work can never finish/)
  })

  it('an empty canvas needs an input and an end point', () => {
    expect(messages(wf([], []))).toMatch(/Add an input.*Add an end point/)
  })

  it('warns about settings the engine does not use yet, and still compiles', () => {
    const w = base({ reworkMultiplier: 1.5, igoRate: 1 }, [conn('a', 'nigo', 'a')])
    w.nodes[0].params = { demandRate: 30, demandUnit: 'hour', demandProfile: 'peaky', startTime: 8 }
    const r = compileWorkflow(w)
    expect(r.errors).toEqual([])
    const m = r.warnings.map((x) => x.message).join(' | ')
    expect(m).toMatch(/rework multiplier 1.5 is not used yet/)
    expect(m).toMatch(/amber dot, "Not in good order \(NIGO\)", has a line but gets 0%/)
    expect(m).toMatch(/demand profile "peaky" is not used yet/)
    expect(m).toMatch(/start time is not used yet/)
  })
})

describe('compile workflow: the compiled model gives the right answers', () => {
  it('handle time shapes have the requested mean ("bell" is log-normal, cv 0.5)', () => {
    const w = (dist: string) => wf(
      [input('in', 30), step('a', { meanHandleTime: 8, handleTimeDist: dist }), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'done')],
    )
    for (const dist of ['flat', 'bell']) {
      const service = compileWorkflow(w(dist)).model!.steps[0].service
      const rng = createRng(7)
      const xs = Array.from({ length: 200_000 }, () => service(rng))
      const mean = xs.reduce((s, x) => s + x, 0) / xs.length
      const cv = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / xs.length) / mean
      expect(mean).toBeCloseTo(8, 1)
      expect(cv).toBeCloseTo(dist === 'bell' ? BELL_HANDLE_TIME_CV : 1, 1)
    }
  })

  it('per hour and per day demand give the right arrival rate', () => {
    const w = (rate: number, unit: 'hour' | 'day') => wf(
      [input('in', rate, unit), step('a', { staffCount: 5 }), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'done')],
    )
    for (const [rate, unit, perDay] of [[12, 'hour', 288], [288, 'day', 288]] as const) {
      const r = runNetwork(compileWorkflow(w(rate, unit)).model!, { duration: 100 * DAY, seed: 3 })
      expect(r.arrived / 100).toBeGreaterThan(perDay * 0.97)
      expect(r.arrived / 100).toBeLessThan(perDay * 1.03)
    }
  })

  it('a canvas M/M/3 step matches Erlang C', () => {
    // 50 per hour, 3 staff, 3 minutes each: utilisation 83%.
    const model = { ...compileWorkflow(wf(
      [input('in', 50), step('a', { staffCount: 3, meanHandleTime: 3 }), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'done')],
    )).model!, defaultShrinkage: NO_SHRINKAGE }
    const theory = mmc(3, 50 / 60, 1 / 3)
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 50_000, warmup: 5_000, seed })
      return { wait: r.steps.a.meanWait, util: r.steps.a.utilisation }
    }, REPS)
    expectClose(sim.wait, theory.meanWait)
    expectClose(sim.util, theory.utilisation)
  })

  it('a canvas NIGO loop matches Jackson theory for rework', () => {
    // 18 per hour, 40% NIGO back to the same step: effective 30 per hour, 1 minute each.
    const model = { ...compileWorkflow(wf(
      [input('in', 18), step('a', { igoRate: 0.6, nigoRate: 0.4 }), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'done'), conn('a', 'nigo', 'a')],
    )).model!, defaultShrinkage: NO_SHRINKAGE }
    const eff = mmc(1, 0.5, 1)
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 50_000, warmup: 5_000, seed })
      return { util: r.steps.a.utilisation, wait: r.steps.a.meanWait, rework: r.meanReworkPerItem }
    }, REPS)
    expectClose(sim.util, eff.utilisation)
    expectClose(sim.wait, eff.meanWait)
    expectClose(sim.rework, 0.4 / 0.6)
  })

  it('is deterministic: same canvas and seed give identical results', () => {
    const w = wf(
      [input('in', 40), step('a', { staffCount: 2, meanHandleTime: 2, handleTimeDist: 'bell', igoRate: 0.9, nigoRate: 0.1 }), end('done')],
      [conn('in', 'claims', 'a'), conn('a', 'igo', 'done'), conn('a', 'nigo', 'a')],
    )
    const run = () => runNetwork(compileWorkflow(w).model!, { duration: 20_000, seed: 11 })
    expect(run()).toEqual(run())
  })
})

describe('compile workflow: reference claims scenario on the canvas (Auto PD, synthetic)', () => {
  // The canvas has no triangular handle times, no external waits and no 60/40 auto-assign
  // split, so this is the reference flow simplified to what the canvas can express:
  // channels -> FNOL (15% NIGO back) -> triage (5% to SIU) -> handling -> payment -> closed.
  const perDay = AUTO_CLAIMS_PER_MINUTE * DAY // about 219 a day
  const canvas = wf(
    [
      input('channels', perDay, 'day'),
      step('fnol', { staffCount: 6, meanHandleTime: 25, handleTimeDist: 'bell', igoRate: 0.85, nigoRate: 0.15 }),
      step('triage', { staffCount: 3, meanHandleTime: 35 / 3, handleTimeDist: 'bell', igoRate: 0.95, escalationRate: 0.05 }),
      step('handling', { staffCount: 50, meanHandleTime: 300, handleTimeDist: 'bell' }),
      step('payment', { staffCount: 3, meanHandleTime: 15, handleTimeDist: 'bell' }),
      end('closed'), end('siu-referral'),
    ],
    [
      conn('channels', 'claims', 'fnol'), conn('fnol', 'igo', 'triage'), conn('fnol', 'nigo', 'fnol'),
      conn('triage', 'igo', 'handling'), conn('triage', 'escalate', 'siu-referral'),
      conn('handling', 'igo', 'payment'), conn('payment', 'igo', 'closed'),
    ],
  )

  it('compiles to the same visit rates as the hand-built reference model', () => {
    const compiled = compileWorkflow(canvas)
    expect(compiled.errors).toEqual([])
    const rates = trafficRates(compiled.model!, { channels: 1 / AUTO_CLAIMS_PER_MINUTE })
    const reference = trafficRates(referenceAutoPd({ nigoWaitShare: 0 }), { channels: 1 / AUTO_CLAIMS_PER_MINUTE })
    for (const id of ['fnol', 'triage', 'handling', 'payment']) expect(rates[id]).toBeCloseTo(reference[id], 12)
  })

  it('utilisation, SIU share and rework match the assumptions', () => {
    // Theory check: the canvas has no shrinkage setting yet, so opt out explicitly.
    const model = { ...compileWorkflow(canvas).model!, defaultShrinkage: NO_SHRINKAGE }
    const rates = trafficRates(model, { channels: 1 / AUTO_CLAIMS_PER_MINUTE })
    const mean: Record<string, number> = { fnol: 25, triage: 35 / 3, handling: 300, payment: 15 }
    const staff: Record<string, number> = { fnol: 6, triage: 3, handling: 50, payment: 3 }
    const sim = replicate((seed) => {
      const r = runNetwork(model, { duration: 60 * DAY, warmup: 5 * DAY, seed })
      const out = r.exited.closed + r.exited['siu-referral']
      return {
        fnol: r.steps.fnol.utilisation, triage: r.steps.triage.utilisation,
        handling: r.steps.handling.utilisation, payment: r.steps.payment.utilisation,
        siu: r.exited['siu-referral'] / out, rework: r.meanReworkPerItem,
      }
    }, 10)
    for (const id of ['fnol', 'triage', 'handling', 'payment'] as const) {
      expectClose(sim[id], (rates[id] * mean[id]) / staff[id])
    }
    expectClose(sim.siu, 0.05)
    expectClose(sim.rework, 0.15 / 0.85)
  })
})
