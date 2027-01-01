/**
 * Compiles the canvas workflow (input, processor, junction and endpoint nodes joined
 * by typed connections) into the discrete-event engine's NetworkModel, which
 * is what the Run button runs.
 *
 * Mapping:
 * - input     -> source: random (Poisson) arrivals at `demandRate` per hour, day, week or month,
 *                or at the number for each week or month in `volumes`,
 *                spread evenly or by its `arrivalShape` (hour of day, weekday; SIM-63).
 * - processor -> step: `staffCount` workers, on duty during the step's own working hours
 *                or else the ones in the settings (SIM-112). Handle time is the step's
 *                `handleTimeCurve` (any curve from the library, SIM-41) or, in files
 *                without one, `meanHandleTime` minutes with the "flat"/"bell" shape.
 *                Finished work is split IGO / NIGO / escalate.
 *                NIGO back to a step is marked as rework.
 *                A step with a role (SIM-53) shares the people, hours and shrinkage of that
 *                role, which becomes an engine team.
 *                A limit on new work (SIM-117) becomes the engine's intake limit, for all
 *                its people together. An outside step has no limit on people.
 *                Work sent outside after hours or after a wait (SIM-65, SIM-137) becomes the
 *                engine's `sendAway`. Its opening hours are the hours people are on duty.
 * - junction  -> removed; work entering a junction goes straight to its target.
 * - endpoint  -> exit.
 * - sub-process -> the steps inside it, joined to the lines of its box (sub-process.ts).
 * - work types -> the engine's types. An input uses the shared mix unless it has a
 *                `workTypeMix` of its own (SIM-124). A step takes its
 *                handle time for each, unless `timeByType` says otherwise (SIM-54).
 *                With groups (SIM-136), an input brings in one group, and a step can turn
 *                what it finishes into work of another.
 *
 * Nothing is defaulted silently: a missing or inconsistent setting is an error, and a
 * setting the engine does not use yet is a warning. The canvas is claims-flavoured
 * (port names), so this lives outside src/simulation, which stays generic.
 */
import type { Party, Team, WorkType } from '../project/project'
import type { ArrivalShape, Connection, NewWorkLimit, ProcessorParams, SendOut, StepTime, WhenFull, Workflow, WorkflowNode } from '../types'
import { parseClock } from '../simulation/des/calendar'
import { constant, exponential, lognormal, type Sampler } from '../simulation/des/distributions'
import { curveFromSpec, curveMean, validateCurve, type CurveSpec } from '../simulation/des/curves'
import { shrinkageWarnings, trafficRatesByType, validateNetwork, type NetworkModel, type Route, type SourceConfig, type IntakeLimit, type SendAway, type StepConfig, type StepTypeOverride, type TeamConfig, type WhenFull as EngineWhenFull } from '../simulation/des/network'
import { unreachedIssues } from './reach'
import { boxHolding, flattenSubProcesses, mapHolding, openMap, wayOutPort } from './sub-process'
import { averagePerDay, SHAPE_KINDS, shapeIssue, volumesOf } from './arrival-shape'
import { averagePerRunDay, calendarOf, runVolumeByDay, volumesIssue } from './arrival-volumes'
import { isOutside, newWorkLimitIssues, overflowProblem, sendsOut, sendsOutside, stepLimit } from './new-work-limit'
import { needsPercent, ownAway, OWN_PARTY, partiesOf, partyName, timeAway, waitsOn } from './parties'
import { firstStart, goesFirst, groupPeople, peopleIn, roleIssues, roleName, rolesOf } from './roles'
import { sendOutIssues, vendorProblem } from './send-out'
import { hourlyPercent, splitIssue, splitSteps } from './split'
import { OVERFLOW_OUTPUT, STEP_OUTPUTS, describeOutput } from './step-outputs'
import { isAroundTheClock, workingHoursIssue, workingHoursOf, type WorkingHours } from './working-hours'
import { engineTypes, mixIssues, oneTouch, ownMix, timeIssues, typesWithMix, workTypeIssues, workTypeName, type EngineType } from './work-types'
import { closedGroup, createsAt, groupName, groupOfType, groupsOf, hasGroups, inputGroup, typesInGroup } from './work-groups'
import { groupGuide } from './group-guide'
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
  processor: ['igo', 'nigo', 'escalate', 'overflow'],
  junction: ['merged'],
  endpoint: [],
  // Gone once sub-processes are flattened.
  wayin: [],
  wayout: [],
}
const RECEIVES_WORK: Record<WorkflowNode['type'], boolean> = {
  input: false, processor: true, junction: true, endpoint: true, wayin: false, wayout: false,
}

