import { Handle, Position, type NodeProps, type Node } from '@xyflow/react'
import type { InputParams } from '../types'

type InputNodeType = Node<{ label: string; params?: InputParams; group?: string }, 'input'>

export default function InputNode({ data, selected }: NodeProps<InputNodeType>) {
  return (
    <div
      className={`bg-gray-800 border-2 rounded-lg p-3 min-w-[160px] ${
        selected ? 'border-blue-400' : 'border-blue-600'
      }`}
    >
      <div className="text-xs font-semibold text-blue-400 uppercase mb-1">Input</div>
      <div className="text-sm text-ink font-medium">{data.label}</div>
      <div className="text-xs text-gray-400 mt-1">
        {data.params?.volumes
          ? `Own number for each ${data.params.volumes.per}`
          : `${Number.isNaN(data.params?.demandRate) ? '?' : data.params?.demandRate ?? 0} / ${data.params?.demandUnit ?? 'hour'}`}
      </div>
      {data.group !== undefined && <div className="text-xs text-gray-400">Brings in {data.group}</div>}
      {data.params?.workTypeMix && <div className="text-xs text-gray-400">Own mix of work types</div>}
      <Handle type="source" position={Position.Right} id="claims" style={{ background: '#3B82F6' }} />
    </div>
  )
}
