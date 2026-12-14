/**
 * Compiles the canvas workflow (input, processor, junction and endpoint nodes joined
 * by typed connections) into the discrete-event engine's NetworkModel, so the Run
 * button can use the new engine instead of the tick engine.
 *
 * Mapping:
 * - input     -> source: random (Poisson) arrivals at `demandRate` per hour or per day.
 * - processor -> step: `staffCount` workers on duty 24/7. Handle time is the step's
 *                `handleTimeCurve` (any curve from the library, SIM-41) or, in files
 *                without one, `meanHandleTime` minutes with the "flat"/"bell" shape.
 *                Finished work is split IGO / NIGO / escalate.
 *                NIGO back to a step is marked as rework.
 * - junction  -> removed; work entering a junction goes straight to its target.
 * - endpoint  -> exit.
 *
 * Nothing is defaulted silently: a missing or inconsistent setting is an error, and a
 * setting the engine does not use yet is a warning. The canvas is claims-flavoured
 * (port names), so this lives outside src/simulation, which stays generic.
 */
import type { Connection, Workflow, WorkflowNode } from '../types'
import { exponential, lognormal, type Sampler } from '../simulation/des/distributions'
import { curveFromSpec, curveMean, validateCurve, type CurveSpec } from '../simulation/des/curves'
import { shrinkageWarnings, validateNetwork, type NetworkModel, type Route, type SourceConfig, type StepConfig } from '../simulation/des/network'
import { shrinkageFromPercent, shrinkagePercentIssue, shrinkagePercentOf } from './shrinkage-setting'

export const MINUTES_PER_HOUR = 60
/** A "per day" demand rate is spread over the 24-hour world clock. */
export const MINUTES_PER_DAY = 1440
/**
 * Spread (coefficient of variation) used for the "bell" handle-time shape: a log-normal,
 * right-skewed, most items near the mean. 0.5 means a typical item is within about half
 * the mean either way. Open question for the PO; see the PR.
 */
export const BELL_HANDLE_TIME_CV = 0.5

const SHARE_TOLERANCE = 1e-9

/** Which ports each node type may use, and which node types may receive work. */
const OUT_PORTS: Record<WorkflowNode['type'], readonly Connection['fromPort'][]> = {
  input: ['claims'],
  processor: ['igo', 'nigo', 'escalate'],
  junction: ['merged'],
  endpoint: [],
}
const RECEIVES_WORK: Record<WorkflowNode['type'], boolean> = {
  input: false, processor: true, junction: true, endpoint: true,
}

export interface CompileIssue {
  /** Node or connection id the issue is about; empty for the whole workflow. */
  id: string
  message: string
}

export interface CompileResult {
  /** The engine model; null when there are errors. */
  model: NetworkModel | null
  /** Problems that stop the run. */
  errors: CompileIssue[]
  /** Settings that are present but not used by the engine yet. The run can go ahead. */
  warnings: CompileIssue[]
  /** Overload multiple (backlog ≥ N × daily intake) per step id, from `failThreshold`. */
  overloadMultiple: Record<string, number>
  /** Display label per source, step and exit id. */
  labels: Record<string, string>
  /** Shrinkage percentage applied to every step (SIM-45). */
  shrinkagePercent: number
}

type Params = Record<string, unknown>

function num(params: Params | undefined, key: string): number | undefined {
  const v = params?.[key]
  return typeof v === 'number' ? v : undefined
}

/** Run length in minutes for the workflow's run settings (`runDuration` periods). */
export function runLengthMinutes(settings: Workflow['settings']): number {
  const per = settings.granularity === 'minute' ? 1 : settings.granularity === 'hour' ? MINUTES_PER_HOUR : MINUTES_PER_DAY
  return settings.runDuration * per
}

