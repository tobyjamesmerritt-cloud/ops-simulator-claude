/**
 * What the closed box of a sub-process says about time (SIM-129): the work our people do on an
 * average item, and apart from it, how long the item takes from start to finish.
 *
 * Worked out from the map, without a run, so waiting for someone to be free is not in it.
 * That is why the time from start to finish is a minimum. Work types count by their shared mix,
 * not by the mix of one input.
 */
import { curveMean, validateCurve, type CurveSpec } from '../simulation/des/curves'
import { trafficRatesByType } from '../simulation/des/network'
import type { ProcessorParams, StepTime, Workflow, WorkflowNode } from '../types'
import { compileWorkflow } from './compile-workflow'
import { isOutside, paramsOf } from './new-work-limit'
import { needsPercent, ownTimeAway } from './parties'
import { mapAllNodes } from './sub-process'
import { createsAt, groupsByStep } from './work-groups'
import { minutesPerTouch } from './work-types'

export interface SubProcessTimes {
  /** Minutes of our people's time on an average item. */
  work: number
  /** Minutes from start to finish on an average item, without any waiting for people. */
  atLeast: number
}

const ENTRY = 'way in'

/** The averages for one item, counting repeat visits. Null while the inside can't run yet. */
export function subProcessTimes(workflow: Workflow, box: WorkflowNode): SubProcessTimes | null {
  if (!box.inside) return null
  const ends = box.inside.nodes.filter((n) => n.type === 'wayout')
  const { closedWithoutPayment: _closed, stages: _stages, lanes: _lanes, ...shared } = workflow
  const [group] = groupsByStep(workflow).get(box.id) ?? []
  // Work that ends inside without creating anything leaves by some end point. Which one makes no difference here.
  const inner = mapAllNodes([box], (n) => {
    const creates = createsAt(workflow, n)
    return creates ? { ...n, params: { ...n.params, creates: { ...creates, endId: `end ${ends[0]?.id}` } } } : n
  })[0]
  // The inside on its own: one item a day in, and an end point at each way out.
  const alone: Workflow = {
    ...shared,
    // How the people of a role split their time has no say in this, and their other steps are not here.
    teams: workflow.teams?.map(({ split: _split, ...role }) => role),
    nodes: [
      { id: ENTRY, type: 'input', position: box.position, label: '', params: { demandRate: 1, demandUnit: 'day', groupId: group } },
      inner,
      ...ends.map((n): WorkflowNode => ({ id: `end ${n.id}`, type: 'endpoint', position: n.position, label: '' })),
    ],
    connections: [
      { id: ENTRY, fromNode: ENTRY, fromPort: 'claims', toNode: box.id, toPort: 'claims' },
      ...ends.map((n) => ({
        id: `end ${n.id}`, fromNode: box.id, fromPort: n.params?.port as 'igo', toNode: `end ${n.id}`, toPort: 'claims' as const,
      })),
    ],
  }
  const { model } = compileWorkflow(alone)
  if (!model) return null
  let byType: ReturnType<typeof trafficRatesByType>
  try {
    byType = trafficRatesByType(model, { [ENTRY]: 1 })
  } catch {
    // Work that goes round almost without end has no average.
    return null
  }
  let work = 0
  let away = 0
  for (const { type, rates } of byType) {
    for (const step of box.inside.nodes) {
      if (step.type !== 'processor') continue
      const minutes = (rates[step.id] ?? 0) * averageMinutes(workflow, step, type)
      if (isOutside(step)) away += minutes
      else work += minutes
    }
  }
  return { work, atLeast: work + away }
}

/** Average handle time of a step for one work type. */
export function averageMinutes(workflow: Workflow, step: WorkflowNode, typeId: string | undefined): number {
  const p: Partial<ProcessorParams> = paramsOf(step)
  if (isOutside(step)) return (needsPercent(p, typeId) / 100) * meanOf(ownTimeAway(p, typeId) ?? p.handleTimeCurve, p)
  const time: StepTime | undefined = typeId === undefined ? undefined : p.timeByType?.[typeId]
  if (time === 'touch') return minutesPerTouch(workflow.workTypes!.find((t) => t.id === typeId)!)
  return meanOf(time ?? p.handleTimeCurve, p)
}

function meanOf(curve: CurveSpec | undefined, p: Partial<ProcessorParams>): number {
  return curve && validateCurve(curve, '').length === 0 ? curveMean(curve) : p.meanHandleTime ?? NaN
}
