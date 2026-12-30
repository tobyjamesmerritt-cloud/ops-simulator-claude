import { useEffect } from 'react'
import { Handle, Position, useUpdateNodeInternals, type NodeProps, type Node } from '@xyflow/react'
import { formatDuration } from '../results/results-view'
import type { NewWorkLimit } from '../types'
import { OVERFLOW_OUTPUT, plainWhenAlone, STEP_OUTPUTS } from '../utils/step-outputs'
import type { WAYS_OUT } from '../utils/sub-process'
import type { SubProcessTimes } from '../utils/sub-process-times'

type SubProcessNodeType = Node<{ label: string; ways: (typeof WAYS_OUT)[number][]; steps: number; times: SubProcessTimes | null; limit?: NewWorkLimit; overflowProblem?: boolean; unreached?: boolean }, 'subprocess'>

/** A step with a map of its own. The double border sets it apart from a plain step. */
export default function SubProcessNode({ id, data, selected }: NodeProps<SubProcessNodeType>) {
  const { ways, steps, times } = data
  const updateNodeInternals = useUpdateNodeInternals()
  const dots = ways.map((w) => w.id).join(' ')
  // The dots changed, so React Flow has to measure again where the lines start.
  useEffect(() => updateNodeInternals(id), [id, dots, updateNodeInternals])
  const right = plainWhenAlone(STEP_OUTPUTS.filter((o) => ways.some((w) => w.id === o.id)))

  return (
    <div className={`bg-gray-800 border-[6px] border-double rounded-lg p-2.5 min-w-[190px] ${selected ? 'border-yellow-400' : 'border-yellow-600'}`}>
      <Handle type="target" position={Position.Left} id="claims" style={{ background: '#6B7280' }} />

      <div className="flex items-baseline justify-between gap-3 text-xs mb-1">
        <span className="font-semibold uppercase text-yellow-400">Sub-process</span>
        <span className="text-gray-400">{steps} {steps === 1 ? 'step' : 'steps'}</span>
      </div>
      <div className="text-sm text-ink font-medium">{data.label}</div>
      {times ? (
        <>
          <div className="text-xs text-gray-400 mt-1">{formatDuration(times.work)} of work</div>
          <div className="text-xs text-gray-400">at least {formatDuration(times.atLeast)} start to finish</div>
        </>
      ) : <div className="text-xs text-red-400 mt-1">Not finished inside</div>}
      {data.limit && (
        <div className="text-xs text-gray-400">Takes {Number.isFinite(data.limit.perPerson) ? data.limit.perPerson : '?'} new each a {data.limit.per}</div>
      )}
      {data.overflowProblem && <div className="text-xs text-red-400 mt-1">Work sent outside has nowhere to go</div>}
      {data.unreached && <div className="text-xs text-yellow-300 mt-1">No work reaches this</div>}
      <div className="text-[11px] text-gray-500 mt-1">Double-click to open</div>

      {right.map(({ id: port, top, colour, name }) => (
        <Handle key={port} type="source" position={Position.Right} id={port} aria-label={name} style={{ top, background: colour }}>
          <span className="dot-name" aria-hidden="true">{name}</span>
        </Handle>
      ))}
      {ways.some((w) => w.id === OVERFLOW_OUTPUT.id) && (
        <Handle type="source" position={Position.Bottom} id={OVERFLOW_OUTPUT.id} aria-label={OVERFLOW_OUTPUT.name} style={{ background: OVERFLOW_OUTPUT.colour }}>
          <span className="dot-name" aria-hidden="true">{OVERFLOW_OUTPUT.name}</span>
        </Handle>
      )}
    </div>
  )
}
