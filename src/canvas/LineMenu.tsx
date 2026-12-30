import { useEffect, useRef } from 'react'

interface LineMenuProps {
  /** Where to open, in pixels from the top left of the browser window. */
  x: number
  y: number
  /** Words on the delete button. */
  label?: string
  onDelete: () => void
  onClose: () => void
}

const MENU_WIDTH = 160
const MENU_HEIGHT = 40

/** The right-click menu for a line. Escape, or a press anywhere else, closes it. */
export default function LineMenu({ x, y, label = 'Delete line', onDelete, onClose }: LineMenuProps) {
  const menu = useRef<HTMLDivElement>(null)
  const item = useRef<HTMLButtonElement>(null)

  useEffect(() => item.current?.focus(), [x, y])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as globalThis.Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    // Capture, because React Flow stops some of these events before they reach the window.
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('wheel', onClose, true)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('wheel', onClose, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  return (
    <div
      ref={menu}
      role="menu"
      aria-label="Line"
      className="fixed z-50 rounded border border-gray-600 bg-gray-800 p-1 shadow-lg"
      style={{
        width: MENU_WIDTH,
        left: Math.min(x, window.innerWidth - MENU_WIDTH),
        top: Math.min(y, window.innerHeight - MENU_HEIGHT),
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        ref={item}
        role="menuitem"
        onClick={onDelete}
        className="w-full rounded px-2 py-1 text-left text-sm text-red-400 hover:bg-gray-700"
      >
        {label}
      </button>
    </div>
  )
}
