import type { EventLogEntry } from '../types'
import type { NodeState } from '../simulation/tick'

interface CsvRow {
  tick: number
  node_id: string
  node_type: string
  tokens_in: number
  tokens_processed: number
  tokens_pending: number
  tokens_igo: number
  tokens_nigo: number
  tokens_escalated: number
  fail_state: boolean
}

const CSV_HEADERS: (keyof CsvRow)[] = [
  'tick', 'node_id', 'node_type', 'tokens_in', 'tokens_processed',
  'tokens_pending', 'tokens_igo', 'tokens_nigo', 'tokens_escalated', 'fail_state',
]

export function buildCsvRows(
  jsonl: string,
  nodeTypes: Record<string, string>,
  nodeStatesByTick: Record<number, Record<string, NodeState>>,
): CsvRow[] {
  const byKey = new Map<string, EventLogEntry[]>()
  for (const line of jsonl.split('\n').filter(Boolean)) {
    const entry = JSON.parse(line) as EventLogEntry
    const key = `${entry.tick}:${entry.nodeId}`
    const bucket = byKey.get(key) ?? []
    bucket.push(entry)
    byKey.set(key, bucket)
  }

  const rows: CsvRow[] = []
  for (const [key, entries] of byKey) {
    const colonIdx = key.indexOf(':')
    const tick = Number(key.slice(0, colonIdx))
    const nodeId = key.slice(colonIdx + 1)
    const state = nodeStatesByTick[tick]?.[nodeId] ?? { queueDepth: 0, failState: false }

    rows.push({
      tick,
      node_id: nodeId,
      node_type: nodeTypes[nodeId] ?? 'unknown',
      tokens_in: entries.filter((e) => e.event === 'created').length,
      tokens_processed: entries.filter((e) => e.event === 'processed' || e.event === 'completed').length,
      tokens_pending: state.queueDepth,
      tokens_igo: entries.filter((e) => e.event === 'routed' && e.tokenId.includes('-igo-')).length,
      tokens_nigo: entries.filter((e) => e.event === 'routed' && e.tokenId.includes('-nigo-')).length,
      tokens_escalated: entries.filter((e) => e.event === 'routed' && e.tokenId.includes('-escalate-')).length,
      fail_state: state.failState,
    })
  }

  return rows.sort((a, b) => a.tick - b.tick || a.node_id.localeCompare(b.node_id))
}

export function rowsToCsv(rows: CsvRow[]): string {
  const header = CSV_HEADERS.join(',')
  const body = rows.map((row) => CSV_HEADERS.map((h) => String(row[h])).join(',')).join('\n')
  return `${header}\n${body}`
}

export function downloadCsv(rows: CsvRow[], filename = 'ops-results.csv'): void {
  const csv = rowsToCsv(rows)
  const blob = new Blob([csv], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
