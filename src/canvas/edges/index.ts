import type { Edge } from '@xyflow/react'
import type { Connection } from '../../types'

export function connectionToEdge(conn: Connection): Edge {
  return {
    id: conn.id,
    source: conn.fromNode,
    sourceHandle: conn.fromPort,
    target: conn.toNode,
    targetHandle: conn.toPort,
    type: 'smoothstep',
  }
}
