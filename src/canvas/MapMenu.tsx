import { useEffect, useRef } from 'react'

interface MapMenuItem {
  label: string
  /** It deletes something, so it shows in red. */
  deletes?: boolean
  onChoose: () => void
}

interface MapMenuProps {
  /** Where to open, in pixels from the top left of the browser window. */
  x: number
  y: number
  /** What was right-clicked, for screen readers. */
  about: string
  items: readonly MapMenuItem[]
  onClose: () => void
}

const MENU_WIDTH = 200
const ITEM_HEIGHT = 28
const MENU_PADDING = 12

/** The right-click menu for a box or a line on the map. A choice, Escape, or a press anywhere else closes it. */
export default function MapMenu({ x, y, about, items, onClose }: MapMenuProps) {
  const menu = useRef<HTMLDivElement>(null)

  useEffect(() => menu.current?.querySelector('button')?.focus(), [x, y])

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
      aria-label={about}
      className="fixed z-50 rounded border border-gray-600 bg-gray-800 p-1 shadow-lg"
      style={{
        width: MENU_WIDTH,
        left: Math.min(x, window.innerWidth - MENU_WIDTH),
        top: Math.min(y, window.innerHeight - items.length * ITEM_HEIGHT - MENU_PADDING),
      }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const by = { ArrowDown: 1, ArrowUp: -1 }[event.key]
        if (by === undefined) return
        event.preventDefault()
        const buttons = [...event.currentTarget.querySelectorAll('button')]
        const at = buttons.findIndex((b) => b === document.activeElement)
        buttons[(at + by + buttons.length) % buttons.length].focus()
      }}
    >
      {items.map(({ label, deletes, onChoose }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          onClick={() => {
            onChoose()
            onClose()
          }}
          className={`w-full rounded px-2 py-1 text-left text-sm hover:bg-gray-700 ${deletes ? 'text-red-400' : 'text-ink'}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
