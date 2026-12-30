/**
 * Stages and swimlanes on the map (REQ-036, REQ-082): the two bars that lines are pulled
 * out of, the lines, and the names. As with the rulers in a drawing program, up-and-down
 * lines come out of the left bar and side-to-side lines come down from the top bar.
 */
import { useEffect, useRef, useState } from 'react'
import { useStore, ViewportPortal } from '@xyflow/react'
import type { Band } from '../project/project'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import { BAND_WORDS, type BandKind } from './bands'

/** How wide an area takes the press, in pixels. The line itself is much thinner. */
const GRAB = 12
/** How far an arrow key moves a line, in map units. */
const NUDGE = 10
/** A band with less than this in view, in pixels, does not show its name. */
const MIN_NAME_ROOM = 28
/** Room for the stage names above the first swimlane's name. */
const STAGE_NAME_HEIGHT = 30

type Press = { clientX: number; clientY: number; button: number }

export function BandBar({ kind, onPress, onAdd }: { kind: BandKind; onPress: (press: Press) => void; onAdd: (event: { detail: number }) => void }) {
  const upright = kind === 'stages'
  return (
    <div className={`relative flex min-h-0 min-w-0 items-center border-gray-600 bg-gray-700 ${upright ? 'flex-col border-r pb-1' : 'border-b pr-1'}`}>
      <button
        type="button"
        onPointerDown={onPress}
        onClick={onAdd}
        aria-label={`Add a ${BAND_WORDS[kind].one} line`}
        className={`flex min-h-0 min-w-0 flex-1 touch-none select-none items-center justify-center overflow-hidden whitespace-nowrap text-[11px] text-gray-400 hover:bg-gray-600 hover:text-ink ${
          upright ? 'w-full cursor-col-resize' : 'h-full cursor-row-resize'
        }`}
      >
        <span style={upright ? { writingMode: 'vertical-rl', transform: 'rotate(180deg)' } : undefined}>
          {upright ? 'Stages: pull a line out' : 'Swimlanes: pull a line down'}
        </span>
      </button>
      <Tip text={upright ? TIPS.stages : TIPS.swimlanes} className="shrink-0" />
    </div>
  )
}

interface LinesProps {
  kind: BandKind
  bands: readonly Band[]
  editable: boolean
  onPress: (id: string, press: Press) => void
  onNudge: (band: Band, by: number) => void
  onRemove: (id: string) => void
  onMenu: (id: string, x: number, y: number) => void
}

/** The lines, drawn behind the steps so that a step on a line can still be clicked. */
export function BandLines({ kind, bands, editable, onPress, onNudge, onRemove, onMenu }: LinesProps) {
  const [x, y, zoom] = useStore((s) => s.transform)
  const width = useStore((s) => s.width)
  const height = useStore((s) => s.height)
  const upright = kind === 'stages'

  // A press elsewhere lets go of the line, so that Delete then acts on what was pressed.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const line = document.activeElement
      if (line instanceof HTMLElement && line.dataset.bandLine !== undefined && !line.contains(event.target as globalThis.Node)) line.blur()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [])

  return (
    <ViewportPortal>
      {bands.map((band) => {
        if (band.from === undefined) return null
        const grab = GRAB / zoom
        // Only as long as the view, and the same thickness at every zoom.
        const box = upright
          ? { left: band.from - grab / 2, top: -y / zoom, width: grab, height: height / zoom }
          : { left: -x / zoom, top: band.from - grab / 2, width: width / zoom, height: grab }
        return (
          <div
            key={band.id}
            data-band-line={band.id}
            role="separator"
            aria-orientation={upright ? 'vertical' : 'horizontal'}
            aria-label={`Line where ${BAND_WORDS[kind].one} “${band.name}” starts`}
            aria-valuenow={band.from}
            tabIndex={editable ? 0 : undefined}
            onPointerDown={(event) => {
              if (!editable) return
              event.currentTarget.focus()
              onPress(band.id, event)
            }}
            onMouseDown={(event) => event.preventDefault()}
            onContextMenu={(event) => {
              if (!editable) return
              event.preventDefault()
              onMenu(band.id, event.clientX, event.clientY)
            }}
            onKeyDown={(event) => {
              const by = { [upright ? 'ArrowLeft' : 'ArrowUp']: -NUDGE, [upright ? 'ArrowRight' : 'ArrowDown']: NUDGE }[event.key]
              if (by !== undefined) onNudge(band, by)
              else if (event.key === 'Delete' || event.key === 'Backspace') onRemove(band.id)
              else return
              // The map listens for the same keys, for the selected step.
              event.preventDefault()
              event.stopPropagation()
            }}
            className={`group nopan nodrag absolute flex touch-none items-center justify-center focus:outline-none ${
              editable ? `pointer-events-auto ${upright ? 'cursor-col-resize' : 'cursor-row-resize'}` : 'pointer-events-none'
            }`}
            style={{ ...box, zIndex: -1 }}
          >
            <div
              // Dashed, so that it does not look like a connection.
              className="border-dashed border-gray-500 group-hover:border-blue-400 group-focus:border-blue-400"
              style={upright ? { borderLeftWidth: 2 / zoom, height: '100%' } : { borderTopWidth: 2 / zoom, width: '100%' }}
            />
          </div>
        )
      })}
    </ViewportPortal>
  )
}

