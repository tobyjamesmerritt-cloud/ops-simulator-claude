/**
 * Project file: turns a project into text and back (REQ-064). Format: docs/schema.md.
 *
 * Opening a file has three steps: read the JSON, bring an older version up to date, then
 * check the shape. Two kinds of problem are kept apart on purpose:
 * - A file with the wrong shape (a missing part, text where a number belongs, a connection
 *   to a step that is not there) is refused, with a message that says what is wrong.
 * - A project that is only unfinished (an empty box, a split that totals 90%) opens, because
 *   people save half-done work. `projectNotices` lists what is left, and Run stays blocked.
 *
 * No browser code here: where the text is kept is the storage's job (storage.ts).
 */
import { BAND_KINDS } from '../canvas/bands'
import { IN_PORTS, OUT_PORTS } from '../canvas/workflow-edit'
import { parseClock, WEEKDAYS, type Weekday } from '../simulation/des/calendar'
import { CURVE_LIBRARY } from '../simulation/des/curves'
import type { WorkflowNode } from '../types'
import { WHEN_FULL_CHOICES } from '../utils/new-work-limit'
import { DEFAULT_PARTIES, OWN_PARTY } from '../utils/parties'
import { PERIODS_PER_YEAR } from '../utils/arrival-volumes'
import { MONTH_CHOICES } from '../utils/work-calendar'
import { SHAPE_KINDS, SHAPES } from '../utils/arrival-shape'
import { WAYS_OUT, wayOutPort } from '../utils/sub-process'
import { compileWorkflow } from '../utils/compile-workflow'
import { unreachedIssues } from '../utils/reach'
import { isRealDate } from '../utils/run-period'
import { DEFAULT_WORKING_HOURS, describeWorkingHours } from '../utils/working-hours'
import { workTypeIssues } from '../utils/work-types'
import { currentWorkflow, DEFAULT_PROJECT_NAME, type Project } from './project'

export const PROJECT_FILE_FORMAT = 'ops-simulator-project'
/** Goes up by one for each breaking change, together with a step in MIGRATIONS. */
export const PROJECT_SCHEMA_VERSION = 2

/** The file cannot be opened. The message is written for the user. */
export class ProjectFileError extends Error {
  readonly problems: readonly string[]
  constructor(problems: readonly string[]) {
    const shown = problems.slice(0, 3).join('; ')
    const more = problems.length > 3 ? `; and ${problems.length - 3} more` : ''
    super(shown + more)
    this.name = 'ProjectFileError'
    this.problems = problems
  }
}

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

export function serializeProject(project: Project): string {
  return JSON.stringify({ format: PROJECT_FILE_FORMAT, schemaVersion: PROJECT_SCHEMA_VERSION, ...project }, null, 2)
}

/**
 * Reads a project from a file's text, or throws a ProjectFileError.
 * `fallbackName` names a project whose file has no name (version 1.0 files).
 */
export function parseProject(text: string, fallbackName = DEFAULT_PROJECT_NAME): Project {
  let raw: unknown
  try {
    // An empty number box is NaN in the app, and JSON writes NaN as null. Turning it back
    // makes a reopened project identical to the saved one.
    raw = JSON.parse(text, (_key, value: unknown) => (value === null ? NaN : value))
  } catch {
    throw new ProjectFileError(['it is not a project file (the text is not valid JSON)'])
  }
  if (!isObject(raw)) throw new ProjectFileError(['it is not a project file'])

  let file = raw
  for (let version = versionOf(file); version < PROJECT_SCHEMA_VERSION; version++) {
    file = MIGRATIONS[version](file, fallbackName)
  }
  const problems = shapeProblems(file)
  if (problems.length) throw new ProjectFileError(problems)

  const { format: _format, schemaVersion: _schemaVersion, ...project } = file
  return project as unknown as Project
}

/**
 * Whether a file that opened was made by an older version of the app. Saving over it would
 * change its format, so older copies of the app could no longer open it.
 */
export function isOlderFile(text: string): boolean {
  return versionOf(JSON.parse(text) as Json) < PROJECT_SCHEMA_VERSION
}

