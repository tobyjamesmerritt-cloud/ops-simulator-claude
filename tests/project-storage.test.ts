/** SIM-105 and SIM-127, REQ-062: choosing where a project file goes, and saving there again. */
import { describe, expect, it } from 'vitest'
import {
  openWithPicker, saveToPlace, saveWithPicker, type FileHandle, type SaveFilePicker,
} from '../src/project/storage'

const FILE = { name: 'Auto claims', text: '{"version":2}' }

/** A stand-in for a file on disk. As in the browser, its content changes only on close. */
function fakeFile(name: string, content = '', failWith?: Error) {
  const disk = { content }
  const handle: FileHandle = {
    name,
    getFile: async () => ({ text: async () => disk.content }),
    createWritable: async () => {
      let pending = ''
      return {
        write: async (text) => {
          if (failWith) throw failWith
          pending += text
        },
        close: async () => { disk.content = pending },
      }
    },
  }
  return { disk, handle }
}

const cancel = () => Promise.reject(new DOMException('cancelled', 'AbortError'))

describe('Save as, with the save dialog', () => {
  it('suggests the project name and writes the whole file', async () => {
    const { disk, handle } = fakeFile('Auto claims.project.json')
    let suggested = ''
    const place = await saveWithPicker(async (o) => { suggested = o.suggestedName; return handle }, FILE, null)
    expect(suggested).toBe('Auto claims.project.json')
    expect(disk.content).toBe(FILE.text)
    expect(place).toMatchObject({ label: 'Auto claims.project.json' })
  })

  it('starts in the folder of the current file', async () => {
    const first = fakeFile('first.json')
    const starts: unknown[] = []
    const picker: SaveFilePicker = async (o) => { starts.push(o.startIn); return first.handle }
    const place = await saveWithPicker(picker, FILE, null)
    if (place === 'cancelled') throw new Error('not cancelled')
    await saveWithPicker(picker, FILE, place)
    expect(starts).toEqual([undefined, first.handle])
  })

  it('treats Cancel as a choice, not an error', async () => {
    await expect(saveWithPicker(cancel, FILE, null)).resolves.toBe('cancelled')
  })

  it('reports a failed write, so the user never thinks it was saved', async () => {
    const { disk, handle } = fakeFile('a.json', 'old', new Error('disk full'))
    await expect(saveWithPicker(async () => handle, FILE, null)).rejects.toThrow('disk full')
    expect(disk.content).toBe('old')
  })

  it('reports a dialog that could not open', async () => {
    const blocked: SaveFilePicker = () => Promise.reject(new DOMException('blocked', 'SecurityError'))
    await expect(saveWithPicker(blocked, FILE, null)).rejects.toThrow('blocked')
  })
})

describe('Save, to the same file again (SIM-127)', () => {
  it('writes over the file chosen before', async () => {
    const { disk, handle } = fakeFile('a.json')
    const place = await saveWithPicker(async () => handle, FILE, null)
    if (place === 'cancelled') throw new Error('not cancelled')
    await saveToPlace({ ...FILE, text: 'second' }, place)
    expect(disk.content).toBe('second')
  })

  it('writes back to the file that was opened', async () => {
    const { disk, handle } = fakeFile('Triage.project.json', 'before')
    const opened = await openWithPicker(async () => [handle])
    expect(opened?.file).toEqual({ name: 'Triage', text: 'before' })
    await saveToPlace({ ...FILE, text: 'after' }, opened!.place!)
    expect(disk.content).toBe('after')
  })

  it('opens nothing on Cancel', async () => {
    await expect(openWithPicker(cancel)).resolves.toBeNull()
  })

  it.each([
    ['NotFoundError', 'no longer where it was'],
    ['NotAllowedError', 'not allowed'],
  ])('points to Save as when the file cannot be written (%s)', async (name, words) => {
    const { handle } = fakeFile('gone.json')
    const opened = await openWithPicker(async () => [handle])
    handle.createWritable = () => Promise.reject(new DOMException('no', name))
    const failure = expect(saveToPlace(FILE, opened!.place!)).rejects
    await failure.toThrow(words)
    await expect(saveToPlace(FILE, opened!.place!)).rejects.toThrow('Save as')
  })
})
