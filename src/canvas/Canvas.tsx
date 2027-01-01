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
  type Viewport,
  type IsValidConnection,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import InputNode from '../nodes/InputNode'
import ProcessorNode from '../nodes/ProcessorNode'
import JunctionNode from '../nodes/JunctionNode'
import EndpointNode from '../nodes/EndpointNode'
import SubProcessNode from '../nodes/SubProcessNode'
import { WayInNode, WayOutNode } from '../nodes/WayNodes'
import { useWorkflowStore } from '../store/workflowStore'
import { useThemeStore } from '../theme/theme'
import { toFlowElements } from './flow-elements'
import MapMenu from './MapMenu'
import RoleShapes from './RoleShapes'
import { addFromPalette, type PaletteChoice } from './palette-choices'
import { addLine, applyDrag, BAND_WORDS, middleOfWidestBand, moveLine, removeLine, renameBand, type BandKind, type LineDrag } from './bands'
import { BandBar, BandLines, BandNames } from './MapBands'
import { canHoldSteps, turnIntoSubProcess } from './sub-process-edit'
import { isOutside } from '../utils/new-work-limit'
import { useLineDrag } from './use-line-drag'
import { connect, describeItems, describeNode, moveNode, reconnect, removeConnections, removeNodes, PALETTE_DRAG_TYPE } from './workflow-edit'

const NODE_TYPES = {
  input: InputNode,
  processor: ProcessorNode,
  junction: JunctionNode,
  endpoint: EndpointNode,
  subprocess: SubProcessNode,
  wayin: WayInNode,
  wayout: WayOutNode,
}

/** Time for React Flow to draw and measure new boxes, before they can be fitted in view. */
const MEASURE_MS = 100

interface CanvasProps {
  mode: 'build' | 'run'
  /** Opens the simple example, offered while the map is empty. */
  onOpenExample: () => void
  /** Opens the Arrivals screen at this input. */
  onOpenArrivals: (inputId: string) => void
}

/**
 * The store's workflow is the source of truth. React Flow keeps its own node list for
 * measuring and dragging; this component copies workflow changes into it and copies
 * finished moves, deletions and new connections back to the store.
 */
