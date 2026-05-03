import type { Workflow } from '../types'

export function serializeWorkflow(workflow: Workflow): string {
  return JSON.stringify(workflow, null, 2)
}

export function deserializeWorkflow(json: string): Workflow {
  const parsed = JSON.parse(json) as unknown
  assertWorkflow(parsed)
  return parsed
}

function assertWorkflow(value: unknown): asserts value is Workflow {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid workflow: not an object')
  const w = value as Record<string, unknown>
  if (typeof w['version'] !== 'string') throw new Error('Invalid workflow: missing version')
  if (!Array.isArray(w['nodes'])) throw new Error('Invalid workflow: nodes must be an array')
  if (!Array.isArray(w['connections'])) throw new Error('Invalid workflow: connections must be an array')
  if (typeof w['settings'] !== 'object' || w['settings'] === null) throw new Error('Invalid workflow: missing settings')
}

export function downloadWorkflow(workflow: Workflow, filename = 'workflow.json'): void {
  const blob = new Blob([serializeWorkflow(workflow)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export function uploadWorkflow(): Promise<Workflow> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) { reject(new Error('No file selected')); return }
      const reader = new FileReader()
      reader.onload = () => {
        try { resolve(deserializeWorkflow(reader.result as string)) }
        catch (e) { reject(e) }
      }
      reader.readAsText(file)
    }
    input.click()
  })
}
