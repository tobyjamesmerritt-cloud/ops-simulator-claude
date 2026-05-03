import type { Workflow, EventLogEntry } from '../types'
import type { EventLog } from './eventLog'

export interface NodeState {
  queueDepth: number
  failState: boolean
}

export function initialNodeStates(workflow: Workflow): Record<string, NodeState> {
  return Object.fromEntries(
    workflow.nodes.map((n) => [n.id, { queueDepth: 0, failState: false }]),
  )
}

function ratePerTick(demandRatePerHour: number, granularity: 'minute' | 'hour' | 'day'): number {
  switch (granularity) {
    case 'minute': return demandRatePerHour / 60
    case 'hour':   return demandRatePerHour
    case 'day':    return demandRatePerHour * 8
  }
}

export function processTick(
  workflow: Workflow,
  tick: number,
  states: Record<string, NodeState>,
  log: EventLog,
): Record<string, NodeState> {
  const next: Record<string, NodeState> = structuredClone(states)
  const now = Date.now()

  const ensure = (id: string): NodeState => {
    if (!next[id]) next[id] = { queueDepth: 0, failState: false }
    return next[id]
  }

  const emit = (entry: EventLogEntry): void => { log.append(entry) }

  // 1. Input nodes generate tokens into downstream queues
  for (const node of workflow.nodes) {
    if (node.type !== 'input') continue
    const p = node.params as { demandRate?: number } | undefined
    const count = Math.round(ratePerTick(p?.demandRate ?? 0, workflow.settings.granularity))
    for (let i = 0; i < count; i++) {
      emit({ tokenId: `${node.id}-${tick}-${i}`, event: 'created', nodeId: node.id, tick, timestamp: now, queueDepth: 0 })
    }
    for (const conn of workflow.connections) {
      if (conn.fromNode === node.id && conn.fromPort === 'claims') {
        ensure(conn.toNode).queueDepth += count
      }
    }
  }

  // 2. Processor nodes drain queue at capacity and route outputs
  for (const node of workflow.nodes) {
    if (node.type !== 'processor') continue
    const p = node.params as {
      staffCount?: number; ratePerStaff?: number; igoRate?: number
      nigoRate?: number; escalationRate?: number; failThreshold?: number
    } | undefined
    const staffCount = p?.staffCount ?? 1
    const ratePerStaff = p?.ratePerStaff ?? 8
    const igoRate = p?.igoRate ?? 0.85
    const nigoRate = p?.nigoRate ?? 0.10
    const failThreshold = p?.failThreshold ?? 10

    const state = ensure(node.id)
    const capacity = Math.floor(staffCount * ratePerStaff)
    const processable = Math.min(state.queueDepth, capacity)
    state.queueDepth -= processable
    state.failState = state.queueDepth >= failThreshold * ratePerStaff

    const igoOut = Math.round(processable * igoRate)
    const nigoOut = Math.round(processable * nigoRate)
    const escOut = processable - igoOut - nigoOut

    for (let i = 0; i < processable; i++) {
      emit({ tokenId: `${node.id}-proc-${tick}-${i}`, event: 'processed', nodeId: node.id, tick, timestamp: now, queueDepth: state.queueDepth })
    }

    const route = (count: number, port: 'igo' | 'nigo' | 'escalate'): void => {
      const conn = workflow.connections.find((c) => c.fromNode === node.id && c.fromPort === port)
      if (conn) ensure(conn.toNode).queueDepth += count
      for (let i = 0; i < count; i++) {
        emit({ tokenId: `${node.id}-${port}-${tick}-${i}`, event: 'routed', nodeId: node.id, tick, timestamp: now, queueDepth: state.queueDepth })
      }
    }

    route(igoOut, 'igo')
    route(nigoOut, 'nigo')
    route(escOut, 'escalate')
  }

  // 3. Junction nodes pass their merged queue downstream
  for (const node of workflow.nodes) {
    if (node.type !== 'junction') continue
    const state = ensure(node.id)
    if (state.queueDepth > 0) {
      const conn = workflow.connections.find((c) => c.fromNode === node.id && c.fromPort === 'merged')
      if (conn) ensure(conn.toNode).queueDepth += state.queueDepth
      state.queueDepth = 0
    }
  }

  // 4. Endpoint nodes consume all arriving tokens
  for (const node of workflow.nodes) {
    if (node.type !== 'endpoint') continue
    const state = ensure(node.id)
    for (let i = 0; i < state.queueDepth; i++) {
      emit({ tokenId: `${node.id}-${tick}-${i}`, event: 'completed', nodeId: node.id, tick, timestamp: now, queueDepth: 0 })
    }
    state.queueDepth = 0
  }

  return next
}
