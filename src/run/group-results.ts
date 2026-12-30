/** Results by group of work types (SIM-136): how much came in, what it turned into, and how long it took. */
import type { NetworkResult, WorkTypeResult } from '../simulation/des/network'
import { summarise } from '../simulation/des/replications'
import type { Range } from '../simulation/des/run-summary'
import type { Workflow } from '../types'
import { closedGroup, groupName, groupsOf, hasGroups, typesInGroup } from '../utils/work-groups'
import { engineTypes, workTypeName } from '../utils/work-types'

export interface WorkResult {
  id: string
  name: string
  /** From inputs. */
  arrived: Range
  /** By a step, from work of another group. */
  created: Range
  /** Ended by creating other work. */
  turnedInto: Range
  /** Left by an end point. */
  finished: Range
  open: Range
  /** Mean minutes from its own creation until it left or turned into other work. No values when none did. */
  time: Range
  /** The same, from the start of the work it was created from. */
  timeFromStart: Range
}

export interface GroupResult extends WorkResult {
  /** Each of its work types. Work closed without payment counts in its type. */
  types: WorkResult[]
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0)

/** Over the runs that have the figure. */
function rangeOf(values: number[]): Range {
  const known = values.filter((v) => !Number.isNaN(v))
  return known.length > 0 ? summarise(known) : { n: 0, mean: NaN, sd: NaN, ci95: NaN, p10: NaN, p50: NaN, p90: NaN }
}

/** Empty when the project has one group only. */
export function groupResults(workflow: Workflow, runs: readonly NetworkResult[]): GroupResult[] {
  if (!hasGroups(workflow) || !runs[0]?.workTypes) return []
  const result = (id: string, name: string, engineIds: string[]): WorkResult => {
    const each = (of: (r: WorkTypeResult) => number): Range => rangeOf(runs.map((run) => sum(engineIds.map((t) => of(run.workTypes![t])))))
    const mean = (of: (r: WorkTypeResult) => number): Range => rangeOf(runs.map((run) => {
      const ended = engineIds.map((t) => run.workTypes![t]).filter((r) => r.timeSplit.finished > 0)
      return sum(ended.map((r) => of(r) * r.timeSplit.finished)) / sum(ended.map((r) => r.timeSplit.finished))
    }))
    return {
      id,
      name,
      arrived: each((r) => r.arrived),
      created: each((r) => r.created ?? 0),
      turnedInto: each((r) => r.turnedInto ?? 0),
      finished: each((r) => sum(Object.values(r.exited))),
      open: each((r) => r.workInProgressAtEnd),
      time: mean((r) => r.meanTimeInNetwork),
      timeFromStart: mean((r) => r.meanTimeFromStart ?? r.meanTimeInNetwork),
    }
  }
  return groupsOf(workflow).flatMap((g) => {
    const own = typesInGroup(workflow, g.id)
    if (own.length === 0) return []
    const engine = engineTypes(own, g.id === closedGroup(workflow) ? workflow.closedWithoutPayment : undefined)
    return [{
      ...result(g.id, groupName(g), engine.map((t) => t.id)),
      types: own.map((t) => result(t.id, workTypeName(t), engine.filter((e) => e.workType!.id === t.id).map((e) => e.id))),
    }]
  })
}
