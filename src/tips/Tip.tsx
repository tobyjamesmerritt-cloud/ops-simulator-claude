import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTipsStore } from './tips-setting'

const WIDTH = 240
/** A tip that explains a list of choices is wider, and opens beside its side panel, so that the box it explains stays in view. */
const LIST_WIDTH = 340
const MARGIN = 8
/** Below this much room, the tip opens above its icon instead. */
const ROOM_BELOW = 140

/**
 * A small "i" that explains the thing beside it, on hover or keyboard focus. Drawn at the
 * top of the page, so a scrolling panel never cuts it off. Keep it outside a <label>, or
 * its words become part of that box's name for screen readers.
 */
export default function Tip({ text, choices, className = '' }: {
  text: string
  /** Each choice of the box beside the tip, explained under the text. */
  choices?: readonly { label: string; text: string }[]
  className?: string
}) {
  const on = useTipsStore((s) => s.on)
  const [at, setAt] = useState<DOMRect | null>(null)
  const [panelLeft, setPanelLeft] = useState(0)
  const id = useId()
  if (!on) return null

  const show = ({ currentTarget: icon }: { currentTarget: Element }): void => {
    setAt(icon.getBoundingClientRect())
    setPanelLeft((icon.closest('aside') ?? icon).getBoundingClientRect().left)
  }
  const hide = (): void => setAt(null)
  // A long tip is moved up as far as it needs to stay on the screen.
  const keepOnScreen = (el: HTMLElement | null): void => {
    if (el && at) el.style.top = `${Math.max(MARGIN, Math.min(at.top, window.innerHeight - el.offsetHeight - MARGIN))}px`
  }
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
          ref={choices && keepOnScreen}
          role="tooltip"
          className="pointer-events-none fixed z-50 rounded border border-gray-600 bg-gray-800 px-3 py-2 text-xs font-normal normal-case leading-snug tracking-normal text-ink shadow-lg"
          style={choices ? { width: LIST_WIDTH, left: Math.max(MARGIN, panelLeft - LIST_WIDTH - MARGIN) } : {
            width: WIDTH,
            left: Math.max(MARGIN, Math.min(at.right - WIDTH, window.innerWidth - WIDTH - MARGIN)),
            ...(window.innerHeight - at.bottom < ROOM_BELOW
              ? { bottom: window.innerHeight - at.top + 6 }
              : { top: at.bottom + 6 }),
          }}
        >
          {text}
          {choices?.map((c) => (
            <span key={c.label} className="mt-1.5 block"><strong className="font-semibold">{c.label}:</strong> {c.text}</span>
          ))}
        </span>,
        document.body,
      )}
    </span>
  )
}
