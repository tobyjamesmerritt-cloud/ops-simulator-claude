import React from 'react'
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react'

type JunctionNodeType = Node<{ label: string }, 'junction'>

export default function JunctionNode({ data, selected }: NodeProps<JunctionNodeType>) {
  return (
    <div
      className={`bg-gray-800 border-2 rounded-lg p-3 min-w-[140px] ${
        selected ? 'border-purple-400' : 'border-purple-600'
      }`}
    >
      <Handle type="target" position={Position.Left} id="flowA" style={{ top: '33%', background: '#6B7280' }} />
      <Handle type="target" position={Position.Left} id="flowB" style={{ top: '67%', background: '#6B7280' }} />

      <div className="text-xs font-semibold text-purple-400 uppercase mb-1">Junction</div>
      <div className="text-sm text-white font-medium">{data.label}</div>
      <div className="text-xs text-gray-400 mt-1">flowA + flowB → merged</div>

      <Handle type="source" position={Position.Right} id="merged" style={{ background: '#A855F7' }} />
    </div>
  )
}
