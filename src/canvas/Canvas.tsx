import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  useNodesState,
  useEdgesState,
  BackgroundVariant,
  useReactFlow,
  type OnConnect,
  type OnReconnect,
  type Node,
  type Edge,
  type NodeChange,
  type OnDelete,
  type IsValidConnection,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import InputNode from '../nodes/InputNode'
import ProcessorNode from '../nodes/ProcessorNode'
import JunctionNode from '../nodes/JunctionNode'
import EndpointNode from '../nodes/EndpointNode'
import { useWorkflowStore } from '../store/workflowStore'
import { useThemeStore } from '../theme/theme'
import { toFlowElements } from './flow-elements'
import LineMenu from './LineMenu'
import { addNode, connect, describeItems, describeNode, moveNode, reconnect, removeConnections, removeNodes, PALETTE_DRAG_TYPE, type PaletteNodeType } from './workflow-edit'

const NODE_TYPES = {
  input: InputNode,
  processor: ProcessorNode,
  junction: JunctionNode,
  endpoint: EndpointNode,
}

interface CanvasProps {
  mode: 'build' | 'run'
  /** Opens the simple example, offered while the map is empty. */
  onOpenExample: () => void
}

/**
 * The store's workflow is the source of truth. React Flow keeps its own node list for
 * measuring and dragging; this component copies workflow changes into it and copies
 * finished moves, deletions and new connections back to the store.
 */
