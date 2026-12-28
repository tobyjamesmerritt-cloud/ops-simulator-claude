import { Handle, Position, type NodeProps, type Node } from '@xyflow/react'
import type { ProcessorParams } from '../types'

type ProcessorNodeType = Node<{ label: string; params?: ProcessorParams }, 'processor'>

/** The coloured dots, named with the same words as the inspector. */
const OUTPUTS = [
  { id: 'igo', top: '25%', colour: '#22C55E', name: 'In good order (IGO)' },
  { id: 'nigo', top: '50%', colour: '#EAB308', name: 'Not in good order (NIGO)' },
  { id: 'escalate', top: '75%', colour: '#EF4444', name: 'Escalated' },
]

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
      <div className="text-sm text-ink font-medium">{data.label}</div>
      <div className="text-xs text-gray-400 mt-1">
        {p ? `${Number.isFinite(p.staffCount) ? p.staffCount : '?'} people · ${Number.isFinite(p.meanHandleTime) ? `avg ${Math.round(p.meanHandleTime * 10) / 10}` : '?'} min each` : 'unconfigured'}
      </div>
      {!rateValid && (
        <div className="text-xs text-red-400 mt-1">IGO + NIGO + escalated ≠ 100%</div>
      )}

      {OUTPUTS.map(({ id, top, colour, name }) => (
        <Handle key={id} type="source" position={Position.Right} id={id} aria-label={name} style={{ top, background: colour }}>
          <span className="dot-name" aria-hidden="true">{name}</span>
        </Handle>
      ))}
    </div>
  )
}
