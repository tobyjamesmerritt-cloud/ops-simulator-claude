import { useEffect } from 'react'
import { Handle, Position, useUpdateNodeInternals, type NodeProps, type Node } from '@xyflow/react'
import { formatDuration } from '../results/results-view'
import type { ProcessorParams } from '../types'
import { ONE_EXIT, OVERFLOW_OUTPUT, STEP_OUTPUTS } from '../utils/step-outputs'

type ProcessorNodeType = Node<{ label: string; params?: ProcessorParams; splits?: boolean; overflow?: boolean; overflowProblem?: boolean; unreached?: boolean; waitsOn?: string; role?: string; creates?: string; sendOut?: string; vendorProblem?: boolean }, 'processor'>

export default function ProcessorNode({ id, data, selected }: NodeProps<ProcessorNodeType>) {
  const p = data.params
  const splits = data.splits ?? true
  const updateNodeInternals = useUpdateNodeInternals()
  // The dots moved, so React Flow has to measure again where the lines start.
  useEffect(() => updateNodeInternals(id), [id, splits, data.overflow, updateNodeInternals])
  const outside = p?.outside === true
  const rateSum = p ? p.igoRate + p.nigoRate + p.escalationRate : null
  const rateValid = rateSum === null || Math.abs(rateSum - 1.0) < 0.001

  return (
    <div
      className={`bg-gray-800 border-2 rounded-lg p-3 min-w-[180px] ${
        selected ? (outside ? 'border-purple-400' : 'border-yellow-400') : !rateValid ? 'border-red-500' : outside ? 'border-purple-600' : 'border-yellow-600'
      }`}
    >
      <Handle type="target" position={Position.Left} id="claims" style={{ background: '#6B7280' }} />

      <div className={`text-xs font-semibold uppercase mb-1 ${outside ? 'text-purple-400' : 'text-yellow-400'}`}>{outside ? 'Outside step' : 'Step'}</div>
      <div className="text-sm text-ink font-medium">{data.label}</div>
      <div className="text-xs text-gray-400 mt-1">
        {outside ? `waits on ${data.waitsOn ?? '?'} · avg ${formatDuration(p.meanHandleTime)}` : p ? `${data.role ?? `${Number.isFinite(p.staffCount) ? p.staffCount : '?'} ${p.staffCount === 1 ? 'person' : 'people'}`} · ${Number.isFinite(p.meanHandleTime) ? `avg ${Math.round(p.meanHandleTime * 10) / 10}` : '?'} min each` : 'unconfigured'}
      </div>
      {outside && p.needsPercent !== undefined && p.needsPercent !== 100 && (
        <div className="text-xs text-gray-400">Needed for {Number.isFinite(p.needsPercent) ? p.needsPercent : '?'}% of the work</div>
      )}
      {outside && (Object.keys(p.timeByType ?? {}).length > 0 || Object.keys(p.needsByType ?? {}).length > 0) && (
        <div className="text-xs text-gray-400">Differs by work type</div>
      )}
      {!outside && p?.timeByType && Object.keys(p.timeByType).length > 0 && (
        <div className="text-xs text-gray-400">Some work types take their own time</div>
      )}
      {data.creates !== undefined && <div className="text-xs text-gray-400">Finished work creates {data.creates}</div>}
      {p?.newWorkLimit && !outside && (
        <div className="text-xs text-gray-400">
          Takes {Number.isFinite(p.newWorkLimit.perPerson) ? p.newWorkLimit.perPerson : '?'} new each a {p.newWorkLimit.per}
        </div>
      )}
      {!outside && data.sendOut && <div className="text-xs text-purple-400">Sends outside {data.sendOut}</div>}
      {data.unreached && <div className="text-xs text-yellow-300 mt-1">{outside ? 'No work reaches this. Click to set it up.' : 'No work reaches this'}</div>}
      {data.vendorProblem && <div className="text-xs text-yellow-300 mt-1">Its vendor isn’t ready. Click to see why.</div>}
      {data.overflowProblem && <div className="text-xs text-red-400 mt-1">Work sent outside has nowhere to go</div>}
      {!rateValid && (
        <div className="text-xs text-red-400 mt-1">IGO + NIGO + escalated ≠ 100%</div>
      )}

      {(splits ? STEP_OUTPUTS : ONE_EXIT).map(({ id: port, top, colour, name }) => (
        <Handle key={port} type="source" position={Position.Right} id={port} aria-label={name} style={{ top, background: colour }}>
          <span className="dot-name" aria-hidden="true">{name}</span>
        </Handle>
      ))}
      {data.overflow && (
        <Handle type="source" position={Position.Bottom} id={OVERFLOW_OUTPUT.id} aria-label={OVERFLOW_OUTPUT.name} style={{ background: OVERFLOW_OUTPUT.colour }}>
          <span className="dot-name" aria-hidden="true">{OVERFLOW_OUTPUT.name}</span>
        </Handle>
      )}
    </div>
  )
}