export default function Canvas({ mode, onOpenExample, onOpenArrivals }: CanvasProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])
  const [connectError, setConnectError] = useState<string | null>(null)
  const [lineMenu, setLineMenu] = useState<{ lineId: string; x: number; y: number } | null>(null)
  const [boxMenu, setBoxMenu] = useState<{ nodeId: string; x: number; y: number } | null>(null)
  const [naming, setNaming] = useState<{ kind: BandKind; id: string } | null>(null)
  const [bandMenu, setBandMenu] = useState<{ kind: BandKind; id: string; x: number; y: number } | null>(null)
  const selectNode = useWorkflowStore((s) => s.selectNode)
  const openProperties = useWorkflowStore((s) => s.openProperties)
  const setMap = useWorkflowStore((s) => s.setMap)
  const workflow = useWorkflowStore((s) => s.map)
  const loadRevision = useWorkflowStore((s) => s.loadRevision)
  const theme = useThemeStore((s) => s.theme)
  const openBoxId = useWorkflowStore((s) => s.openBoxId)
  const openBox = useWorkflowStore((s) => s.openBox)
  const boxName = useWorkflowStore((s) => s.workflow.nodes.find((n) => n.id === s.openBoxId)?.label)
  const { screenToFlowPosition, fitView, getViewport, setViewport } = useReactFlow()
  const shownBoxId = useRef(openBoxId)
  /** Zoom and place of the main map, to come back to from a sub-process. */
  const mainViewport = useRef<Viewport | null>(null)
  const lastLoad = useRef(loadRevision)
  /** The line whose end is being dragged, so its own port does not count as used. */
  const movingLineId = useRef<string | null>(null)
  /** True during a drag. A move without one came from the arrow keys. */
  const dragging = useRef(false)

  // Copy the workflow into React Flow, keeping what React Flow measured and selected.
  useEffect(() => {
    const { nodes: fresh, edges: freshEdges } = toFlowElements(workflow, useWorkflowStore.getState().workflow)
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
      shownBoxId.current = openBoxId
      mainViewport.current = null
      setTimeout(() => void fitView(), MEASURE_MS)
    } else if (shownBoxId.current !== openBoxId) {
      if (shownBoxId.current === null) mainViewport.current = getViewport()
      shownBoxId.current = openBoxId
      setLineMenu(null)
      setBoxMenu(null)
      setBandMenu(null)
      setNaming(null)
      setConnectError(null)
      const back = openBoxId === null ? mainViewport.current : null
      if (back) void setViewport(back)
      else setTimeout(() => void fitView({ maxZoom: 1 }), MEASURE_MS)
    }
  }, [workflow, loadRevision, openBoxId, setNodes, setEdges, fitView, getViewport, setViewport])

  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      onNodesChange(changes)
      let next = useWorkflowStore.getState().map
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
      setMap(next, { description: `Move ${describeItems(next, moved)}`, box })
    },
    [onNodesChange, setMap],
  )

  // The Delete key. Nodes and lines arrive together here, so that they are one edit.
  const onDelete = useCallback<OnDelete>(
    ({ nodes: goneNodes, edges: goneEdges }) => {
      const { map: current, selectedNodeId } = useWorkflowStore.getState()
      const nodeIds = goneNodes.map((n) => n.id)
      const lineIds = goneEdges.map((e) => e.id)
      if (selectedNodeId !== null && nodeIds.includes(selectedNodeId)) selectNode(null)
      setMap(removeConnections(removeNodes(current, nodeIds), lineIds), {
        description: `Delete ${describeItems(current, nodeIds, lineIds)}`,
      })
    },
    [setMap, selectNode],
  )

  const isValidConnection = useCallback<IsValidConnection>(
    (c) => {
      const current = useWorkflowStore.getState().map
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
        useWorkflowStore.getState().map, edge.id, c.source, c.sourceHandle ?? '', c.target, c.targetHandle ?? '',
      )
      if (!result.ok) {
        setConnectError(`Can’t move that line: ${result.reason}.`)
        return
      }
      setConnectError(null)
      setMap(result.workflow, { description: 'Move a line' })
    },
    [setMap],
  )

  const onConnect = useCallback<OnConnect>(
    (params) => {
      const result = connect(
        useWorkflowStore.getState().map,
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
      setMap(result.workflow, {
        description: `Connect ${describeNode(result.workflow, params.source)} to ${describeNode(result.workflow, params.target)}`,
      })
    },
    [setMap],
  )

  const onNodeClick = useCallback((_: React.MouseEvent, node: Node) => selectNode(node.id), [selectNode])
  const onNodeDoubleClick = useCallback((_: React.MouseEvent, node: Node) => {
    if (node.type === 'subprocess') openBox(node.id)
  }, [openBox])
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
  const onNodeContextMenu = useCallback((event: React.MouseEvent, node: Node) => {
    event.preventDefault()
    setBoxMenu({ nodeId: node.id, x: event.clientX, y: event.clientY })
  }, [])
  const showProperties = (id: string, part?: 'who'): void => {
    // The box is outlined as if it had been clicked, and only it.
    setNodes((current) => current.map((n) => ({ ...n, selected: n.id === id })))
    setEdges((current) => current.map((e) => (e.selected ? { ...e, selected: false } : e)))
    openProperties(id, part)
  }
  const closeBoxMenu = useCallback(() => setBoxMenu(null), [])
  const closeLineMenu = useCallback(() => setLineMenu(null), [])

  const onDragOver = useCallback((event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes(PALETTE_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }, [])

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      const type = event.dataTransfer.getData(PALETTE_DRAG_TYPE) as PaletteChoice
      if (!type) return
      event.preventDefault()
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY })
      const { workflow: next, id } = addFromPalette(useWorkflowStore.getState().map, type, position)
      setMap(next, { description: `Add ${describeNode(next, id)}` })
      selectNode(id)
    },
    [screenToFlowPosition, setMap, selectNode],
  )

  // Stages and swimlanes.
  const map = useRef<HTMLDivElement>(null)
  const closeBandMenu = useCallback(() => setBandMenu(null), [])

  const addBandLine = useCallback(
    (kind: BandKind, at: number) => {
      const added = addLine(useWorkflowStore.getState().map, kind, at)
      if (!added) {
        setConnectError('Can’t add a line there: it is too close to another line.')
        return
      }
      setConnectError(null)
      setMap(added.workflow, { description: `Add a ${BAND_WORDS[kind].one} line` })
      // Ready to type its name.
      setNaming({ kind, id: added.id })
    },
    [setMap],
  )
  const removeBandLine = useCallback(
    (kind: BandKind, id: string) => {
      setMap(removeLine(useWorkflowStore.getState().map, kind, id), { description: `Delete a ${BAND_WORDS[kind].one} line` })
    },
    [setMap],
  )
  const onLineDrop = useCallback(
    (dropped: LineDrag) => {
      const { kind, id, at } = dropped
      if (id === null) {
        if (at !== null) addBandLine(kind, at)
      } else if (at === null) removeBandLine(kind, id)
      else setMap(applyDrag(useWorkflowStore.getState().map, dropped), { description: `Move a ${BAND_WORDS[kind].one} line` })
    },
    [addBandLine, removeBandLine, setMap],
  )
  const { drag, start: startLineDrag, dragged } = useLineDrag(map, onLineDrop)

  /** A click on a bar, or Enter while it has focus: no dragging needed. */
  const addLineInMiddle = (kind: BandKind, click: { detail: number }): void => {
    const box = map.current?.getBoundingClientRect()
    // A drag that ends back on the bar also makes a click. One from the keyboard has detail 0.
    if (!box || (click.detail !== 0 && dragged.current)) return
    const from = screenToFlowPosition({ x: box.left, y: box.top })
    const to = screenToFlowPosition({ x: box.right, y: box.bottom })
    const bands = useWorkflowStore.getState().map[kind]
    addBandLine(kind, kind === 'stages' ? middleOfWidestBand(bands, from.x, to.x) : middleOfWidestBand(bands, from.y, to.y))
  }

  const build = mode === 'build'
  const menuNode = boxMenu && workflow.nodes.find((n) => n.id === boxMenu.nodeId)
  const divided = drag ? applyDrag(workflow, drag) : workflow
  const lines = (kind: BandKind) => (
    <BandLines
      kind={kind}
      bands={divided[kind] ?? []}
      editable={build}
      onPress={(id, press) => startLineDrag(kind, id, press)}
      onNudge={(band, by) =>
        setMap(moveLine(useWorkflowStore.getState().map, kind, band.id, (band.from ?? 0) + by), {
          description: `Move a ${BAND_WORDS[kind].one} line`, box: `line ${band.id}`,
        })}
      onRemove={(id) => removeBandLine(kind, id)}
      onMenu={(id, x, y) => setBandMenu({ kind, id, x, y })}
    />
  )
  const names = (kind: BandKind) => (
    <BandNames
      kind={kind}
      bands={divided[kind] ?? []}
      editable={build}
      editing={build && naming?.kind === kind ? naming.id : null}
      onEdit={(id) => setNaming(id === null ? null : { kind, id })}
      onRename={(id, name) =>
        setMap(renameBand(useWorkflowStore.getState().map, kind, id, name), { description: `Rename a ${BAND_WORDS[kind].one}` })}
      belowStages={kind === 'lanes' && divided.stages !== undefined}
    />
  )
  return (
    <div className="flex flex-1 min-h-[120px] flex-col">
    {openBoxId !== null && (
      <nav aria-label="Where you are" className="flex shrink-0 items-center gap-2 border-b border-gray-700 bg-gray-800 px-3 py-1.5 text-sm">
        <button type="button" onClick={() => openBox(null)} className="rounded bg-gray-700 px-2 py-0.5 hover:bg-gray-600">← Main map</button>
        <span aria-hidden="true" className="text-gray-500">›</span>
        <span aria-current="page" className="font-medium text-ink">{boxName || openBoxId}</span>
      </nav>
    )}
    <div className={`grid flex-1 min-h-0 ${build ? 'grid-cols-[22px_minmax(0,1fr)] grid-rows-[22px_minmax(0,1fr)]' : 'grid-cols-1 grid-rows-1'}`}>
      {build && (
        <>
          <div className="border-b border-r border-gray-600 bg-gray-700" />
          <BandBar kind="lanes" onPress={(press) => startLineDrag('lanes', null, press)} onAdd={(click) => addLineInMiddle('lanes', click)} />
          <BandBar kind="stages" onPress={(press) => startLineDrag('stages', null, press)} onAdd={(click) => addLineInMiddle('stages', click)} />
        </>
      )}
      <div ref={map} className="relative min-h-0 min-w-0">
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
          onNodeDoubleClick={onNodeDoubleClick}
          onPaneClick={onPaneClick}
          onNodeContextMenu={onNodeContextMenu}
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
          <RoleShapes workflow={workflow} nodes={nodes} />
          {lines('stages')}
          {lines('lanes')}
          <Controls />
          <MiniMap nodeColor="rgb(var(--gray-500))" maskColor="rgb(var(--gray-700) / 0.6)" />
        </ReactFlow>
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {names('stages')}
          {names('lanes')}
        </div>
        {build && bandMenu && workflow[bandMenu.kind]?.some((b) => b.id === bandMenu.id) && (
          <MapMenu
            x={bandMenu.x}
            y={bandMenu.y}
            about="Line"
            items={[{
              label: `Delete ${BAND_WORDS[bandMenu.kind].one} line`,
              deletes: true,
              onChoose: () => removeBandLine(bandMenu.kind, bandMenu.id),
            }]}
            onClose={closeBandMenu}
          />
        )}
        {boxMenu && menuNode && (
          <MapMenu
            x={boxMenu.x}
            y={boxMenu.y}
            about={describeNode(workflow, menuNode.id)}
            items={[
              ...(menuNode.inside ? [{ label: 'Open sub-process', onChoose: () => openBox(menuNode.id) }] : []),
              { label: 'Properties', onChoose: () => showProperties(menuNode.id) },
              ...(menuNode.type === 'processor' && !menuNode.inside && !isOutside(menuNode)
                ? [{ label: 'Who’s working this', onChoose: () => showProperties(menuNode.id, 'who') }] : []),
              // Arrivals are changed on a screen of their own, which a run must not open.
              ...(build && menuNode.type === 'input' ? [{ label: 'Configure arrival', onChoose: () => onOpenArrivals(menuNode.id) }] : []),
              ...(build && canHoldSteps(workflow, menuNode) ? [{
                label: 'Turn into a sub-process',
                onChoose: () => {
                  const current = useWorkflowStore.getState().map
                  setMap(turnIntoSubProcess(current, menuNode.id), { description: `Turn ${describeNode(current, menuNode.id)} into a sub-process` })
                  openBox(menuNode.id)
                },
              }] : []),
            ]}
            onClose={closeBoxMenu}
          />
        )}
        {build && lineMenu && edges.some((e) => e.id === lineMenu.lineId) && (
          <MapMenu
            x={lineMenu.x}
            y={lineMenu.y}
            about="Line"
            items={[{
              label: 'Delete line',
              deletes: true,
              onChoose: () =>
                setMap(removeConnections(useWorkflowStore.getState().map, [lineMenu.lineId]), { description: 'Delete a line' }),
            }]}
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
    </div>
    </div>
  )
}
