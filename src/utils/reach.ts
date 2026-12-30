/**
 * Boxes that no work reaches (SIM-139). Such a box changes nothing in a run, and neither do
 * its settings, so the map, its settings and the checks before a run all say so.
 */
import type { Connection, Workflow, WorkflowNode } from '../types'
import { paramsOf, sendsOutside } from './new-work-limit'
import { allNodes, boxHolding, flattenSubProcesses } from './sub-process'

/** The setting with the share of finished work that leaves by each dot. */
const SHARE_OF = { igo: 'igoRate', nigo: 'nigoRate', escalate: 'escalationRate' } as const

/** Whether any work goes down this line. An empty percentage is a mistake of its own, so it counts as some. */
function carriesWork(from: WorkflowNode, port: Connection['fromPort']): boolean {
  if (from.type !== 'processor') return true
  if (port === 'overflow') return sendsOutside(from)
  return port in SHARE_OF && (paramsOf(from)[SHARE_OF[port as keyof typeof SHARE_OF]] ?? 0) !== 0
}

/**
 * Ids of the steps, outside steps and sub-processes that no work gets to, following the lines
 * from the inputs. Empty while no input has a line: then the map has only just been started.
 */
export function unreachedSteps(workflow: Workflow): ReadonlySet<string> {
  const { nodes, connections } = flattenSubProcesses(workflow).workflow
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const inputs = new Set(nodes.filter((n) => n.type === 'input').map((n) => n.id))
  if (!connections.some((c) => inputs.has(c.fromNode))) return new Set()
  const linesFrom = new Map<string, Connection[]>()
  for (const c of connections) linesFrom.set(c.fromNode, [...(linesFrom.get(c.fromNode) ?? []), c])
  const reached = new Set(inputs)
  // Boxes added while going round are visited too.
  for (const id of reached) {
    for (const c of linesFrom.get(id) ?? []) if (carriesWork(byId.get(id)!, c.fromPort) && byId.has(c.toNode)) reached.add(c.toNode)
  }
  return new Set(allNodes(workflow.nodes).filter((n) => n.type === 'processor' && !reached.has(n.id)).map((n) => n.id))
}

/** What to say about each box that no work reaches. Steps inside such a sub-process are not named again. */
export function unreachedIssues(workflow: Workflow): { id: string; message: string }[] {
  const unreached = unreachedSteps(workflow)
  return allNodes(workflow.nodes).filter((n) => unreached.has(n.id)).flatMap((n) => {
    const boxId = boxHolding(workflow, n.id)
    if (boxId !== null && unreached.has(boxId)) return []
    const box = workflow.nodes.find((b) => b.id === boxId)
    const name = `${box ? `${box.label || box.id} › ` : ''}${n.label || n.id}`
    return [{ id: n.id, message: `${n.inside ? 'Sub-process' : 'Step'} "${name}": ${whyUnreached(workflow, n)}` }]
  })
}

/** The words for one box, without its name. */
export function whyUnreached(workflow: Workflow, node: WorkflowNode): string {
  const holder = workflow.nodes.find((n) => n.id === boxHolding(workflow, node.id))
  const connections = holder?.inside?.connections ?? workflow.connections
  const settings = paramsOf(node).newWorkLimit ? 'it and its limit on new work do' : 'it does'
  const what = connections.some((c) => c.toNode === node.id)
    ? 'It has a line, but no work comes down it. Check the steps before it.'
    : 'Drag a line to it from the step before, or delete it.'
  return `no work reaches it, so ${settings} nothing in a run. ${what}`
}
