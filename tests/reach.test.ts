/** SIM-139 (REQ-042, REQ-049): a box that no work reaches says so. */
import { describe, expect, it } from 'vitest'
import { toFlowElements } from '../src/canvas/flow-elements'
import { setNewWorkLimit } from '../src/canvas/overflow'
import { turnIntoSubProcess } from '../src/canvas/sub-process-edit'
import { addNode, connect, emptyWorkflow, removeConnections, splitStep, updateNode } from '../src/canvas/workflow-edit'
import { emptyProject, withCurrentWorkflow } from '../src/project/project'
import { projectNotices } from '../src/project/project-file'
import type { Workflow } from '../src/types'
import { compileWorkflow } from '../src/utils/compile-workflow'
import { NEW_WORK_LIMIT } from '../src/utils/new-work-limit'
import { unreachedIssues, unreachedSteps } from '../src/utils/reach'
import { openMap, withOpenMap } from '../src/utils/sub-process'

const line = (w: Workflow, from: string, port: string, to: string): Workflow => {
  const r = connect(w, from, port, to, 'claims')
  if (!r.ok) throw new Error(r.reason)
  return r.workflow
}

/** Notice -> Intake -> Done, and the old Claim step -> Done, which nothing leads to. */
function map(): Workflow {
  let w = emptyWorkflow({ granularity: 'day', speed: 1, runDuration: 20, startDate: '2027-01-04', shrinkagePercent: 10 })
  for (const [type, label] of [['input', 'Notice'], ['processor', 'Intake'], ['processor', 'Claim'], ['endpoint', 'Done']] as const) {
    const added = addNode(w, type, { x: 0, y: 0 })
    w = updateNode(added.workflow, added.id, { label })
  }
  return line(line(line(w, 'input-1', 'claims', 'step-1'), 'step-1', 'igo', 'end-1'), 'step-2', 'igo', 'end-1')
}
const ids = (w: Workflow): string[] => [...unreachedSteps(w)]
const messages = (w: Workflow): string[] => unreachedIssues(w).map((i) => i.message)

describe('boxes that no work reaches', () => {
  it('names the step on the map, on open and in a run, and still runs', () => {
    const w = setNewWorkLimit(map(), 'step-2', NEW_WORK_LIMIT)
    const says = 'Step "Claim": no work reaches it, so it and its limit on new work do nothing in a run. Drag a line to it from the step before, or delete it.'
    expect(messages(w)).toEqual([says])
    expect(toFlowElements(w).nodes.map((n) => n.data.unreached ?? false)).toEqual([false, false, true, false])
    expect(projectNotices(withCurrentWorkflow(emptyProject(w.settings), w))).toContain(says)
    const { errors, warnings } = compileWorkflow(w)
    expect(errors).toEqual([])
    expect(warnings.map((x) => x.message)).toContain(says)
  })

  it('is quiet once a line leads there, and while the map is only being started', () => {
    expect(ids(line(removeConnections(map(), ['step-1.igo->end-1.claims']), 'step-1', 'igo', 'step-2'))).toEqual([])
    expect(ids(removeConnections(map(), ['input-1.claims->step-1.claims']))).toEqual([])
  })

  it('looks at the work and not only at the lines', () => {
    const split = line(splitStep(map(), 'step-1'), 'step-1', 'nigo', 'step-2')
    expect(ids(split)).toEqual([])
    const none = updateNode(split, 'step-1', { params: { igoRate: 0.95, nigoRate: 0 } })
    expect(messages(none)).toEqual([expect.stringMatching(/"Claim".*has a line, but no work comes down it/)])
    // An empty percentage is reported on its own.
    expect(ids(updateNode(split, 'step-1', { params: { nigoRate: NaN } }))).toEqual([])
  })

  it('counts a vendor that takes extra work, but only while extra work is sent there', () => {
    let w = addNode(setNewWorkLimit(map(), 'step-1', { ...NEW_WORK_LIMIT, whenFull: 'sendOutside' }), 'outside', { x: 0, y: 0 }).workflow
    w = line(w, 'step-1', 'overflow', 'outside-1')
    expect(ids(w)).toEqual(['step-2'])
    expect(ids(updateNode(w, 'step-1', { params: { newWorkLimit: NEW_WORK_LIMIT } }))).toEqual(['step-2', 'outside-1'])
  })

  it('follows work through a sub-process, and names an unreached one once', () => {
    const box = turnIntoSubProcess(map(), 'step-1')
    expect(ids(box)).toEqual(['step-2'])
    const spare = withOpenMap(box, addNode(openMap(box, 'step-1'), 'processor', { x: 0, y: 0 }).workflow)
    const added = openMap(spare, 'step-1').nodes.slice(-1)[0]
    expect(messages(spare)).toEqual([expect.stringContaining('"Intake › '), expect.stringContaining('"Claim"')])
    expect(toFlowElements(openMap(spare, 'step-1'), spare).nodes.filter((n) => n.data.unreached).map((n) => n.id)).toEqual([added.id])
    expect(messages(turnIntoSubProcess(map(), 'step-2'))).toEqual([expect.stringMatching(/^Sub-process "Claim": no work reaches it/)])
  })
})
