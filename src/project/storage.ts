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

export interface ProjectStorage {
  /** Lets the user pick a file. Resolves to null when they pick none. */
  open(): Promise<StoredFile | null>
  /** Lets the user choose where to save. Resolves without saving when they cancel. */
  save(file: StoredFile): Promise<void>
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

/** The part of the browser's save dialog used here. TypeScript does not ship types for it. */
export type SaveFilePicker = (options: {
  id: string
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<{
  createWritable(): Promise<{ write(text: string): Promise<void>; close(): Promise<void> }>
}>

export async function saveWithPicker(showPicker: SaveFilePicker, { name, text }: StoredFile): Promise<void> {
  let handle
  try {
    handle = await showPicker({
      // The browser reopens the dialog in the folder last used with this id.
      id: 'ops-simulator-project',
      suggestedName: toFileName(name),
      types: [{ description: 'Ops Simulator project', accept: { 'application/json': ['.json'] } }],
    })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return
    throw e
  }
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

/**
 * Files on the user's computer. Chrome and Edge show a save dialog. Firefox and Safari do
 * not offer one to web pages, so there the file goes to the downloads folder.
 */
export const localFileStorage: ProjectStorage = {
  open: () =>
    new Promise((resolve, reject) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.json'
      input.addEventListener('cancel', () => resolve(null))
      input.addEventListener('change', () => {
        const file = input.files?.[0]
        if (!file) { resolve(null); return }
        file.text().then(
          (text) => resolve({ name: fromFileName(file.name), text }),
          () => reject(new Error('the browser could not read it')),
        )
      })
      input.click()
    }),

  save: async (file) => {
    const { showSaveFilePicker } = window as { showSaveFilePicker?: SaveFilePicker }
    if (showSaveFilePicker) await saveWithPicker(showSaveFilePicker.bind(window), file)
    else saveAsDownload(file)
  },
}
