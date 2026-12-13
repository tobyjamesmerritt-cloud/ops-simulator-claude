// SIM-15: guards the lint rule that enforces hard constraint 1
// (src/simulation/ is pure TypeScript: no UI, React, DOM or browser storage).
// If someone loosens eslint.config.js by accident, these tests fail.
import { describe, it, expect } from 'vitest'
import { ESLint } from 'eslint'

const eslint = new ESLint() // vitest runs from the repo root, where eslint.config.js lives

async function ruleIdsFor(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath })
  return result.messages.map((m) => m.ruleId ?? 'parse-error')
}

const ENGINE_FILE = 'src/simulation/des/probe.ts'
const UI_FILE = 'src/canvas/probe.ts'

describe('lint: engine boundary (hard constraint 1)', () => {
  it('rejects React and UI-library imports in the engine', async () => {
    for (const mod of ['react', 'react-dom', 'react-dom/client', '@xyflow/react', 'zustand']) {
      const ids = await ruleIdsFor(`import * as m from '${mod}'\nexport const x = m\n`, ENGINE_FILE)
      expect(ids, mod).toContain('no-restricted-imports')
    }
  })

  it('rejects imports of UI code (store, canvas, components) in the engine', async () => {
    for (const mod of ['../../store/workflowStore', '../../canvas/Canvas', '../../nodes/InputNode']) {
      const ids = await ruleIdsFor(`import * as m from '${mod}'\nexport const x = m\n`, ENGINE_FILE)
      expect(ids, mod).toContain('no-restricted-imports')
    }
  })

  it('rejects browser globals and browser storage in the engine', async () => {
    for (const g of ['window', 'document', 'localStorage', 'sessionStorage', 'indexedDB', 'navigator']) {
      const ids = await ruleIdsFor(`export const x = ${g}\n`, ENGINE_FILE)
      expect(ids, g).toContain('no-restricted-globals')
    }
  })

  it('allows engine-internal imports and plain TypeScript in the engine', async () => {
    const code = `import { mulberry32 } from './rng'\nexport const x = [mulberry32, Math.max(1, 2)]\n`
    expect(await ruleIdsFor(code, ENGINE_FILE)).toEqual([])
  })

  it('still allows browser globals in UI code', async () => {
    expect(await ruleIdsFor('export const w = window.innerWidth\n', UI_FILE)).toEqual([])
  })
})
