import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTipsStore } from './tips-setting'

const WIDTH = 240
const MARGIN = 8
/** Below this much room, the tip opens above its icon instead. */
const ROOM_BELOW = 140

/**
 * A small "i" that explains the thing beside it, on hover or keyboard focus. Drawn at the
 * top of the page, so a scrolling panel never cuts it off. Keep it outside a <label>, or
 * its words become part of that box's name for screen readers.
 */
export default function Tip({ text, className = '' }: { text: string; className?: string }) {
  const on = useTipsStore((s) => s.on)
  const [at, setAt] = useState<DOMRect | null>(null)
  const id = useId()
  if (!on) return null

  const show = (event: { currentTarget: Element }): void => setAt(event.currentTarget.getBoundingClientRect())
  const hide = (): void => setAt(null)
  return (
    <span
      tabIndex={0}
      role="img"
      aria-label="Tip"
      aria-describedby={at ? id : undefined}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={(e) => { if (e.key === 'Escape') hide() }}
      className={`inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-gray-500 text-[10px] font-semibold leading-none text-gray-500 hover:border-blue-400 hover:text-blue-400 focus:border-blue-400 focus:text-blue-400 focus:outline-none ${className}`}
    >
      i
      {at && createPortal(
        <span
          id={id}
          role="tooltip"
          className="pointer-events-none fixed z-50 rounded border border-gray-600 bg-gray-800 px-3 py-2 text-xs font-normal normal-case leading-snug tracking-normal text-ink shadow-lg"
          style={{
            width: WIDTH,
            left: Math.max(MARGIN, Math.min(at.right - WIDTH, window.innerWidth - WIDTH - MARGIN)),
            ...(window.innerHeight - at.bottom < ROOM_BELOW
              ? { bottom: window.innerHeight - at.top + 6 }
              : { top: at.bottom + 6 }),
          }}
        >
          {text}
        </span>,
        document.body,
      )}
    </span>
  )
}
