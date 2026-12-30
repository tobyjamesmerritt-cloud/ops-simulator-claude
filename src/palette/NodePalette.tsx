import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import { useCallback } from 'react'
import { useReactFlow } from '@xyflow/react'
import { addFromPalette, choicesFor, type PaletteChoice } from '../canvas/palette-choices'
import { describeNode, PALETTE_DRAG_TYPE } from '../canvas/workflow-edit'
import { useWorkflowStore } from '../store/workflowStore'

const COLOURS: Record<Exclude<PaletteChoice, `out-${string}`>, string> = {
  input: 'border-blue-600 text-blue-300',
  processor: 'border-yellow-600 text-yellow-300',
  outside: 'border-purple-600 text-purple-400',
  subprocess: 'border-yellow-600 text-yellow-300 border-double border-4',
  endpoint: 'border-green-700 text-green-300',
}
const WAY_OUT_COLOUR = 'border-gray-500 text-gray-300'

/** Click-to-add: places a new node near the middle of the view. */
function useAddNodeAtCentre(): (type: PaletteChoice) => void {
  const setMap = useWorkflowStore((s) => s.setMap)
  const selectNode = useWorkflowStore((s) => s.selectNode)
  const { screenToFlowPosition } = useReactFlow()
  return useCallback(
    (type: PaletteChoice) => {
      const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
      const wf = useWorkflowStore.getState().map
      const offset = (wf.nodes.length % 5) * 30
      const centre = pane
        ? screenToFlowPosition({ x: pane.left + pane.width / 2 + offset, y: pane.top + pane.height / 2 + offset })
        : { x: offset, y: offset }
      const { workflow: next, id } = addFromPalette(wf, type, centre)
      setMap(next, { description: `Add ${describeNode(next, id)}` })
      selectNode(id)
    },
    [screenToFlowPosition, setMap, selectNode],
  )
}

const TIP_OF: Record<Exclude<PaletteChoice, `out-${string}`>, string> = { input: TIPS.input, processor: TIPS.step, subprocess: TIPS.subProcess, outside: TIPS.outsideStep, endpoint: TIPS.endPoint }

/** Build-mode palette: drag a node onto the canvas, or click to add it in the middle. */
export default function NodePalette() {
  const addAtCentre = useAddNodeAtCentre()
  const map = useWorkflowStore((s) => s.map)
  return (
    <aside className="w-40 shrink-0 bg-gray-800 border-r border-gray-700 p-3 space-y-2" aria-label="Node palette">
      <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Add</h2>
      {choicesFor(map).map((item) => (
        <div key={item.type} className="relative">
          <button
            type="button"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(PALETTE_DRAG_TYPE, item.type)
              e.dataTransfer.effectAllowed = 'copy'
            }}
            onClick={() => addAtCentre(item.type)}
            className={`w-full text-left rounded border-2 bg-gray-900 px-2 py-1.5 cursor-grab hover:bg-gray-700 ${item.type in COLOURS ? COLOURS[item.type as keyof typeof COLOURS] : WAY_OUT_COLOUR}`}
          >
            <div className="text-sm font-medium">{item.label}</div>
            <div className="text-xs text-gray-400">{item.hint}</div>
          </button>
          <Tip text={item.type in TIP_OF ? TIP_OF[item.type as keyof typeof TIP_OF] : TIPS.wayOut} className="absolute right-1.5 top-1.5" />
        </div>
      ))}
      <p className="pt-2 text-xs text-gray-500">
        Connect a node’s right-hand dots to the next node. Drag either end of a line to move it. Select a node or line and press Delete to remove it, or right-click a line. Right-click a box for its properties, or a step to see who’s working it{map.within === undefined && ' or turn it into a sub-process'}.
      </p>
    </aside>
  )
}
