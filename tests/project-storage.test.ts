/** SIM-105, REQ-062: Save lets the user choose where the project file goes. */
import { describe, expect, it } from 'vitest'
import { saveWithPicker, type SaveFilePicker } from '../src/project/storage'

const FILE = { name: 'Auto claims', text: '{"version":2}' }

/** A stand-in for the browser's dialog that records what was written. */
function fakeDialog(write?: () => Promise<void>) {
  const seen = { suggestedName: '', written: '', closed: false }
  const picker: SaveFilePicker = async (options) => {
    seen.suggestedName = options.suggestedName
    return {
      createWritable: async () => ({
        write: write ?? (async (text) => { seen.written += text }),
        close: async () => { seen.closed = true },
      }),
    }
  }
  return { seen, picker }
}

describe('saving with the save dialog (SIM-105)', () => {
  it('suggests the project name and writes the whole file', async () => {
    const { seen, picker } = fakeDialog()
    await saveWithPicker(picker, FILE)
    expect(seen).toEqual({ suggestedName: 'Auto claims.project.json', written: FILE.text, closed: true })
  })

  it('treats Cancel as a choice, not an error', async () => {
    const cancel: SaveFilePicker = () => Promise.reject(new DOMException('cancelled', 'AbortError'))
    await expect(saveWithPicker(cancel, FILE)).resolves.toBeUndefined()
  })

  it('reports a failed write, so the user never thinks it was saved', async () => {
    const { seen, picker } = fakeDialog(() => Promise.reject(new Error('disk full')))
    await expect(saveWithPicker(picker, FILE)).rejects.toThrow('disk full')
    expect(seen.closed).toBe(false)
  })

  it('reports a dialog that could not open', async () => {
    const blocked: SaveFilePicker = () => Promise.reject(new DOMException('blocked', 'SecurityError'))
    await expect(saveWithPicker(blocked, FILE)).rejects.toThrow('blocked')
  })
})