export interface CompileIssue {
  /** Node or connection id the issue is about; empty for the whole workflow. */
  id: string
  message: string
  /** The app can put this right: `fixOverflow` on the step or sub-process with this id. */
  fixOverflow?: true
  /** Only the period of the run is wrong, so choosing another one in the Run box can solve it. */
  wrongPeriod?: true
}

/** A step's limit on new work, as set and for the whole step. */
export interface StepLimit extends NewWorkLimit {
  /** New items the step takes in a day or week. */
  count: number
}

const ENGINE_WHEN_FULL: Record<WhenFull, EngineWhenFull> = { shareOut: 'accept', hold: 'hold', sendOutside: 'divert' }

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
  /** Shrinkage percentage applied to every step without a role (SIM-45). */
  shrinkagePercent: number
  /** Hours each step works, by step id (SIM-112). A role has a set for each start time. */
  workingHours: Record<string, readonly WorkingHours[]>
  /** The roles that do steps on this map. */
  roles: Team[]
  /** Steps with a limit on new work, by step id (SIM-117). */
  limits: Record<string, StepLimit>
  /** Steps that send work outside after hours or for waiting, by step id, and where it goes (SIM-65). */
  sendOut: Record<string, SendOut & { to: string }>
  /** Ids of the steps whose work is done by others. */
  outside: string[]
  /** Who work can wait on. */
  parties: readonly Party[]
}

type Params = Record<string, unknown>

function num(params: Params | undefined, key: string): number | undefined {
  const v = params?.[key]
  return typeof v === 'number' ? v : undefined
}


const labelOf = (workflow: Workflow, id: string): string => workflow.nodes.find((n) => n.id === id)?.label || id