function versionOf(file: Json): number {
  if (file.format === undefined && file.schemaVersion === undefined) {
    // Version 1.0 files have no format name, only `version` and the map at the top level.
    if (file.version === '1.0') return 1
    if (file.version !== undefined) throw new ProjectFileError([`file version "${String(file.version)}" is not known`])
    throw new ProjectFileError(['it is not a project file (no format or version)'])
  }
  if (file.format !== PROJECT_FILE_FORMAT) throw new ProjectFileError([`it is not a project file (format is "${String(file.format)}")`])
  const v = file.schemaVersion
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 2) throw new ProjectFileError([`file version "${String(v)}" is not known`])
  if (v > PROJECT_SCHEMA_VERSION) {
    throw new ProjectFileError([`it was saved by a newer version of the app (file version ${v}; this app reads up to ${PROJECT_SCHEMA_VERSION})`])
  }
  return v
}

/** MIGRATIONS[n] turns a version n file into version n + 1. Never edit one that has shipped. */
const MIGRATIONS: Record<number, (file: Json, fallbackName: string) => Json> = {
  1: (file, fallbackName) => ({
    format: PROJECT_FILE_FORMAT,
    schemaVersion: 2,
    name: fallbackName,
    teams: [],
    workTypes: [],
    currentState: { nodes: file.nodes, connections: file.connections },
    futureStates: [],
    settings: file.settings,
  }),
}

const NODE_WORDS: Record<WorkflowNode['type'], string> = { input: 'input', processor: 'step', junction: 'junction', endpoint: 'end point', wayin: 'way in', wayout: 'way out' }
const NUMBER_PARAMS: Record<WorkflowNode['type'], readonly string[]> = {
  input: ['demandRate', 'startTime'],
  processor: [
    'staffCount', 'needsPercent', 'ratePerStaff', 'meanHandleTime', 'igoRate', 'nigoRate', 'escalationRate', 'reworkMultiplier', 'failThreshold',
  ],
  junction: [],
  endpoint: [],
  wayin: [],
  wayout: [],
}

