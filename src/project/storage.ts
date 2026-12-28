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

/** Files on the user's computer: a file picker to open, a download to save. */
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

  save: async ({ name, text }) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = toFileName(name)
    a.click()
    URL.revokeObjectURL(url)
  },
}
