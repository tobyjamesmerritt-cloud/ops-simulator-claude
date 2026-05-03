import React from 'react'
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react'

type EndpointNodeType = Node<{ label: string }, 'endpoint'>

export default function EndpointNode({ data, selected }: NodeProps<EndpointNodeType>) {
  return (
    <div
      className={`bg-gray-800 border-2 rounded-lg p-3 min-w-[140px] ${
        selected ? 'border-green-400' : 'border-green-700'
      }`}
    >
      <Handle type="target" position={Position.Left} id="claims" style={{ background: '#6B7280' }} />

      <div className="text-xs font-semibold text-green-400 uppercase mb-1">Endpoint</div>
      <div className="text-sm text-white font-medium">{data.label}</div>
      <div className="text-xs text-gray-400 mt-1">terminal</div>
    </div>
  )
}
