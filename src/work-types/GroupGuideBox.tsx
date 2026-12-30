import { useState } from 'react'
import CreatesFields from '../inspector/CreatesFields'
import { inputClass } from '../inspector/fields'
import type { WorkTypeGroup } from '../project/project'
import { useWorkflowStore } from '../store/workflowStore'
import type { Workflow, WorkflowNode } from '../types'
import { bringIn, createAt, groupGuide, nodeName, setParams } from '../utils/group-guide'
import { groupName, inputGroup, typesInGroup } from '../utils/work-groups'

function edit(change: (w: Workflow) => Workflow, description: string): void {
  const { workflow, setWorkflow } = useWorkflowStore.getState()
  setWorkflow(change(workflow), { description })
}

/** What happens to the work of a group on the map, in words, with the missing parts to fill in right here. */
export default function GroupGuideBox({ group }: { group: WorkTypeGroup }) {
  const workflow = useWorkflowStore((s) => s.workflow)
  const [openStep, setOpenStep] = useState<string | null>(null)
  if (typesInGroup(workflow, group.id).length === 0) {
    return <div className="mb-3"><Line state="todo">Start here: add each kind of work in {groupName(group)}, and what share of {groupName(group)} it is.</Line></div>
  }
  const { arrives, created, creates, canCreateAt } = groupGuide(workflow, group.id)
  const inputs = workflow.nodes.filter((n) => n.type === 'input' && inputGroup(workflow, n) !== group.id)
  return (
    <div className="mb-3 space-y-1.5 rounded border border-gray-700 bg-gray-900 p-3" role="group" aria-label={`How ${groupName(group)} move over the map`}>
      <div className="text-xs font-semibold text-gray-400">On the map</div>
      {arrives.map((text) => <Line key={text} state="done">{text}</Line>)}
      {arrives.length === 0 && (
        <Line state="todo">
          Nothing brings in {groupName(group)} yet, so a run has none.{' '}
          {inputs.length > 0
            ? <Pick label={`Input that brings in ${groupName(group)}`} first="Choose the input…" nodes={inputs} onPick={(n) => edit((w) => bringIn(w, n.id, group.id), `Make “${nodeName(n)}” bring in ${groupName(group)}`)} />
            : 'Add an input on the map first.'}
        </Line>
      )}
      {creates.map(({ step, text }) => (
        <div key={step.id}>
          <Line state="done">
            {text}{' '}
            <button type="button" aria-expanded={openStep === step.id} className="text-blue-400 hover:underline" onClick={() => setOpenStep(openStep === step.id ? null : step.id)}>
              {openStep === step.id ? 'Close' : 'Change'}
            </button>
          </Line>
          {openStep === step.id && (
            <div className="ml-5 mt-1 max-w-sm">
              <CreatesFields step={step} onChange={(what, next) => edit((w) => setParams(w, step.id, { creates: next }), `Change “${nodeName(step)}”: ${what}`)} />
            </div>
          )}
        </div>
      ))}
      {creates.length === 0 && !created && canCreateAt.length > 0 && (
        <Line state="option">
          {groupName(group)} end when they are finished. If they should create other work, such as a call that becomes a claim, say where:{' '}
          <Pick
            label={`Step where ${groupName(group)} create other work`} first="Choose the step…" nodes={canCreateAt}
            onPick={(n) => {
              edit((w) => createAt(w, n.id), `Make “${nodeName(n)}” create new work`)
              // Which types do this is the next thing to decide.
              setOpenStep(n.id)
            }}
          />
        </Line>
      )}
    </div>
  )
}

const MARKS = {
  done: { mark: '✓', colour: 'text-green-400', says: 'Set: ' },
  todo: { mark: '!', colour: 'text-yellow-400', says: 'To do: ' },
  option: { mark: '○', colour: 'text-gray-400', says: 'Optional: ' },
}

function Line({ state, children }: { state: keyof typeof MARKS; children: React.ReactNode }) {
  const { mark, colour, says } = MARKS[state]
  return (
    <div className="flex gap-2 text-sm text-ink">
      <span aria-hidden className={`w-3 shrink-0 text-center font-semibold ${colour}`}>{mark}</span>
      <div><span className="sr-only">{says}</span>{children}</div>
    </div>
  )
}

function Pick({ label, first, nodes, onPick }: { label: string; first: string; nodes: WorkflowNode[]; onPick: (n: WorkflowNode) => void }) {
  return (
    <select aria-label={label} className={`${inputClass} !w-auto`} value="" onChange={(e) => onPick(nodes.find((n) => n.id === e.target.value)!)}>
      <option value="">{first}</option>
      {nodes.map((n) => <option key={n.id} value={n.id}>{nodeName(n)}</option>)}
    </select>
  )
}