export function compileWorkflow(drawn: Workflow): CompileResult {
  const { workflow, deadEnds, reworkExits, warnings: subProcessWarnings } = flattenSubProcesses(drawn)
  const errors: CompileIssue[] = []
  const warnings: CompileIssue[] = [...unreachedIssues(drawn), ...subProcessWarnings]
  const overloadMultiple: Record<string, number> = {}
  const labels: Record<string, string> = {}
  const workingHours: Record<string, readonly WorkingHours[]> = {}
  const roles = new Map<string, { role: Team; ok: boolean }>()
  const limits: Record<string, StepLimit> = {}
  const sendOuts: CompileResult['sendOut'] = {}
  const outsideSteps: string[] = []
  const parties = partiesOf(workflow)
  const defaultHours = workingHoursOf(workflow.settings ?? ({} as Workflow['settings']))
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

  /** Follows junctions to the step or exit that actually receives the work, noting the way in `through`. */
  const reported = new Set<string>()
  const resolveTarget = (nodeId: string, connId: string, through?: string[]): string | null => {
    const seen = new Set<string>()
    let id = nodeId
    for (;;) {
      const n = nodes.get(id)!
      if (n.type !== 'junction') return id
      if (seen.has(id)) { err(connId, `junctions form a loop at "${n.label || id}"`); return null }
      seen.add(id)
      through?.push(id)
      const next = outgoing.get(id)?.[0]
      const deadEnd = deadEnds[id]
      if (!next && deadEnd !== undefined) {
        // Several steps can lead here. It is one mistake.
        if (!reported.has(id)) {
          const box = boxHolding(drawn, id)
          const problem = box === null ? null : overflowProblem(drawn, box)
          if (problem !== null && wayOutPort(openMap(drawn, box).nodes.find((n) => n.id === id)!) === 'overflow') {
            errors.push({ id: box!, message: `Sub-process "${labelOf(drawn, box!)}": ${problem}`, fixOverflow: true })
          } else err(id, deadEnd)
        }
        reported.add(id)
        return null
      }
      if (!next) { err(id, `junction "${n.label || id}" has no outgoing connection`); return null }
      id = next.toNode
    }
  }

  const workTypes = workflow.workTypes ?? []
  const closed = workflow.closedWithoutPayment
  const typeIssues = workTypeIssues(workTypes, closed, groupsOf(workflow))
  for (const message of typeIssues) err('', message)
  /** The engine's types for one group, with the shares given. Only one group has work closed without payment. */
  const typesOfGroup = (group: string | undefined, own: readonly WorkType[]): EngineType[] => engineTypes(own, group === closedGroup(workflow) ? closed : undefined)
  const groupIds = hasGroups(workflow) ? groupsOf(workflow).map((g) => g.id) : [groupsOf(workflow)[0]?.id]
  const types = typeIssues.length > 0 ? [] : groupIds.length === 1
    ? engineTypes(workTypes, closed)
    : groupIds.flatMap((g) => { const own = typesInGroup(workflow, g); return own.length > 0 ? typesOfGroup(g, own) : [] })
  const closing = types.some((t) => t.closes)
    ? {
        step: closingNode(workflow, 'processor', closed!.stepId, 'step that closes it', err),
        end: closingNode(workflow, 'endpoint', closed!.endId, 'end point it leaves by', err),
      }
    : null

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
      const volumes = volumesOf(p)
      const byDay = volumes && volumesIssue(volumes) === null ? runVolumeByDay(volumes, workflow.settings, (p?.arrivalShape as ArrivalShape | undefined)?.weekly) : undefined
      const inRun = byDay?.reduce((a, b) => a + b, 0) ?? 0
      if (volumes) {
        const issue = volumesIssue(volumes)
        if (issue) err(n.id, `Input "${name}": ${issue}`)
        else if (inRun === 0) {
          errors.push({ id: n.id, wrongPeriod: true, message: `Input "${name}": No work arrives in the period of the run. Run another period, or put a number above 0 in a ${volumes.per} that the run covers.` })
        }
      } else if (!(rate !== undefined && rate > 0)) err(n.id, `Input "${name}": "Work arriving" must be more than 0.`)
      const knownUnit = unit === 'hour' || unit === 'day' || unit === 'week' || unit === 'month'
      if (!knownUnit) err(n.id, `"${name}": demand unit must be "hour", "day", "week" or "month"`)
      if (p?.demandProfile !== undefined && p.demandProfile !== 'flat') {
        warnings.push({ id: n.id, message: `"${name}": demand profile "${String(p.demandProfile)}" is not used yet; arrivals are flat` })
      }
      if (num(p, 'startTime')) {
        warnings.push({ id: n.id, message: `"${name}": start time is not used yet; arrivals start at time 0` })
      }
      const shape = (p?.arrivalShape ?? {}) as ArrivalShape
      const shapeIssues = SHAPE_KINDS.flatMap((kind) => (shape[kind] && shapeIssue(kind, shape[kind])) || [])
      for (const message of shapeIssues) err(n.id, `Input "${name}": ${message}`)
      const own = ownMix(n)
      const group = inputGroup(workflow, n)
      const inputTypes = typesWithMix(typesInGroup(workflow, group), own)
      if (hasGroups(workflow) && inputTypes.length === 0) err(n.id, emptyGroup(workflow, `Input "${name}" brings in`, group))
      const inputMixIssues = own ? mixIssues(inputTypes) : []
      for (const message of inputMixIssues) err(n.id, `Input "${name}": ${message}`)
      const mix = types.length > 0 ? { mix: typesOfGroup(group, inputTypes).map((t) => ({ type: t.id, share: t.share })) } : {}
      const conn = outgoing.get(n.id)?.[0]
      if (!conn) err(n.id, `Input "${name}" has no line. Drag from its blue dot to the step that receives the work.`)
      const to = conn ? resolveTarget(conn.toNode, conn.id) : null
      if (to && nodes.get(to)?.type === 'endpoint') err(n.id, `Input "${name}" goes straight to an end point, so nobody does the work. Connect it to a step instead.`)
      const hasVolume = volumes ? inRun > 0 : rate !== undefined && rate > 0
      if (hasVolume && knownUnit && to && shapeIssues.length === 0 && inputMixIssues.length === 0) {
        const perDay = averagePerDay(p, calendarOf(workflow.settings))
        const perMinute = unit === 'hour' ? rate! / MINUTES_PER_HOUR : perDay / MINUTES_PER_DAY
        const arrivals = byDay
          ? { pattern: { perDay: inRun / byDay.length, daily: byDay, hourly: shape.hourly } }
          : shape.hourly || shape.weekly
          ? { pattern: { perDay, hourly: shape.hourly, weekly: shape.weekly } }
          : { interarrival: exponential(1 / perMinute) }
        sources.push({ id: n.id, ...arrivals, ...mix, routes: [{ to, share: 100 }] })
      }
    } else if (n.type === 'processor') {
      labels[n.id] = name
      const staff = num(p, 'staffCount')
      const mean = num(p, 'meanHandleTime')
      const dist = p?.handleTimeDist
      // A handle-time curve from the library (SIM-41) replaces the older average + shape.
      const curve = p?.handleTimeCurve
      const outside = isOutside(n)
      if (outside) outsideSteps.push(n.id)
      let ok = true
      const teamId = outside ? undefined : (p?.teamId as string | undefined)
      const role = teamId === undefined ? undefined : rolesOf(workflow).find((r) => r.id === teamId)
      if (role && !roles.has(role.id)) {
        // Said once, however many steps the role does.
        const split = splitIssue(workflow, role)
        const issues = [...roleIssues(role), ...(split ? [split] : [])]
        for (const message of issues) err(n.id, `Role "${roleName(role)}": ${message}`)
        roles.set(role.id, { role, ok: issues.length === 0 })
      }
      if (teamId !== undefined && !roles.get(teamId)?.ok) {
        if (!role) err(n.id, `Step "${name}": choose who's working this.`)
        ok = false
      }
      if (!outside && teamId === undefined && !(staff !== undefined && Number.isInteger(staff) && staff >= 1)) {
        err(n.id, `Step "${name}": "People on the step" must be a whole number, 1 or more.`); ok = false
      }
      if (curve !== undefined) {
        const issues = validateCurve(curve, 'handle time')
        for (const i of issues) err(n.id, `Step "${name}": ${i.path}: ${i.message}`)
        if (issues.length) ok = false
        else if (!(curveMean(curve as CurveSpec) > 0)) { err(n.id, `Step "${name}": the average handle time must be more than 0 minutes.`); ok = false }
      } else {
        if (!(mean !== undefined && mean > 0)) { err(n.id, `Step "${name}": the average handle time must be more than 0 minutes.`); ok = false }
        if (dist !== 'flat' && dist !== 'bell') { err(n.id, `"${name}": handle time shape must be "flat" or "bell"`); ok = false }
      }

      const times = (p?.timeByType ?? {}) as Record<string, StepTime>
      if (outside) {
        const percents = [['', needsPercent(p ?? {})] as const, ...workTypes.map((t) => [` of "${workTypeName(t)}"`, needsPercent(p ?? {}, t.id)] as const)]
        const wrong = percents.filter(([, percent]) => !(percent >= 0 && percent <= 100))
        // An empty shared box shows up in every work type that uses it. It is one mistake.
        for (const [of] of wrong[0]?.[0] === '' ? [wrong[0]] : wrong) err(n.id, `Outside step "${name}": how much of the work${of} needs it must be between 0% and 100%.`)
        if (partyName(parties, waitsOn(n)) === undefined) err(n.id, `Outside step "${name}": choose who the work waits on.`)
        if (wrong.length || partyName(parties, waitsOn(n)) === undefined) ok = false
      }
      for (const t of workTypes) {
        const time = times[t.id]
        if (time === undefined || time === 'touch') continue
        const issues = timeIssues(time)
        for (const message of issues) err(n.id, `Step "${name}", time for "${workTypeName(t)}": ${message}.`)
        if (issues.length) ok = false
      }

      const ownHours = role ? undefined : (p?.workingHours as WorkingHours | undefined)
      const hours = ownHours ?? defaultHours
      if (!outside) workingHours[n.id] = role ? role.shifts : [hours]
      const hoursIssue = outside || role ? null : workingHoursIssue(hours)
      if (hoursIssue) {
        // The shared setting is reported once, below.
        if (ownHours) err(n.id, `Step "${name}": ${hoursIssue}`)
        ok = false
      }

      // Routing split must total exactly 100% (CLAUDE.md constraint 5).
      const shares: Record<'igo' | 'nigo' | 'escalate', number> = {
        igo: (num(p, 'igoRate') ?? 0) * 100,
        nigo: (num(p, 'nigoRate') ?? 0) * 100,
        escalate: (num(p, 'escalationRate') ?? 0) * 100,
      }
      const total = shares.igo + shares.nigo + shares.escalate
      let sharesOk = true
      for (const output of STEP_OUTPUTS) {
        const share = shares[output.id]
        if (!(Number.isFinite(share) && share >= 0 && share <= 100)) {
          err(n.id, `Step "${name}": "${output.name}" must be a percentage from 0 to 100.`); sharesOk = false
        }
      }
      if (sharesOk && Math.abs(total - 100) > SHARE_TOLERANCE) {
        err(n.id, `Step "${name}": the percentages under "Where finished work goes" add up to ${+total.toFixed(6)}%. They must add up to exactly 100%.`)
        sharesOk = false
      }
      if (!sharesOk) ok = false

      const routes: Route[] = []
      const conns = outgoing.get(n.id) ?? []
      const lineFrom = (port: Connection['fromPort']): Connection | undefined => conns.find((c) => c.fromPort === port)
      const withoutLine = STEP_OUTPUTS.filter((o) => shares[o.id] > 0 && !lineFrom(o.id))
      const unusedLines = STEP_OUTPUTS.filter((o) => shares[o.id] === 0 && lineFrom(o.id))
      // One output short of a line and one line without work is a single mistake: the line
      // starts at the wrong dot. Say so once.
      const wrongDot = withoutLine.length === 1 && unusedLines.length === 1
      for (const o of withoutLine) {
        const problem = `Step "${name}": ${+shares[o.id].toFixed(6)}% of its work leaves by the ${describeOutput(o)}, but that dot has no line.`
        err(n.id, wrongDot
          ? `${problem} Its line starts at the ${unusedLines[0].dot} dot, which gets 0%. Move the start of that line to the ${o.dot} dot, or select the step and choose "Use one exit".`
          : `${problem} Drag a line from it to where that work goes next.`)
        ok = false
      }
      if (!wrongDot) {
        for (const o of unusedLines) {
          warnings.push({ id: lineFrom(o.id)!.id, message: `Step "${name}": the ${describeOutput(o)}, has a line but gets 0% of the work, so nothing goes down it.` })
        }
      }
      for (const { id: port } of STEP_OUTPUTS) {
        const conn = lineFrom(port)
        const share = shares[port]
        if (!conn || !(share > 0)) continue
        const through: string[] = []
        const to = resolveTarget(conn.toNode, conn.id, through)
        if (!to) { ok = false; continue }
        const toStep = nodes.get(to)?.type === 'processor'
        const notInGoodOrder = port === 'nigo' || through.some((id) => reworkExits.has(id))
        routes.push(notInGoodOrder && toStep ? { to, share, rework: true } : { to, share })
      }

      const limit = outside ? undefined : (p?.newWorkLimit as NewWorkLimit | undefined)
      const purple = lineFrom('overflow')
      const sendOut = !outside && sendsOut((p ?? {}) as Partial<ProcessorParams>) ? (p?.sendOut as SendOut) : undefined
      let divertTo: string | undefined
      if (!outside && sendsOutside(n)) {
        const problem = overflowProblem(mapHolding(drawn, n.id), n.id)
        if (problem) errors.push({ id: n.id, message: `Step "${name}": ${problem}`, fixOverflow: true })
        divertTo = (purple && resolveTarget(purple.toNode, purple.id)) ?? undefined
        if (divertTo === undefined) ok = false
        else if (nodes.get(divertTo)?.type === 'endpoint') {
          warnings.push({ id: purple!.id, message: `Step "${name}": work sent outside goes straight to an end point, so it counts as finished at once and the average time looks better than it is. Send it to an outside step to count the time it takes.` })
        }
        if (closing?.step === n.id) {
          warnings.push({ id: n.id, message: `Work closed without payment is closed at "${name}". Work that this step sends outside is not closed there, so more of it goes on than the share you set.` })
        }
        const vendor = vendorProblem(drawn, n.id)
        if (vendor) warnings.push({ id: vendor.vendor.id, message: `Step "${name}": ${vendor.why} Select "${name}" to fix it.` })
      }
      let intakeLimit: IntakeLimit | undefined
      if (limit) {
        const people = role ? peopleIn(role) : staff ?? NaN
        const issues = newWorkLimitIssues(limit, people)
        // Without a number of people there is no limit to check; that is reported above.
        for (const message of people >= 1 ? issues : []) err(n.id, `Step "${name}": ${message}`)
        if (issues.length) ok = false
        if (ok) {
          limits[n.id] = { ...limit, count: stepLimit(limit, people) }
          intakeLimit = {
            count: limits[n.id].count,
            per: limit.per,
            whenFull: ENGINE_WHEN_FULL[limit.whenFull],
            // A shift that runs past midnight is one working day.
            dayStart: role ? firstStart(role) : isAroundTheClock(hours) ? 0 : parseClock(hours.start),
            ...(limit.whenFull === 'sendOutside' ? { divertTo, costPerItem: limit.costPerItem } : {}),
          }
        }
      }
      let sendAway: SendAway | undefined
      /** For the types that differ: their own, or null for never. */
      const sendAwayByType: Record<string, SendAway | null> = {}
      if (sendOut) {
        const used = { ...sendOut, costPerItem: limit?.whenFull === 'sendOutside' ? limit.costPerItem : sendOut.costPerItem }
        const issues = sendOutIssues(used, (id) => { const type = workTypes.find((t) => t.id === id); return type ? workTypeName(type) : id })
        for (const message of issues) err(n.id, `Step "${name}": ${message}`)
        if (issues.length) ok = false
        const onDuty = role ? role.shifts : [hours]
        const alwaysOn = onDuty.some(isAroundTheClock)
        if (sendOut.afterHours && alwaysOn) warnings.push({ id: n.id, message: `Step "${name}": somebody is on duty around the clock, so no work is sent outside after hours.` })
        if (ok && divertTo !== undefined) {
          const awayAfter = (wait: number | undefined): SendAway | undefined => {
            const openHours = sendOut.afterHours && !alwaysOn ? onDuty.map(({ days, start, end }, i) => ({ name: `Hours ${i + 1}`, days, start, end })) : undefined
            if (!openHours && wait === undefined) return undefined
            return { ...(openHours && { openHours }), ...(wait !== undefined && { afterWait: constant(wait) }), routes: [{ to: divertTo!, share: 100 }], costPerItem: used.costPerItem }
          }
          sendAway = awayAfter(sendOut.longestWait)
          for (const t of types) {
            const own = t.workType && sendOut.byType?.[t.workType.id]
            if (own !== undefined) sendAwayByType[t.id] = own === 'never' ? null : awayAfter(own) ?? null
          }
          sendOuts[n.id] = { ...used, to: divertTo }
        }
      }
      if (purple && !sendsOutside(n)) {
        warnings.push({ id: purple.id, message: `Step "${name}": the ${describeOutput(OVERFLOW_OUTPUT)}, has a line, but the step does not send work outside, so nothing goes down it.` })
      }

      const multiplier = num(p, 'reworkMultiplier')
      if (multiplier !== undefined && multiplier !== 1) {
        warnings.push({ id: n.id, message: `"${name}": rework multiplier ${multiplier} is not used yet; rework takes the normal handle time` })
      }
      const fail = num(p, 'failThreshold')
      if (fail !== undefined) {
        if (fail > 0) overloadMultiple[n.id] = fail
        else err(n.id, `Step "${name}": "Overload at backlog" must be more than 0.`)
      }
      if (ok) {
        const service: Sampler = curve !== undefined
          ? curveFromSpec(curve as CurveSpec, `${n.id}.handleTimeCurve`)
          : dist === 'bell' ? lognormal(mean!, BELL_HANDLE_TIME_CV) : exponential(mean!)
        const staffing = outside
          ? { unlimited: true, doneBy: { party: waitsOn(n), reason: String(p?.pendingReason ?? '').trim() || name } }
          : role ? { team: role.id }
          : isAroundTheClock(hours)
          ? { servers: staff! }
          : { shifts: [{ name: 'Working hours', ...hours, headcount: staff! }] }
        const creates = createsAt(workflow, n)
        const created = creates && typesOfGroup(creates.groupId, typesInGroup(workflow, creates.groupId)).map((t) => ({ type: t.id, share: t.share }))
        if (creates && typesInGroup(workflow, creates.groupId).length === 0) err(n.id, emptyGroup(workflow, `Step "${name}" creates`, creates.groupId))
        const ends = types.some((t) => creates?.except.includes(t.workType!.id))
          ? closingNode(workflow, 'endpoint', creates!.endId, '', (_, message) => err(n.id, message), `Step "${name}": choose the end point for work that creates nothing.`)
          : null
        const byType: Record<string, StepTypeOverride> = {}
        /** What the step does with one type when it is finished, if that differs from the rest. */
        const onward = (t: EngineType): { routes?: Route[] } => {
          if (!creates || groupOfType(workflow, t.workType!) === creates.groupId) return {}
          if (creates.except.includes(t.workType!.id)) return ends ? { routes: [{ to: ends, share: 100 }] } : {}
          // Sent back to this same step, it is the same work again.
          return { routes: routes.map((r) => (r.to === n.id ? r : { to: r.to, share: r.share, turnsInto: created })) }
        }
        for (const t of types) {
          if (t.closes && closing?.step === n.id && closing.end) {
            byType[t.id] = {
              service: curveFromSpec(closed!.touchTime, 'closedWithoutPayment.touchTime'),
              routes: [{ to: closing.end, share: 100 }],
            }
            continue
          }
          if (outside) {
            const own = t.workType && ownAway(p ?? {}, t.workType.id, service)
            const change = { ...(own && { service: own }), ...onward(t) }
            if (Object.keys(change).length > 0) byType[t.id] = change
            continue
          }
          const time = t.workType && times[t.workType.id]
          const own = {
            ...(time && { service: time === 'touch' ? oneTouch(t.workType!) : curveFromSpec(time, `${n.id}.timeByType`) }),
            ...onward(t),
          }
          if (own.service || own.routes) byType[t.id] = own
        }
        for (const [id, own] of Object.entries(sendAwayByType)) byType[id] = { ...byType[id], sendAway: own }
        steps.push({ id: n.id, ...staffing, service: outside ? timeAway(service, needsPercent(p ?? {})) : service, routes, ...(intakeLimit ? { intakeLimit } : {}), ...(sendAway ? { sendAway } : {}), ...(Object.keys(byType).length > 0 ? { byType } : {}) })
      }
    }
  }

  if (!workflow.nodes.some((n) => n.type === 'input')) err('', 'Add an input, so that work arrives.')
  if (!workflow.nodes.some((n) => n.type === 'endpoint')) err('', 'Add an end point, so that work can finish.')

  const usesDefaultHours = workflow.nodes.some((n) => n.type === 'processor' && !isOutside(n) && !(n.params as Params | undefined)?.workingHours && (n.params as Params | undefined)?.teamId === undefined)
  const defaultHoursIssue = usesDefaultHours ? workingHoursIssue(defaultHours) : null
  if (defaultHoursIssue) err('', `Working hours for every step: ${defaultHoursIssue}`)

  const shrinkagePercent = shrinkagePercentOf(workflow.settings ?? ({} as Workflow['settings']))
  const shrinkageIssue = shrinkagePercentIssue(shrinkagePercent)
  if (shrinkageIssue) err('', shrinkageIssue)

  const used = [...roles.values()]
  const teams = used.filter((r) => r.ok).map(({ role }) => engineTeam(role, goesFirst(workflow, role), splitSteps(workflow, role)))
  const parts = { sources, steps, ...(teams.length > 0 ? { teams } : {}), exits, ownParty: OWN_PARTY, ...(types.length > 0 ? { workTypes: types.map((t) => t.id) } : {}) }
  const model: NetworkModel = shrinkageIssue
    ? parts
    : { ...parts, defaultShrinkage: shrinkageFromPercent(shrinkagePercent) }
  if (errors.length === 0) {
    // Final check by the engine itself (e.g. work that can never reach an end point).
    for (const issue of validateNetwork(model)) {
      const m = /^(sources|steps|exits)\[(\d+)\]/.exec(issue.path)
      const id = m ? (m[1] === 'sources' ? sources : m[1] === 'steps' ? steps : exits.map((e) => ({ id: e })))[+m[2]]?.id ?? '' : ''
      const step = /can never reach an exit$/.test(issue.message) ? labels[id] : undefined
      if (step !== undefined) {
        err(id, `Step "${step}": its work can never finish. Follow its lines and make sure at least one route leads to an end point.`)
        continue
      }
      const text = issue.message.replace(/"([^"]+)"/g, (_, x: string) => `"${labels[x] ?? (roles.has(x) ? roleName(roles.get(x)!.role) : x)}"`)
      err(id, text)
    }
  }
  if (errors.length === 0 && steps.length > 0) {
    const low = shrinkageWarnings(model)
    const warn = (of: string, percent: number): void => {
      warnings.push({
        id: '',
        message: percent === 0
          ? `${of} is 0%: every paid minute is assumed available for work, so staffing will look better than it is`
          : `${of} is only ${percent}%, which is low for most offices; staffing may look better than it is`,
      })
    }
    // One setting covers every step without a role, so report it once, not per step.
    if (low.some((w) => w.path.startsWith('steps['))) warn('Shrinkage', shrinkagePercent)
    used.forEach(({ role }, i) => {
      if (low.some((w) => w.path === `teams[${i}].shrinkage`)) warn(`Shrinkage of role "${roleName(role)}"`, role.shrinkagePercent)
    })
  }
  if (errors.length === 0 && hasGroups(workflow)) {
    for (const g of groupsOf(workflow)) {
      if (typesInGroup(workflow, g.id).length === 0 || groupGuide(workflow, g.id).arrives.length > 0) continue
      warnings.push({ id: '', message: `Nothing on the map brings in ${groupName(g)}, so this run has none. On the Work types screen, choose the input that does.` })
    }
  }
  if (errors.length === 0) warnings.push(...touchWarnings(workflow, model, types))
  return { model: errors.length ? null : model, errors, warnings, overloadMultiple, labels, shrinkagePercent, workingHours, roles: used.map((r) => r.role), limits, sendOut: sendOuts, outside: outsideSteps, parties }
}

