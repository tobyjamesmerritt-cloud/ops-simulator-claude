import { Handle, Position, type NodeProps, type Node } from '@xyflow/react'
import type { WayOutParams } from '../types'
import { WAYS_OUT } from '../utils/sub-process'

const box = (selected: boolean | undefined) =>
  `bg-gray-800 border-2 border-dashed rounded-full px-4 py-2 ${selected ? 'border-gray-300' : 'border-gray-500'}`

/** Inside a sub-process: where the work that reaches its box comes in. */
export function WayInNode({ selected }: NodeProps) {
  return (
    <div className={box(selected)}>
      <div className="text-xs font-semibold uppercase text-gray-300">Way in</div>
      <Handle type="source" position={Position.Right} id="claims" style={{ background: '#6B7280' }} />
    </div>
  )
}

/** Inside a sub-process: work that reaches this leaves by the matching dot on the box. */
export function WayOutNode({ data, selected }: NodeProps<Node<{ label: string; params?: WayOutParams; unused?: boolean }>>) {
  const colour = WAYS_OUT.find((o) => o.id === data.params?.port)?.colour
  return (
    <div className={box(selected)}>
      <Handle type="target" position={Position.Left} id="claims" style={{ background: '#6B7280' }} />
      <div className="text-xs font-semibold uppercase text-gray-300">Way out</div>
      <div className="flex items-center gap-1.5 text-sm text-ink">
        <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: colour }} />
        {data.label}
      </div>
      {data.unused && <div className="text-xs text-yellow-300">Not used yet. Click to see how.</div>}
    </div>
  )
}
