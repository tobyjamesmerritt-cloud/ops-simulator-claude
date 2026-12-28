/** Converts a saved workflow into React Flow nodes and edges, so an opened file is drawn. */
import type { Edge, Node } from '@xyflow/react'
import type { Workflow } from '../types'
import { stepSplits } from './workflow-edit'

export function toFlowElements(workflow: Workflow): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = workflow.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    position: { ...n.position },
    data: {
      label: n.label,
      params: n.params,
      ...(n.type === 'processor' ? { splits: stepSplits(workflow, n.id) } : {}),
    },
  }))
  const edges: Edge[] = workflow.connections.map((c) => ({
    id: c.id,
    source: c.fromNode,
    sourceHandle: c.fromPort,
    target: c.toNode,
    targetHandle: c.toPort,
  }))
  return { nodes, edges }
}