export function compileWorkflow(workflow: Workflow): CompileResult {
  const errors: CompileIssue[] = []
  const warnings: CompileIssue[] = []
  const overloadMultiple: Record<string, number> = {}
  const labels: Record<string, string> = {}
  const err = (id: string, message: string): void => { errors.push({ id, message }) }

  const nodes = new Map<string, WorkflowNode>()
  for (const n of workflow.nodes) {
    if (nodes.has(n.id)) err(n.id, `duplicate node id "${n.id}"`)
    else if (!(n.type in OUT_PORTS)) err(n.id, `unknown node type "${String(n.type)}"`)
    else nodes.set(n.id, n)
  }

  // Connections: typed and checked before use (CLAUDE.md constraint 6).
  const outgoing = new Map<string, Connection[]>()
  for (const c of workflow.connections) {
    const from = nodes.get(c.fromNode)
    const to = nodes.get(c.toNode)
    if (!from) { err(c.id, `connection starts at unknown node "${c.fromNode}"`); continue }
    if (!to) { err(c.id, `connection ends at unknown node "${c.toNode}"`); continue }
    if (!OUT_PORTS[from.type].includes(c.fromPort)) {
      err(c.id, `a ${from.type} cannot send work from port "${c.fromPort}"`)
      continue
    }
    if (!RECEIVES_WORK[to.type]) { err(c.id, `a ${to.type} cannot receive work`); continue }
    if (c.fromNode === c.toNode && from.type === 'junction') { err(c.id, 'a junction cannot feed itself'); continue }
    const list = outgoing.get(c.fromNode) ?? []
    if (list.some((o) => o.fromPort === c.fromPort)) {
      err(c.id, `port "${c.fromPort}" of "${from.label || from.id}" has more than one connection; use a percentage split instead`)
      continue
    }
    list.push(c)
    outgoing.set(c.fromNode, list)
  }

  /** Follows junctions to the step or exit that actually receives the work. */
  const resolveTarget = (nodeId: string, connId: string): string | null => {
    const seen = new Set<string>()
    let id = nodeId
    for (;;) {
      const n = nodes.get(id)!
      if (n.type !== 'junction') return id
      if (seen.has(id)) { err(connId, `junctions form a loop at "${n.label || id}"`); return null }
      seen.add(id)
      const next = outgoing.get(id)?.[0]
      if (!next) { err(id, `junction "${n.label || id}" has no outgoing connection`); return null }
      id = next.toNode
    }
  }

  const sources: SourceConfig[] = []
  const steps: StepConfig[] = []
  const exits: string[] = []

  for (const n of nodes.values()) {
    const p = n.params as Params | undefined
    const name = n.label || n.id
    if (n.type === 'endpoint') {
      exits.push(n.id)
      labels[n.id] = name
    } else if (n.type === 'input') {
      labels[n.id] = name
      const rate = num(p, 'demandRate')
      const unit = p?.demandUnit
      if (!(rate !== undefined && rate > 0)) err(n.id, `"${name}": demand rate must be more than 0`)
      if (unit !== 'hour' && unit !== 'day') err(n.id, `"${name}": demand unit must be "hour" or "day"`)
      if (p?.demandProfile !== undefined && p.demandProfile !== 'flat') {
        warnings.push({ id: n.id, message: `"${name}": demand profile "${String(p.demandProfile)}" is not used yet; arrivals are flat` })
      }
      if (num(p, 'startTime')) {
        warnings.push({ id: n.id, message: `"${name}": start time is not used yet; arrivals start at time 0` })
      }
      const conn = outgoing.get(n.id)?.[0]
      if (!conn) err(n.id, `"${name}" is not connected to anything`)
      const to = conn ? resolveTarget(conn.toNode, conn.id) : null
      if (to && nodes.get(to)?.type === 'endpoint') err(n.id, `"${name}" sends work straight to an end point; connect it to a step`)
      if (rate !== undefined && rate > 0 && (unit === 'hour' || unit === 'day') && to) {
        const perMinute = rate / (unit === 'hour' ? MINUTES_PER_HOUR : MINUTES_PER_DAY)
        sources.push({ id: n.id, interarrival: exponential(1 / perMinute), routes: [{ to, share: 100 }] })
      }
    } else if (n.type === 'processor') {
      labels[n.id] = name
      const staff = num(p, 'staffCount')
      const mean = num(p, 'meanHandleTime')
      const dist = p?.handleTimeDist
      // A handle-time curve from the library (SIM-41) replaces the older average + shape.
      const curve = p?.handleTimeCurve
      let ok = true
      if (!(staff !== undefined && Number.isInteger(staff) && staff >= 1)) {
        err(n.id, `"${name}": staff count must be a whole number of at least 1`); ok = false
      }
      if (curve !== undefined) {
        const issues = validateCurve(curve, 'handle time')
        for (const i of issues) err(n.id, `"${name}": ${i.path}: ${i.message}`)
        if (issues.length) ok = false
        else if (!(curveMean(curve as CurveSpec) > 0)) { err(n.id, `"${name}": average handle time must be more than 0 minutes`); ok = false }
      } else {
        if (!(mean !== undefined && mean > 0)) { err(n.id, `"${name}": mean handle time must be more than 0 minutes`); ok = false }
        if (dist !== 'flat' && dist !== 'bell') { err(n.id, `"${name}": handle time shape must be "flat" or "bell"`); ok = false }
      }

      // Routing split must total exactly 100% (CLAUDE.md constraint 5).
      const shares: Record<'igo' | 'nigo' | 'escalate', number> = {
        igo: (num(p, 'igoRate') ?? 0) * 100,
        nigo: (num(p, 'nigoRate') ?? 0) * 100,
        escalate: (num(p, 'escalationRate') ?? 0) * 100,
      }
      const total = shares.igo + shares.nigo + shares.escalate
      for (const [port, share] of Object.entries(shares)) {
        if (!(Number.isFinite(share) && share >= 0 && share <= 100)) {
          err(n.id, `"${name}": ${port.toUpperCase()} rate must be between 0 and 1`); ok = false
        }
      }
      if (Math.abs(total - 100) > SHARE_TOLERANCE) {
        err(n.id, `"${name}": IGO + NIGO + escalate must total 100% (got ${+total.toFixed(6)}%)`); ok = false
      }

      const routes: Route[] = []
      const conns = outgoing.get(n.id) ?? []
      for (const port of ['igo', 'nigo', 'escalate'] as const) {
        const conn = conns.find((c) => c.fromPort === port)
        const share = shares[port]
        if (!conn) {
          if (share > 0) { err(n.id, `"${name}": ${port.toUpperCase()} is ${+share.toFixed(6)}% but not connected`); ok = false }
          continue
        }
        if (share === 0) {
          warnings.push({ id: conn.id, message: `"${name}": ${port.toUpperCase()} is connected but its rate is 0%, so no work uses it` })
          continue
        }
        const to = resolveTarget(conn.toNode, conn.id)
        if (!to) { ok = false; continue }
        const toStep = nodes.get(to)?.type === 'processor'
        routes.push(port === 'nigo' && toStep ? { to, share, rework: true } : { to, share })
      }

      const multiplier = num(p, 'reworkMultiplier')
      if (multiplier !== undefined && multiplier !== 1) {
        warnings.push({ id: n.id, message: `"${name}": rework multiplier ${multiplier} is not used yet; rework takes the normal handle time` })
      }
      const fail = num(p, 'failThreshold')
      if (fail !== undefined) {
        if (fail > 0) overloadMultiple[n.id] = fail
        else err(n.id, `"${name}": fail threshold must be more than 0`)
      }
      if (ok) {
        const service: Sampler = curve !== undefined
          ? curveFromSpec(curve as CurveSpec, `${n.id}.handleTimeCurve`)
          : dist === 'bell' ? lognormal(mean!, BELL_HANDLE_TIME_CV) : exponential(mean!)
        steps.push({ id: n.id, servers: staff!, service, routes })
      }
    }
  }

  if (!workflow.nodes.some((n) => n.type === 'input')) err('', 'add at least one input')
  if (!workflow.nodes.some((n) => n.type === 'endpoint')) err('', 'add at least one end point')

  const shrinkagePercent = shrinkagePercentOf(workflow.settings ?? ({} as Workflow['settings']))
  const shrinkageIssue = shrinkagePercentIssue(shrinkagePercent)
  if (shrinkageIssue) err('', shrinkageIssue)

  const model: NetworkModel = shrinkageIssue
    ? { sources, steps, exits }
    : { sources, steps, exits, defaultShrinkage: shrinkageFromPercent(shrinkagePercent) }
  if (errors.length === 0) {
    // Final check by the engine itself (e.g. work that can never reach an end point).
    for (const issue of validateNetwork(model)) {
      const m = /^(sources|steps|exits)\[(\d+)\]/.exec(issue.path)
      const id = m ? (m[1] === 'sources' ? sources : m[1] === 'steps' ? steps : exits.map((e) => ({ id: e })))[+m[2]]?.id ?? '' : ''
      const text = issue.message.replace(/"([^"]+)"/g, (_, x: string) => `"${labels[x] ?? x}"`)
      err(id, text)
    }
  }
  if (errors.length === 0 && steps.length > 0) {
    // One setting covers every step, so report a low or zero value once, not per step.
    const [first] = shrinkageWarnings(model)
    if (first) {
      warnings.push({
        id: '',
        message: shrinkagePercent === 0
          ? 'Shrinkage is 0%: every paid minute is assumed available for work, so staffing will look better than it is'
          : `Shrinkage is only ${shrinkagePercent}%, which is low for most offices; staffing may look better than it is`,
      })
    }
  }
  return { model: errors.length ? null : model, errors, warnings, overloadMultiple, labels, shrinkagePercent }
}
