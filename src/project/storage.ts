/**
 * Where project files are kept (REQ-062). The app only talks to `ProjectStorage`, so a
 * cloud option can be added later (REQ-023) by writing another one. A storage moves text; it knows
 * nothing about what a project is.
 */
export interface StoredFile {
  /** File name without its ending, e.g. "Auto claims". */
  name: string
  text: string
}

/**
 * Where a project was opened from or saved to, so that Save can write there again. Only the
 * storage that made one knows what is inside.
 */
export interface SavedPlace {
  /** What to call it on screen, e.g. "Auto claims.project.json". */
  readonly label: string
}

export interface ProjectStorage {
  /** Whether saving can write to the same place again. If not, every save is a new file. */
  canSaveAgain(): boolean
  /** Lets the user pick a file. Resolves to null when they pick none. */
  open(): Promise<{ file: StoredFile; place: SavedPlace | null } | null>
  /** Writes over what is at a place that `open` or `saveAs` gave. */
  save(file: StoredFile, place: SavedPlace): Promise<void>
  /**
   * Lets the user choose where to save, starting from the current place if there is one.
   * Resolves to `cancelled` without saving when they cancel. The place is null when the
   * storage cannot save there again.
   */
  saveAs(file: StoredFile, current: SavedPlace | null): Promise<SavedPlace | null | 'cancelled'>
}

export const PROJECT_FILE_ENDING = '.project.json'

/** A file name that Windows, macOS and Linux all accept. */
export function toFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[\s.]+|[\s.]+$/g, '')
  return (safe || 'project') + PROJECT_FILE_ENDING
}

export function fromFileName(fileName: string): string {
  return fileName.replace(/(\.project|\.workflow)?\.json$/i, '') || fileName
}

/** The parts of the browser's file dialogs used here. TypeScript does not ship types for them. */
export interface FileHandle {
  readonly name: string
  getFile(): Promise<{ text(): Promise<string> }>
  createWritable(): Promise<{ write(text: string): Promise<void>; close(): Promise<void> }>
}

interface PickerOptions {
  id: string
  types: { description: string; accept: Record<string, string[]> }[]
}
export type OpenFilePicker = (options: PickerOptions) => Promise<FileHandle[]>
export type SaveFilePicker = (
  options: PickerOptions & { suggestedName: string; startIn?: FileHandle },
) => Promise<FileHandle>

const PICKER_OPTIONS: PickerOptions = {
  // The browser starts a dialog in the folder last used with this id, also after a restart.
  // It keeps that per web address, port included.
  id: 'ops-simulator-project',
  types: [{ description: 'Ops Simulator project', accept: { 'application/json': ['.json'] } }],
}

class FilePlace implements SavedPlace {
  constructor(readonly handle: FileHandle) {}
  get label(): string { return this.handle.name }
}

/** Null when the user cancels the dialog. */
async function unlessCancelled<T>(dialog: Promise<T>): Promise<T | null> {
  try {
    return await dialog
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return null
    throw e
  }
}

export async function openWithPicker(showPicker: OpenFilePicker): ReturnType<ProjectStorage['open']> {
  const handles = await unlessCancelled(showPicker(PICKER_OPTIONS))
  if (!handles?.[0]) return null
  const text = await (await handles[0].getFile()).text()
  return { file: { name: fromFileName(handles[0].name), text }, place: new FilePlace(handles[0]) }
}

export async function saveWithPicker(
  showPicker: SaveFilePicker, { name, text }: StoredFile, current: SavedPlace | null,
): Promise<SavedPlace | 'cancelled'> {
  const handle = await unlessCancelled(showPicker({
    ...PICKER_OPTIONS,
    suggestedName: toFileName(name),
    ...(current instanceof FilePlace && { startIn: current.handle }),
  }))
  if (!handle) return 'cancelled'
  await write(handle, text)
  return new FilePlace(handle)
}

/** Writes over the file. After Open, the browser first asks the user to allow this, once per file. */
export async function saveToPlace({ text }: StoredFile, place: SavedPlace): Promise<void> {
  if (!(place instanceof FilePlace)) throw new Error('this place is not a file')
  try {
    await write(place.handle, text)
  } catch (e) {
    const name = e instanceof DOMException ? e.name : ''
    if (name === 'NotFoundError') {
      throw new Error(`“${place.label}” is no longer where it was. Pick a new place with Save as.`)
    }
    if (name === 'NotAllowedError') {
      throw new Error(`the browser was not allowed to change “${place.label}”. Save again and allow it, or pick a new place with Save as.`)
    }
    throw e
  }
}

/** The browser swaps the new text in on close, so a failed write leaves the old file whole. */
async function write(handle: FileHandle, text: string): Promise<void> {
  const file = await handle.createWritable()
  await file.write(text)
  await file.close()
}

function saveAsDownload({ name, text }: StoredFile): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = toFileName(name)
  a.click()
  URL.revokeObjectURL(url)
}

function openWithInput(): ReturnType<ProjectStorage['open']> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.addEventListener('cancel', () => resolve(null))
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) { resolve(null); return }
      file.text().then(
        (text) => resolve({ file: { name: fromFileName(file.name), text }, place: null }),
        () => reject(new Error('the browser could not read it')),
      )
    })
    input.click()
  })
}

const pickers = () => window as { showOpenFilePicker?: OpenFilePicker; showSaveFilePicker?: SaveFilePicker }

/**
 * Files on the user's computer. Chrome and Edge can write back to a file the user picked.
 * Firefox and Safari do not let web pages do that, so there each save goes to the downloads folder.
 */
export const localFileStorage: ProjectStorage = {
  canSaveAgain: () => pickers().showSaveFilePicker !== undefined,

  open: () => {
    const { showOpenFilePicker } = pickers()
    return showOpenFilePicker ? openWithPicker(showOpenFilePicker.bind(window)) : openWithInput()
  },

  save: saveToPlace,

  saveAs: async (file, current) => {
    const { showSaveFilePicker } = pickers()
    if (showSaveFilePicker) return saveWithPicker(showSaveFilePicker.bind(window), file, current)
    saveAsDownload(file)
    return null
  },
}
