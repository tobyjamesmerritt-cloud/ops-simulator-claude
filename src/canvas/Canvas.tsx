import React, { useCallback, useEffect } from 'react'
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  useNodesState,
  useEdgesState,
  addEdge,
  BackgroundVariant,
  type OnConnect,
  type Node,
  type Edge,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import InputNode from '../nodes/InputNode'
import ProcessorNode from '../nodes/ProcessorNode'
import JunctionNode from '../nodes/JunctionNode'
import EndpointNode from '../nodes/EndpointNode'
import { useWorkflowStore } from '../store/workflowStore'
import type { Connection } from '../types'
import { toFlowElements } from './flow-elements'

const NODE_TYPES = {
  input: InputNode,
  processor: ProcessorNode,
  junction: JunctionNode,
  endpoint: EndpointNode,
}

// Which source ports are allowed to connect to which target ports
const VALID_CONNECTIONS: Record<string, string[]> = {
  claims: ['claims', 'flowA', 'flowB'],
  igo: ['claims', 'flowA', 'flowB'],
  nigo: ['claims', 'flowA', 'flowB'],
  escalate: ['claims', 'flowA', 'flowB'],
  merged: ['claims', 'flowA', 'flowB'],
}

interface CanvasProps {
  mode: 'build' | 'run'
}

export default function Canvas({ mode }: CanvasProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])
  const selectNode = useWorkflowStore((s) => s.selectNode)
  const setWorkflow = useWorkflowStore((s) => s.setWorkflow)
  const workflow = useWorkflowStore((s) => s.workflow)
  const loadRevision = useWorkflowStore((s) => s.loadRevision)

  // Redraw only when a whole workflow is opened, not on every edit (edits already live here).
  useEffect(() => {
    const { nodes: n, edges: e } = toFlowElements(useWorkflowStore.getState().workflow)
    setNodes(n)
    setEdges(e)
  }, [loadRevision, setNodes, setEdges])

  const onConnect = useCallback<OnConnect>(
    (params) => {
      const src = params.sourceHandle ?? ''
      const tgt = params.targetHandle ?? ''
      if (!(VALID_CONNECTIONS[src] ?? []).includes(tgt)) return

      const conn: Connection = {
        id: `${params.source}-${src}--${params.target}-${tgt}`,
        fromNode: params.source ?? '',
        fromPort: src as Connection['fromPort'],
        toNode: params.target ?? '',
        toPort: tgt as Connection['toPort'],
      }
      setEdges((eds) => addEdge(params, eds))
      setWorkflow({ ...workflow, connections: [...workflow.connections, conn] })
    },
    [setEdges, setWorkflow, workflow],
  )

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => selectNode(node.id),
    [selectNode],
  )

  const onPaneClick = useCallback(() => selectNode(null), [selectNode])

  return (
    <div className="flex-1 min-h-0">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={mode === 'build' ? onConnect : undefined}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        nodeTypes={NODE_TYPES}
        nodesDraggable={mode === 'build'}
        nodesConnectable={mode === 'build'}
        fitView
      >
        <Background variant={BackgroundVariant.Dots} color="#374151" />
        <Controls />
        <MiniMap nodeColor="#4B5563" maskColor="rgba(17,24,39,0.8)" />
      </ReactFlow>
    </div>
  )
}
