import { useEffect } from 'react'
import { useWorkflowStore } from '../store/workflowStore'
import { undoKey } from './history'

const buttonClass = 'px-3 py-1 rounded text-sm bg-gray-700 hover:bg-gray-600 disabled:opacity-50 disabled:hover:bg-gray-700'

/**
 * Undo and redo, as buttons and keys (REQ-017). Off while the map cannot be edited.
 * The line beside them says what was just undone, because it may be out of sight.
 */
export default function UndoButtons({ enabled }: { enabled: boolean }) {
  const { done, undone } = useWorkflowStore((s) => s.history)
  const lastStep = useWorkflowStore((s) => s.lastStep)
  const undo = useWorkflowStore((s) => s.undo)
  const redo = useWorkflowStore((s) => s.redo)
  const endTyping = useWorkflowStore((s) => s.endTyping)
  const toUndo = done[done.length - 1]
  const toRedo = undone[undone.length - 1]

  // Leaving a box ends that edit.
  useEffect(() => {
    window.addEventListener('focusout', endTyping)
    return () => window.removeEventListener('focusout', endTyping)
  }, [endTyping])

  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent): void => {
      const way = undoKey(event)
      if (!way || event.defaultPrevented) return
      // Also inside a text box: the browser's own undo knows nothing about the project.
      event.preventDefault()
      if (way === 'undo') undo()
      else redo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled, undo, redo])

  const title = (name: string, keys: string, description: string | undefined): string => {
    if (!enabled) return `${name} works in Build`
    return description ? `${name}: ${description} (${keys})` : `Nothing to ${name.toLowerCase()} (${keys})`
  }
  return (
    <div className="flex items-center gap-2 min-w-0">
      <button aria-label="Undo" onClick={undo} disabled={!enabled || !toUndo} title={title('Undo', 'Ctrl+Z', toUndo?.description)} className={buttonClass}>
        ↶ Undo
      </button>
      <button aria-label="Redo" onClick={redo} disabled={!enabled || !toRedo} title={title('Redo', 'Ctrl+Y', toRedo?.description)} className={buttonClass}>
        ↷ Redo
      </button>
      <span role="status" title={lastStep ?? undefined} className="truncate text-xs text-gray-400">{lastStep}</span>
    </div>
  )
}
