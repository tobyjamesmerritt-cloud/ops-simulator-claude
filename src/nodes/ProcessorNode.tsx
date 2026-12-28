import { Handle, Position, type NodeProps, type Node } from '@xyflow/react'
import type { ProcessorParams } from '../types'

type ProcessorNodeType = Node<{ label: string; params?: ProcessorParams }, 'processor'>

export default function ProcessorNode({ data, selected }: NodeProps<ProcessorNodeType>) {
  const p = data.params
  const rateSum = p ? p.igoRate + p.nigoRate + p.escalationRate : null
  const rateValid = rateSum === null || Math.abs(rateSum - 1.0) < 0.001

  return (
    <div
      className={`bg-gray-800 border-2 rounded-lg p-3 min-w-[180px] ${
        selected ? 'border-yellow-400' : rateValid ? 'border-yellow-600' : 'border-red-500'
      }`}
    >
      <Handle type="target" position={Position.Left} id="claims" style={{ background: '#6B7280' }} />

      <div className="text-xs font-semibold text-yellow-400 uppercase mb-1">Step</div>
      <div className="text-sm text-white font-medium">{data.label}</div>
      <div className="text-xs text-gray-400 mt-1">
        {p ? `${Number.isFinite(p.staffCount) ? p.staffCount : '?'} people · ${Number.isFinite(p.meanHandleTime) ? `avg ${Math.round(p.meanHandleTime * 10) / 10}` : '?'} min each` : 'unconfigured'}
      </div>
      {!rateValid && (
        <div className="text-xs text-red-400 mt-1">IGO + NIGO + escalated ≠ 100%</div>
      )}

      <Handle type="source" position={Position.Right} id="igo" style={{ top: '25%', background: '#22C55E' }} />
      <Handle type="source" position={Position.Right} id="nigo" style={{ top: '50%', background: '#EAB308' }} />
      <Handle type="source" position={Position.Right} id="escalate" style={{ top: '75%', background: '#EF4444' }} />
    </div>
  )
}