/** A role as the engine's team. A single group around the clock has no roster, like a step's own people. */
function engineTeam(role: Team, priority: string[], chosen: string[]): TeamConfig {
  const [first, ...rest] = role.shifts
  return {
    id: role.id,
    ...(rest.length === 0 && isAroundTheClock(first)
      ? { servers: groupPeople(role, first) }
      : { shifts: role.shifts.map((g, i) => ({ name: `Start ${i + 1}`, days: g.days, start: g.start, end: g.end, headcount: groupPeople(role, g) })) }),
    ...(priority.length > 0 && { priority }),
    ...(role.split && { split: { steps: chosen, percent: hourlyPercent(role.split) } }),
    shrinkage: shrinkageFromPercent(role.shrinkagePercent),
  }
}

const emptyGroup = (workflow: Workflow, who: string, id: string | undefined): string =>
  `${who} ${groupName(groupsOf(workflow).find((g) => g.id === id) ?? { name: '' })}, which has no work types. Add one on the Work types screen.`

/** The step or end point chosen for work closed without payment. No choice means the map's only one. */
function closingNode(
  workflow: Workflow, type: 'processor' | 'endpoint', chosen: string, what: string, err: (id: string, message: string) => void,
  message = `Closed without payment: choose the ${what}, on the Work types screen.`,
): string | null {
  const all = workflow.nodes.filter((n) => n.type === type)
  // A map without any is reported on its own.
  if (all.length === 0) return null
  const node = chosen === '' ? (all.length === 1 ? all[0] : undefined) : all.find((n) => n.id === chosen)
  if (!node) err('', message)
  return node?.id ?? null
}