export default function Canvas({ mode, onOpenExample }: CanvasProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])
  const [connectError, setConnectError] = useState<string | null>(null)
  const [lineMenu, setLineMenu] = useState<{ lineId: string; x: number; y: number } | null>(null)
  const selectNode = useWorkflowStore((s) => s.selectNode)
  const setWorkflow = useWorkflowStore((s) => s.setWorkflow)
  const workflow = useWorkflowStore((s) => s.workflow)
  const loadRevision = useWorkflowStore((s) => s.loadRevision)
  const theme = useThemeStore((s) => s.theme)
  const { screenToFlowPosition, fitView } = useReactFlow()
  const lastLoad = useRef(loadRevision)
  /** The line whose end is being dragged, so its own port does not count as used. */
  const movingLineId = useRef<string | null>(null)
  /** True during a drag. A move without one came from the arrow keys. */
  const dragging = useRef(false)

  // Copy the workflow into React Flow, keeping what React Flow measured and selected.
  useEffect(() => {
    const { nodes: fresh, edges: freshEdges } = toFlowElements(workflow)
    setNodes((current) => {
      const byId = new Map(current.map((n) => [n.id, n]))
      return fresh.map((n) => {
        const old = byId.get(n.id)
        return old ? { ...old, type: n.type, data: n.data, position: old.dragging ? old.position : n.position } : n
      })
    })
    setEdges((current) => {
      const selected = new Set(current.filter((e) => e.selected).map((e) => e.id))
      return freshEdges.map((e) => ({ ...e, selected: selected.has(e.id) }))
    })
    if (lastLoad.current !== loadRevision) {
      lastLoad.current = loadRevision
      // Let React Flow measure the opened workflow before fitting it in view.
      requestAnimationFrame(() => void fitView())
    }
  }, [workflow, loadRevision, setNodes, setEdges, fitView])

  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      onNodesChange(changes)
      let next = useWorkflowStore.getState().workflow
      const moved: string[] = []
      for (const c of changes) {
        if (c.type !== 'position' || !c.position) continue
        if (c.dragging) {
          dragging.current = true
          continue
        }
        next = moveNode(next, c.id, c.position)
        moved.push(c.id)
      }
      if (!moved.length) return
      // Each drag is an edit. Arrow-key nudges in a row are one.
      const box = dragging.current ? undefined : `move ${moved.join(' ')}`
      dragging.current = false
      setWorkflow(next, { description: `Move ${describeItems(next, moved)}`, box })
    },
    [onNodesChange, setWorkflow],
  )

  // The Delete key. Nodes and lines arrive together here, so that they are one edit.
  const onDelete = useCallback<OnDelete>(
    ({ nodes: goneNodes, edges: goneEdges }) => {
      const { workflow: current, selectedNodeId } = useWorkflowStore.getState()
      const nodeIds = goneNodes.map((n) => n.id)
      const lineIds = goneEdges.map((e) => e.id)
      if (selectedNodeId !== null && nodeIds.includes(selectedNodeId)) selectNode(null)
      setWorkflow(removeConnections(removeNodes(current, nodeIds), lineIds), {
        description: `Delete ${describeItems(current, nodeIds, lineIds)}`,
      })
    },
    [setWorkflow, selectNode],
  )

  const isValidConnection = useCallback<IsValidConnection>(
    (c) => {
      const current = useWorkflowStore.getState().workflow
      const ends = [c.source, c.sourceHandle ?? '', c.target, c.targetHandle ?? ''] as const
      const moving = movingLineId.current
      return (moving === null ? connect(current, ...ends) : reconnect(current, moving, ...ends)).ok
    },
    [],
  )

  const onReconnectStart = useCallback((_: React.MouseEvent, edge: Edge) => {
    movingLineId.current = edge.id
  }, [])
  const onReconnectEnd = useCallback(() => {
    movingLineId.current = null
  }, [])
  const onReconnect = useCallback<OnReconnect>(
    (edge, c) => {
      const result = reconnect(
        useWorkflowStore.getState().workflow, edge.id, c.source, c.sourceHandle ?? '', c.target, c.targetHandle ?? '',
      )
      if (!result.ok) {
        setConnectError(`Can’t move that line: ${result.reason}.`)
        return
      }
      setConnectError(null)
      setWorkflow(result.workflow, { description: 'Move a line' })
    },
    [setWorkflow],
  )

  const onConnect = useCallback<OnConnect>(
    (params) => {
      const result = connect(
        useWorkflowStore.getState().workflow,
        params.source,
        params.sourceHandle ?? '',
        params.target,
        params.targetHandle ?? '',
      )
      if (!result.ok) {
        setConnectError(`Can’t connect: ${result.reason}.`)
        return
      }
      setConnectError(null)
      setWorkflow(result.workflow, {
        description: `Connect ${describeNode(result.workflow, params.source)} to ${describeNode(result.workflow, params.target)}`,
      })
    },
    [setWorkflow],
  )

  const onNodeClick = useCallback((_: React.MouseEvent, node: Node) => selectNode(node.id), [selectNode])
  const onPaneClick = useCallback(() => selectNode(null), [selectNode])

  const onEdgeContextMenu = useCallback(
    (event: React.MouseEvent, edge: Edge) => {
      event.preventDefault()
      // Select only this line, so it is clear which one the menu is about.
      setEdges((current) => current.map((e) => ({ ...e, selected: e.id === edge.id })))
      setNodes((current) => current.map((n) => (n.selected ? { ...n, selected: false } : n)))
      setLineMenu({ lineId: edge.id, x: event.clientX, y: event.clientY })
    },
    [setEdges, setNodes],
  )
  const closeLineMenu = useCallback(() => setLineMenu(null), [])

  const onDragOver = useCallback((event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes(PALETTE_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }, [])

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      const type = event.dataTransfer.getData(PALETTE_DRAG_TYPE) as PaletteNodeType
      if (!type) return
      event.preventDefault()
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY })
      const { workflow: next, id } = addNode(useWorkflowStore.getState().workflow, type, position)
      setWorkflow(next, { description: `Add ${describeNode(next, id)}` })
      selectNode(id)
    },
    [screenToFlowPosition, setWorkflow, selectNode],
  )

  const build = mode === 'build'
  return (
    <div className="relative flex-1 min-h-0">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onDelete={onDelete}
        onConnect={build ? onConnect : undefined}
        isValidConnection={isValidConnection}
        edgesReconnectable={build}
        reconnectRadius={12}
        onReconnect={build ? onReconnect : undefined}
        onReconnectStart={onReconnectStart}
        onReconnectEnd={onReconnectEnd}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onEdgeContextMenu={build ? onEdgeContextMenu : undefined}
        onDragOver={build ? onDragOver : undefined}
        onDrop={build ? onDrop : undefined}
        nodeTypes={NODE_TYPES}
        nodesDraggable={build}
        nodesConnectable={build}
        elementsSelectable
        deleteKeyCode={build ? ['Backspace', 'Delete'] : null}
        colorMode={theme}
        maxZoom={1.5}
      >
        <Background variant={BackgroundVariant.Dots} color="rgb(var(--gray-600))" />
        <Controls />
        <MiniMap nodeColor="rgb(var(--gray-500))" maskColor="rgb(var(--gray-700) / 0.6)" />
      </ReactFlow>
      {build && lineMenu && edges.some((e) => e.id === lineMenu.lineId) && (
        <LineMenu
          x={lineMenu.x}
          y={lineMenu.y}
          onDelete={() => {
            setWorkflow(removeConnections(useWorkflowStore.getState().workflow, [lineMenu.lineId]), { description: 'Delete a line' })
            closeLineMenu()
          }}
          onClose={closeLineMenu}
        />
      )}
      {connectError && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 rounded bg-red-900/90 px-3 py-1 text-xs text-red-100">
          {connectError}
        </div>
      )}
      {build && workflow.nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-gray-500">
          <p>Drag an Input, a Step and an End point from the left, then connect them.</p>
          <button
            onClick={onOpenExample}
            className="pointer-events-auto rounded bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700"
          >
            Open a simple example
          </button>
        </div>
      )}
    </div>
  )
}
