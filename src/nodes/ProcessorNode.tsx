import { useEffect } from 'react'
import { Handle, Position, useUpdateNodeInternals, type NodeProps, type Node } from '@xyflow/react'
import type { ProcessorParams } from '../types'
import { ONE_EXIT, STEP_OUTPUTS } from '../utils/step-outputs'

type ProcessorNodeType = Node<{ label: string; params?: ProcessorParams; splits?: boolean }, 'processor'>

export default function ProcessorNode({ id, data, selected }: NodeProps<ProcessorNodeType>) {
  const p = data.params
  const splits = data.splits ?? true
  const updateNodeInternals = useUpdateNodeInternals()
  // The dots moved, so React Flow has to measure again where the lines start.
  useEffect(() => updateNodeInternals(id), [id, splits, updateNodeInternals])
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
        {p ? `${Number.isFinite(p.staffCount) ? p.staffCount : '?'} ${p.staffCount === 1 ? 'person' : 'people'} · ${Number.isFinite(p.meanHandleTime) ? `avg ${Math.round(p.meanHandleTime * 10) / 10}` : '?'} min each` : 'unconfigured'}
      </div>
      {p?.timeByType && Object.keys(p.timeByType).length > 0 && (
        <div className="text-xs text-gray-400">Some work types take their own time</div>
      )}
      {!rateValid && (
        <div className="text-xs text-red-400 mt-1">IGO + NIGO + escalated ≠ 100%</div>
      )}

      {(splits ? STEP_OUTPUTS : ONE_EXIT).map(({ id: port, top, colour, name }) => (
        <Handle key={port} type="source" position={Position.Right} id={port} aria-label={name} style={{ top, background: colour }}>
          <span className="dot-name" aria-hidden="true">{name}</span>
        </Handle>
      ))}
    </div>
  )
}