/**
 * Work types whose touches on the map do not add up to the touches they were given, so that a
 * run would do more or less than their touch time. Work that comes back counts as a touch again.
 */
function touchWarnings(workflow: Workflow, model: NetworkModel, types: readonly EngineType[]): CompileIssue[] {
  // Average arrivals a day: in all, and of each type, because inputs can have their own mix.
  const meanInterarrival: Record<string, number> = {}
  const arrivals = new Map<string, number>()
  for (const source of model.sources) {
    const perDay = averagePerRunDay(workflow.nodes.find((n) => n.id === source.id)?.params, workflow.settings)
    meanInterarrival[source.id] = 1 / perDay
    for (const { type, share } of source.mix ?? []) arrivals.set(type, (arrivals.get(type) ?? 0) + (perDay * share) / 100)
  }
  let rates: ReturnType<typeof trafficRatesByType> | undefined
  try {
    rates = trafficRatesByType(model, meanInterarrival)
  } catch {
    // Work that goes round almost without end has no steady rate to compare with.
  }
  // Work also begins where a step creates it.
  for (const s of model.steps) for (const [from, own] of Object.entries(s.byType ?? {})) for (const r of own.routes ?? []) for (const m of r.turnsInto ?? []) {
    const visits = rates?.find((x) => x.type === from)?.rates[s.id] ?? 0
    arrivals.set(m.type, (arrivals.get(m.type) ?? 0) + (visits * r.share * m.share) / 10_000)
  }
  const regular = types.filter((t) => t.workType && !t.closes && (arrivals.get(t.id) ?? 0) > 0)
  if (regular.length === 0) return []
  const usesTouch = (stepId: string, typeId: string): boolean => {
    const times = workflow.nodes.find((n) => n.id === stepId)?.params?.timeByType as Record<string, StepTime> | undefined
    return times?.[typeId] === 'touch'
  }
  const unused = regular.filter((t) => !model.steps.some((s) => usesTouch(s.id, t.workType!.id)))
  const out: CompileIssue[] = unused.map((t) => ({
    id: '',
    message: `Work type "${workTypeName(t.workType!)}": no step uses its touch time, so its touches and touch time do not affect this run. To use them, select a step and set its time for this work type to "One touch".`,
  }))

  // Average touches = visits to those steps, divided by arrivals, both per day.
  if (!rates) return out
  for (const t of regular) {
    if (unused.includes(t)) continue
    const visits = rates.find((r) => r.type === t.id)!.rates
    const type = t.workType!
    const onMap = model.steps.reduce((sum, s) => sum + (usesTouch(s.id, type.id) ? visits[s.id] : 0), 0) / arrivals.get(t.id)!
    if (Math.abs(onMap - type.touches) <= 0.05 * type.touches) continue
    out.push({
      id: '',
      message: `Work type "${workTypeName(type)}" has ${+type.touches.toFixed(2)} touches, but on this map it gets about ${+onMap.toFixed(2)} on average, so people spend ${onMap < type.touches ? 'less' : 'more'} than its touch time on it. Steps set to "One touch" count, and so does work that comes back.`,
    })
  }
  return out
}
