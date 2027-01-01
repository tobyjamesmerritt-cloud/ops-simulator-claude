import { useRef } from 'react'
import { shareFor, useResultsSize } from './results-size'

/** How far one press of an arrow key moves the divider, in pixels. */
const NUDGE = 40

/** The bar between the map and the results. Drag it, or use the arrow keys. Double-click for the usual size. */
export default function ResultsDivider() {
  const share = useResultsSize((s) => s.share)
  const setShare = useResultsSize((s) => s.setShare)
  /** Where on the bar it was pressed, so that it does not jump. Null when not dragging. */
  const grip = useRef<number | null>(null)

  /** Puts the top of the bar at this height on the screen. The results fill the rest of the area. */
  const moveTo = (bar: HTMLElement, top: number): void => {
    const area = bar.parentElement!.getBoundingClientRect()
    setShare(shareFor(area.bottom - top - bar.offsetHeight, area.height))
  }

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Size of the results"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round((share ?? 0.55) * 100)}
      aria-valuetext={share === null ? 'Usual size' : `${Math.round(share * 100)}% of the height`}
      title="Drag up to see more of the results, or down to see more of the map. Double-click for the usual size."
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        grip.current = event.clientY - event.currentTarget.getBoundingClientRect().top
      }}
      onPointerMove={(event) => {
        if (grip.current !== null) moveTo(event.currentTarget, event.clientY - grip.current)
      }}
      onLostPointerCapture={() => { grip.current = null }}
      onDoubleClick={() => setShare(null)}
      onKeyDown={(event) => {
        const by = { ArrowUp: -NUDGE, ArrowDown: NUDGE }[event.key]
        if (by === undefined) return
        // The map listens for the same keys, for the selected step.
        event.preventDefault()
        event.stopPropagation()
        moveTo(event.currentTarget, event.currentTarget.getBoundingClientRect().top + by)
      }}
      className="group flex h-3 shrink-0 cursor-row-resize touch-none select-none items-center justify-center border-t border-gray-600 bg-gray-700 hover:bg-blue-600 focus-visible:bg-blue-600 focus-visible:outline-none"
    >
      <div className="h-1 w-12 rounded bg-gray-500 group-hover:bg-white group-focus-visible:bg-white" />
    </div>
  )
}
