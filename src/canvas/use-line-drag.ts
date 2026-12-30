import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useReactFlow } from '@xyflow/react'
import type { BandKind, LineDrag } from './bands'

/** A press that moves less than this, in pixels, is a click. */
const DRAG_START = 4

/**
 * Dragging a stage or swimlane line, out of its bar or across the map. `onDrop` runs once,
 * when the line is let go. Escape cancels.
 */
export function useLineDrag(map: RefObject<HTMLElement>, onDrop: (drag: LineDrag) => void) {
  const { screenToFlowPosition } = useReactFlow()
  const [drag, setDrag] = useState<LineDrag | null>(null)
  const stop = useRef<(() => void) | null>(null)
  /** Whether the last press became a drag, so that the click after it can be ignored. */
  const dragged = useRef(false)

  useEffect(() => () => stop.current?.(), [])

  const start = useCallback(
    (kind: BandKind, id: string | null, press: { clientX: number; clientY: number; button: number }): void => {
      if (press.button !== 0) return
      stop.current?.()
      dragged.current = false
      let latest: LineDrag = { kind, id, at: null }

      /** Where the line would go, or null when letting go here removes or cancels it. */
      const lineAt = (x: number, y: number): number | null => {
        const box = map.current?.getBoundingClientRect()
        if (!box) return null
        const overItsBar = kind === 'stages' ? x < box.left : y < box.top
        const outside = x < box.left || x > box.right || y < box.top || y > box.bottom
        // A new line is also cancelled anywhere else off the map.
        if (overItsBar || (id === null && outside)) return null
        const point = screenToFlowPosition({ x: Math.min(x, box.right), y: Math.min(y, box.bottom) })
        return kind === 'stages' ? point.x : point.y
      }
      const finish = (): void => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', finish)
        window.removeEventListener('keydown', onKeyDown, true)
        stop.current = null
        setDrag(null)
      }
      const onMove = (event: PointerEvent): void => {
        if (!dragged.current && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < DRAG_START) return
        dragged.current = true
        latest = { kind, id, at: lineAt(event.clientX, event.clientY) }
        setDrag(latest)
      }
      const onUp = (): void => {
        finish()
        if (dragged.current) onDrop(latest)
      }
      const onKeyDown = (event: KeyboardEvent): void => {
        // Nothing else may edit the map halfway through a drag.
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'Escape') finish()
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', finish)
      window.addEventListener('keydown', onKeyDown, true)
      stop.current = finish
    },
    [map, onDrop, screenToFlowPosition],
  )

  return { drag, start, dragged }
}
