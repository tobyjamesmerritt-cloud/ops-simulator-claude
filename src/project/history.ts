/**
 * Undo and redo (REQ-017, SIM-51). Every edit keeps the project as it was before and after.
 * Edits never change a project in place, so versions share everything that did not change
 * and a long history stays small. There is no limit on the number of edits kept.
 *
 * The history lives as long as the project is open; it is not saved in the project file.
 */
import type { Project } from './project'

/** What the code making an edit says about it. */
export interface EditNote {
  /** Short, in the words on screen, e.g. "Add step “New step”". */
  description: string
  /**
   * The box being typed in, or the thing being nudged with the arrow keys. Edits in a row
   * with the same name count as one, until `endTyping`. Leave out for a one-off edit.
   */
  box?: string
  /** The map it was made on: a sub-process box, or null for the main map. Leave out for an edit made on another screen. */
  map?: string | null
}

export interface Edit {
  description: string
  /** When it was made (ISO 8601). For typing, when the last key was pressed. */
  at: string
  before: Project
  after: Project
  /** Where it was made, so that undo and redo can show it. See `EditNote`. */
  map?: string | null
}

export interface History {
  /** Edits that can be undone, oldest first. */
  done: readonly Edit[]
  /** Edits that can be redone; the last one is redone first. */
  undone: readonly Edit[]
  /** The box whose next change joins the last edit, or null. */
  openBox: string | null
}

export const EMPTY_HISTORY: History = { done: [], undone: [], openBox: null }

/** Records an edit. One that changes nothing is not recorded and leaves redo available. */
export function record(history: History, before: Project, after: Project, note: EditNote, at: string): History {
  if (sameValue(before, after)) return history
  const last = history.done[history.done.length - 1]
  const joins = note.box !== undefined && note.box === history.openBox && last !== undefined
  const start = joins ? last.before : before
  const earlier = joins ? history.done.slice(0, -1) : history.done
  // Typed back to what it was: there is nothing left to undo.
  if (joins && sameValue(start, after)) return { done: earlier, undone: [], openBox: null }
  const edit: Edit = { description: note.description, at, before: start, after, ...(note.map !== undefined && { map: note.map }) }
  return { done: [...earlier, edit], undone: [], openBox: note.box ?? null }
}

/** The next change starts a new edit, even in the same box. */
export function endTyping(history: History): History {
  return history.openBox === null ? history : { ...history, openBox: null }
}

/** Moves the last edit to the redo side. Null when there is nothing to undo. */
export function undo(history: History): { history: History; edit: Edit } | null {
  const edit = history.done[history.done.length - 1]
  if (!edit) return null
  return { edit, history: { done: history.done.slice(0, -1), undone: [...history.undone, edit], openBox: null } }
}

/** Puts back the last edit undone. Null when there is nothing to redo. */
export function redo(history: History): { history: History; edit: Edit } | null {
  const edit = history.undone[history.undone.length - 1]
  if (!edit) return null
  return { edit, history: { done: [...history.done, edit], undone: history.undone.slice(0, -1), openBox: null } }
}

/** Whether two plain data values are the same. An empty number box holds NaN, which equals itself here. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length
    && keys.every((k) => k in b && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** Which way a key press asks to go: Ctrl+Z back, Ctrl+Y or Ctrl+Shift+Z forward. Cmd on a Mac. */
export function undoKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null
  const key = e.key.toLowerCase()
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo'
  return key === 'y' && !e.shiftKey ? 'redo' : null
}
