import { useState } from 'react'
import { canSendTo, sendWorkTo } from '../canvas/overflow'
import { useWorkflowStore } from '../store/workflowStore'
import type { WorkflowNode } from '../types'
import { DEFAULT_LONGEST_WAIT } from '../utils/send-out'
import { inputClass } from './fields'

/** An outside step that no line leads to: choose the step that sends it work, and one button does the rest (SIM-65). */
export default function SendWorkHere({ vendor }: { vendor: WorkflowNode }) {
  const map = useWorkflowStore((s) => s.map)
  const workflow = useWorkflowStore((s) => s.workflow)
  const boxId = useWorkflowStore((s) => s.openBoxId)
  const setWorkflow = useWorkflowStore((s) => s.setWorkflow)
  const [chosen, setChosen] = useState<string | null>(null)
  const steps = canSendTo(map, vendor.id)
  if (steps.length === 0 || map.connections.some((c) => c.toNode === vendor.id)) return null
  // The nearest step is most likely the one it was drawn for.
  const away = (n: WorkflowNode): number => Math.hypot(n.position.x - vendor.position.x, n.position.y - vendor.position.y)
  const step = steps.find((n) => n.id === chosen) ?? steps.reduce((a, b) => (away(b) < away(a) ? b : a))
  return (
    <div role="status" className="space-y-2 rounded bg-yellow-900/50 p-2 text-xs text-yellow-100">
      <p>Does this vendor take work that a step of yours can’t get to? Choose the step:</p>
      <select className={inputClass} aria-label="Step that sends work here" value={step.id} onChange={(e) => setChosen(e.target.value)}>
        {steps.map((n) => <option key={n.id} value={n.id}>{n.label || n.id}</option>)}
      </select>
      <button
        type="button" className="rounded bg-blue-600 px-2 py-1 font-medium text-white hover:bg-blue-700"
        onClick={() => setWorkflow(sendWorkTo(workflow, boxId, step.id, vendor.id), { description: `Send work of “${step.label || step.id}” to “${vendor.label || vendor.id}”`, map: boxId })}
      >
        Set it up
      </button>
      <p>
        “{step.label || step.id}” then sends work here after hours, and when it has waited {DEFAULT_LONGEST_WAIT} minutes. You can change both on that step. For work that always comes here, draw a line instead.
      </p>
    </div>
  )
}