/** Everything that makes the file unusable. NaN passes as a number: it is an empty box. */
function shapeProblems(file: Json): string[] {
  const out: string[] = []
  const bad = (where: string, message: string): void => { out.push(`${where} ${message}`) }
  const isText = (v: unknown): v is string => typeof v === 'string'
  const isNumber = (v: unknown): v is number => typeof v === 'number'
  const known = (table: object, key: unknown): boolean => isText(key) && Object.prototype.hasOwnProperty.call(table, key)

  /** Calls `check` for each entry that is an object with an id of its own. */
  const list = (value: unknown, where: string, check: (item: Json, at: string) => void): Set<string> => {
    const ids = new Set<string>()
    if (!Array.isArray(value)) { bad(where, 'must be a list'); return ids }
    value.forEach((item: unknown, i) => {
      const at = `${where}[${i + 1}]`
      if (!isObject(item)) { bad(at, 'must be an object'); return }
      if (!isText(item.id) || item.id === '') { bad(at, 'has no id'); return }
      if (ids.has(item.id)) bad(at, `repeats the id "${item.id}"`)
      ids.add(item.id)
      check(item, at)
    })
    return ids
  }
  const text = (item: Json, key: string, at: string): void => { if (!isText(item[key])) bad(at, `needs a ${key} (text)`) }
  const number = (item: Json, key: string, at: string): void => { if (!isNumber(item[key])) bad(at, `needs ${key} as a number`) }
  const curve = (value: unknown, at: string): void => {
    const info = isObject(value) ? CURVE_LIBRARY.find((c) => c.type === value.type) : undefined
    if (!isObject(value) || !info) { bad(at, 'must be a curve of a known type'); return }
    if (info.type === 'histogram') {
      const ok = Array.isArray(value.bins) && value.bins.length > 0 &&
        value.bins.every((b: unknown) => isObject(b) && isNumber(b.from) && isNumber(b.to) && isNumber(b.share))
      if (!ok) bad(at, 'needs bins, each with from, to and share as numbers')
    } else {
      for (const p of info.params) number(value, p, at)
      if (info.type === 'lognormal' && value.typicalSlow !== undefined) {
        const entry = value.typicalSlow
        if (!isObject(entry)) bad(`${at}.typicalSlow`, 'must be an object')
        else for (const p of ['typical', 'slow', 'unitMinutes']) number(entry, p, `${at}.typicalSlow`)
      }
    }
  }
  const shift = (s: unknown, where: string): void => {
    if (!isObject(s)) { bad(where, 'must be an object'); return }
    if (!Array.isArray(s.days) || !s.days.every((d) => WEEKDAYS.includes(d as Weekday))) bad(where, `needs days from ${WEEKDAYS.join(', ')}`)
    const start = isText(s.start) ? parseClock(s.start) : undefined
    const end = isText(s.end) ? parseClock(s.end) : undefined
    if (start === undefined || end === undefined || s.start === '24:00' || start === end) {
      bad(where, 'needs a start and a different end as "HH:MM"')
    }
  }

  const arrivalShape = (value: unknown, at: string): void => {
    if (!isObject(value)) { bad(at, 'must be an object'); return }
    for (const kind of SHAPE_KINDS) {
      const weights = value[kind]
      const length = SHAPES[kind].slots.length
      if (weights !== undefined && !(Array.isArray(weights) && weights.length === length && weights.every(isNumber))) {
        bad(`${at}.${kind}`, `must be a list of ${length} numbers`)
      }
    }
  }

  const volumes = (value: unknown, at: string): void => {
    if (!isObject(value)) { bad(at, 'must be an object'); return }
    if (value.per !== 'week' && value.per !== 'month') { bad(at, 'needs per as week or month'); return }
    const count = PERIODS_PER_YEAR[value.per]
    if (!(Array.isArray(value.values) && value.values.length === count && value.values.every(isNumber))) bad(`${at}.values`, `must be a list of ${count} numbers`)
  }

  text(file, 'name', 'the project')

  const teamIds = list(file.teams, 'teams', (team, at) => {
    text(team, 'name', at)
    number(team, 'headcount', at)
    number(team, 'shrinkagePercent', at)
    if (!Array.isArray(team.shifts)) { bad(at, 'needs a list of shifts'); return }
    team.shifts.forEach((s: unknown, i) => {
      shift(s, `${at}.shifts[${i + 1}]`)
      if (isObject(s) && s.headcount !== undefined) number(s, 'headcount', `${at}.shifts[${i + 1}]`)
    })
    if (team.goesFirst !== undefined && !(Array.isArray(team.goesFirst) && team.goesFirst.every(isText))) bad(`${at}.goesFirst`, 'must be a list of step ids')
    if (team.split === undefined) return
    if (!isObject(team.split)) { bad(at, 'has a split that is not an object'); return }
    const { steps, percent } = team.split
    text(team.split, 'name', `${at}.split`)
    text(team.split, 'restName', `${at}.split`)
    if (!(Array.isArray(steps) && steps.every(isText))) bad(`${at}.split.steps`, 'must be a list of step ids')
    const week = Array.isArray(percent) && percent.length === 7 && percent.every((day) => Array.isArray(day) && day.length === 24 && day.every(isNumber))
    if (!isNumber(percent) && !week) bad(`${at}.split.percent`, 'must be a number, or 7 days of 24 numbers')
  })

  const groupIds = file.workTypeGroups === undefined ? new Set<string>() : list(file.workTypeGroups, 'workTypeGroups', (group, at) => text(group, 'name', at))
  const inGroup = (item: Json, at: string): void => {
    if (item.groupId !== undefined && !groupIds.has(item.groupId as string)) bad(at, `is in the group "${String(item.groupId)}", which is not in the list of groups`)
  }

  const workTypeIds = list(file.workTypes, 'workTypes', (type, at) => {
    text(type, 'name', at)
    inGroup(type, at)
    number(type, 'sharePercent', at)
    number(type, 'touches', at)
    curve(type.touchTime, `${at}.touchTime`)
    if (type.target === undefined) return
    if (!isObject(type.target)) { bad(at, 'has a target that is not an object'); return }
    number(type.target, 'halfClosedDays', `${at}.target`)
    number(type.target, 'mostClosedDays', `${at}.target`)
  })

  const closed = file.closedWithoutPayment
  if (closed !== undefined) {
    if (!isObject(closed)) bad('closedWithoutPayment', 'must be an object')
    else {
      number(closed, 'sharePercent', 'closedWithoutPayment')
      inGroup(closed, 'closedWithoutPayment')
      curve(closed.touchTime, 'closedWithoutPayment.touchTime')
      text(closed, 'stepId', 'closedWithoutPayment')
      text(closed, 'endId', 'closedWithoutPayment')
    }
  }

  const partyIds = file.parties === undefined
    ? new Set(DEFAULT_PARTIES.map((p) => p.id))
    : list(file.parties, 'parties', (party, at) => text(party, 'name', at))
  if (!partyIds.has(OWN_PARTY)) bad('parties', `needs one with the id "${OWN_PARTY}"`)

  /** Boxes on the main map and inside sub-processes share one set of ids. */
  const everyId = new Set<string>()
  const checkMap = (map: unknown, where: string, isInside: boolean): void => {
    if (!isObject(map)) { bad(where, 'must be an object with nodes and connections'); return }
    const nodeTypes = new Map<string, WorkflowNode['type']>()
    /** The dots of each sub-process box, by the id of the box. */
    const boxPorts = new Map<string, readonly unknown[]>()
    const here = new Set<string>()
    const waysIn: string[] = []
    const waysOut: unknown[] = []
    const nodeIds = list(map.nodes, `${where}.nodes`, (node, at) => {
      const id = node.id as string
      if (everyId.has(id) && !here.has(id)) bad(at, `repeats the id "${id}" from another map`)
      everyId.add(id)
      here.add(id)
      text(node, 'label', at)
      const p = node.position
      if (!isObject(p) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) bad(at, 'needs a position with x and y')
      if (!known(OUT_PORTS, node.type)) { bad(at, `has an unknown type "${String(node.type)}"`); return }
      const type = node.type as WorkflowNode['type']
      nodeTypes.set(node.id as string, type)
      if (isInside ? type === 'input' || type === 'endpoint' : type === 'wayin' || type === 'wayout') {
        bad(at, `is ${/^[aeiou]/.test(NODE_WORDS[type]) ? 'an' : 'a'} ${NODE_WORDS[type]}, which can't be ${isInside ? 'inside a sub-process' : 'on the main map'}`)
        return
      }
      if (type === 'wayin') waysIn.push(node.id as string)
      if (type === 'wayout') {
        const port = isObject(node.params) ? node.params.port : undefined
        if (!WAYS_OUT.some((o) => o.id === port)) bad(at, `needs a port from ${WAYS_OUT.map((o) => o.id).join(', ')}`)
        else if (waysOut.includes(port)) bad(at, `repeats the way out "${String(port)}"`)
        waysOut.push(port)
      }
      if (node.inside !== undefined) {
        if (isInside) { bad(at, 'is a sub-process inside another one, which is not possible yet'); return }
        if (type !== 'processor') { bad(at, 'has an inside, but only a step can be a sub-process'); return }
        const before = out.length
        checkMap(node.inside, `${at}.inside`, true)
        // Read only once its shape is known to be right.
        if (out.length === before) boxPorts.set(node.id as string, (node as unknown as WorkflowNode).inside!.nodes.map(wayOutPort))
      }
      if (node.params === undefined) return
      if (!isObject(node.params)) { bad(at, 'has params that are not an object'); return }
      for (const key of NUMBER_PARAMS[type]) {
        if (node.params[key] !== undefined) number(node.params, key, at)
      }
      if (type === 'input' && node.params.arrivalShape !== undefined) arrivalShape(node.params.arrivalShape, `${at}.arrivalShape`)
      if (type === 'input' && node.params.volumes !== undefined) volumes(node.params.volumes, `${at}.volumes`)
      if (type === 'input') inGroup(node.params, at)
      const mix = type === 'input' ? node.params.workTypeMix : undefined
      if (mix !== undefined && !isObject(mix)) bad(`${at}.workTypeMix`, 'must be an object')
      else for (const typeId of Object.keys(mix ?? {})) {
        if (!workTypeIds.has(typeId)) bad(`${at}.workTypeMix`, `names "${typeId}", which is not a work type`)
        else number(mix as Json, typeId, `${at}.workTypeMix`)
      }
      if (node.params.teamId !== undefined && !teamIds.has(node.params.teamId as string)) {
        bad(at, `is done by "${String(node.params.teamId)}", which is not in the list of teams`)
      }
      if (node.params.workingHours !== undefined) shift(node.params.workingHours, `${at}.workingHours`)
      if (node.params.handleTimeCurve !== undefined) curve(node.params.handleTimeCurve, `${at}.handleTimeCurve`)
      if (node.params.outside !== undefined && typeof node.params.outside !== 'boolean') bad(at, 'needs outside as true or false')
      if (node.params.waitingOn !== undefined && !partyIds.has(node.params.waitingOn as string)) {
        bad(at, `waits on "${String(node.params.waitingOn)}", which is not in the list of parties`)
      }
      if (node.params.pendingReason !== undefined) text(node.params, 'pendingReason', at)
      const needs = node.params.needsByType
      if (needs !== undefined && !isObject(needs)) bad(`${at}.needsByType`, 'must be an object')
      else for (const typeId of Object.keys(needs ?? {})) {
        if (!workTypeIds.has(typeId)) bad(`${at}.needsByType`, `names "${typeId}", which is not a work type`)
        else number(needs as Json, typeId, `${at}.needsByType`)
      }
      const creates = node.params.creates
      if (creates !== undefined) {
        const where = `${at}.creates`
        if (!isObject(creates)) bad(where, 'must be an object')
        else {
          if (!groupIds.has(creates.groupId as string)) bad(where, `names the group "${String(creates.groupId)}", which is not in the list of groups`)
          text(creates, 'endId', where)
          if (!Array.isArray(creates.except)) bad(where, 'needs except as a list of work type ids')
          else for (const typeId of creates.except) if (!workTypeIds.has(typeId as string)) bad(where, `names "${String(typeId)}", which is not a work type`)
        }
      }
      const limit = node.params.newWorkLimit
      if (limit !== undefined) {
        const where = `${at}.newWorkLimit`
        if (!isObject(limit)) bad(where, 'must be an object')
        else {
          number(limit, 'perPerson', where)
          number(limit, 'costPerItem', where)
          if (limit.per !== 'day' && limit.per !== 'week') bad(where, 'needs per as day or week')
          if (!WHEN_FULL_CHOICES.some((c) => c.id === limit.whenFull)) bad(where, `needs whenFull as ${WHEN_FULL_CHOICES.map((c) => c.id).join(', ')}`)
        }
      }
      const sendOut = node.params.sendOut
      if (sendOut !== undefined) {
        const where = `${at}.sendOut`
        if (!isObject(sendOut)) bad(where, 'must be an object')
        else {
          number(sendOut, 'costPerItem', where)
          if (typeof sendOut.afterHours !== 'boolean') bad(where, 'needs afterHours as true or false')
          if (sendOut.longestWait !== undefined) number(sendOut, 'longestWait', where)
          if (sendOut.byType !== undefined && !isObject(sendOut.byType)) bad(`${where}.byType`, 'must be an object')
          else for (const [typeId, wait] of Object.entries(sendOut.byType ?? {})) {
            if (!workTypeIds.has(typeId)) bad(`${where}.byType`, `names "${typeId}", which is not a work type`)
            else if (wait !== 'never' && !isNumber(wait)) bad(`${where}.byType.${typeId}`, 'must be a number of minutes or "never"')
          }
        }
      }
      const times = node.params.timeByType
      if (times === undefined) return
      if (!isObject(times)) { bad(`${at}.timeByType`, 'must be an object'); return }
      for (const [typeId, time] of Object.entries(times)) {
        if (!workTypeIds.has(typeId)) bad(`${at}.timeByType`, `names "${typeId}", which is not a work type`)
        else if (time !== 'touch') curve(time, `${at}.timeByType.${typeId}`)
      }
    })
    if (isInside && waysIn.length !== 1) bad(where, 'needs exactly one way in')
    list(map.connections, `${where}.connections`, (c, at) => {
      const end = (idKey: string, portKey: string, ports: typeof OUT_PORTS | typeof IN_PORTS, verb: string): void => {
        const id = c[idKey]
        if (!isText(id) || !nodeIds.has(id)) { bad(at, `${verb} "${String(id)}", which is not on the map`); return }
        const type = nodeTypes.get(id)
        const dots = verb === 'leaves' ? boxPorts.get(id) : undefined
        if (dots && !dots.includes(c[portKey])) {
          bad(at, `leaves "${id}" by "${String(c[portKey])}", but that sub-process has no such way out`)
          return
        }
        if (type && !(ports[type] as readonly unknown[]).includes(c[portKey])) {
          bad(at, `${verb} "${id}" by "${String(c[portKey])}", which ${/^[aeiou]/.test(NODE_WORDS[type]) ? 'an' : 'a'} ${NODE_WORDS[type]} does not have`)
        }
      }
      end('fromNode', 'fromPort', OUT_PORTS, 'leaves')
      end('toNode', 'toPort', IN_PORTS, 'goes to')
    })
    for (const kind of BAND_KINDS) {
      if (map[kind] === undefined) continue
      let last = -Infinity
      let first = true
      list(map[kind], `${where}.${kind}`, (band, at) => {
        text(band, 'name', at)
        if (first) {
          if (band.from !== undefined) bad(at, 'is the first, so it must not have a from')
        } else if (!isNumber(band.from) || !Number.isFinite(band.from)) bad(at, 'needs from as a number')
        else if (band.from <= last) bad(at, 'must start after the one before it')
        else last = band.from
        first = false
      })
    }
  }
  checkMap(file.currentState, 'currentState', false)

  list(file.futureStates, 'futureStates', (state, at) => {
    text(state, 'name', at)
    if (!Array.isArray(state.changes) || !state.changes.every((c: unknown) => isObject(c) && isText(c.kind))) {
      bad(at, 'needs a list of changes, each with a kind')
    }
  })

  const s = file.settings
  if (!isObject(s)) bad('settings', 'must be an object')
  else {
    if (!['minute', 'hour', 'day'].includes(s.granularity as string)) bad('settings', 'needs granularity as minute, hour or day')
    if (!(isNumber(s.runDuration) && Number.isFinite(s.runDuration) && s.runDuration > 0)) bad('settings', 'needs runDuration as a number above 0')
    number(s, 'speed', 'settings')
    if (s.startDate !== undefined && !isRealDate(s.startDate)) bad('settings', 'needs startDate as a real date, "YYYY-MM-DD"')
    if (s.workingHours !== undefined) shift(s.workingHours, 'settings.workingHours')
    if (s.calendar !== undefined) {
      const c = s.calendar
      if (!isObject(c)) bad('settings.calendar', 'must be an object')
      else {
        if (!MONTH_CHOICES.some((m) => m.id === c.months)) bad('settings.calendar', `needs months as ${MONTH_CHOICES.map((m) => m.id).join(', ')}`)
        if (!(Number.isInteger(c.yearStart) && (c.yearStart as number) >= 1 && (c.yearStart as number) <= 12)) bad('settings.calendar', 'needs yearStart as a month, 1 to 12')
      }
    }
    if (s.shrinkagePercent !== undefined) number(s, 'shrinkagePercent', 'settings')
  }
  return out
}

/**
 * What is unfinished or not used yet in a project that opened. Shown after Open, so that
 * routing totals and other values are checked on load (hard constraint 5), not only at Run.
 */
export function projectNotices(project: Project): string[] {
  const out: string[] = []
  const { nodes } = project.currentState
  // A new, empty map is not a mistake.
  if (nodes.length > 0) {
    const workflow = currentWorkflow(project)
    out.push(...[...unreachedIssues(workflow), ...compileWorkflow(workflow).errors].map((e) => e.message))
  }
  else out.push(...workTypeIssues(project.workTypes, project.closedWithoutPayment, project.workTypeGroups))

  if (project.settings.workingHours === undefined && nodes.some((n) => n.type === 'processor')) {
    out.push(`this file was saved before working hours were added, when people worked around the clock; steps now work ${describeWorkingHours(DEFAULT_WORKING_HOURS)}, so results will differ. You can change this under Simulation settings`)
  }

  return out
}