interface NamesProps {
  kind: BandKind
  bands: readonly Band[]
  editable: boolean
  /** The band whose name is being typed. */
  editing: string | null
  onEdit: (id: string | null) => void
  onRename: (id: string, name: string) => void
  /** Stage names are showing too, so the first swimlane's name moves down. */
  belowStages?: boolean
}

/** Names stay at the edge of the view while the map moves: stages at the top, swimlanes at the right. */
export function BandNames({ kind, bands, editable, editing, onEdit, onRename, belowStages = false }: NamesProps) {
  const [x, y, zoom] = useStore((s) => s.transform)
  const width = useStore((s) => s.width)
  const height = useStore((s) => s.height)
  const upright = kind === 'stages'
  const toScreen = (at: number): number => at * zoom + (upright ? x : y)

  return (
    <>
      {bands.map((band, i) => {
        const next = bands[i + 1]?.from
        const start = Math.max(band.from === undefined ? 0 : toScreen(band.from), belowStages ? STAGE_NAME_HEIGHT : 0)
        const end = Math.min(next === undefined ? Infinity : toScreen(next), upright ? width : height)
        if (end - start < MIN_NAME_ROOM) return null
        const place = upright ? { left: start + 6, top: 6, maxWidth: end - start - 12 } : { right: 6, top: start + 4, maxWidth: 200 }
        return (
          <div key={band.id} className="absolute flex" style={place}>
            {editing === band.id ? (
              <NameBox
                label={`${BAND_WORDS[kind].newName} name`}
                name={band.name}
                onDone={(name) => {
                  onEdit(null)
                  if (name !== null) onRename(band.id, name)
                }}
              />
            ) : (
              <button
                type="button"
                disabled={!editable}
                onClick={() => onEdit(band.id)}
                title={editable ? 'Click to change the name' : band.name}
                className="pointer-events-auto min-w-0 truncate rounded border border-gray-600 bg-gray-800 px-2 py-0.5 text-xs font-semibold text-ink enabled:hover:border-blue-400"
              >
                {band.name}
              </button>
            )}
          </div>
        )
      })}
    </>
  )
}

/** Enter or leaving the box keeps the name. Escape does not. */
function NameBox({ label, name, onDone }: { label: string; name: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(name)
  const box = useRef<HTMLInputElement>(null)
  /** Closing the box also makes it lose focus, which must not count a second time. */
  const closed = useRef(false)
  useEffect(() => box.current?.select(), [])
  const done = (result: string | null): void => {
    if (closed.current) return
    closed.current = true
    onDone(result)
  }
  return (
    <input
      ref={box}
      autoFocus
      aria-label={label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => done(text)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done(text)
        if (e.key === 'Escape') done(null)
      }}
      className="pointer-events-auto w-36 min-w-0 rounded border border-blue-500 bg-gray-900 px-2 py-0.5 text-xs font-semibold text-ink focus:outline-none"
    />
  )
}
