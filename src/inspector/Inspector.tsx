import type { ReactNode } from 'react'
import { useWorkflowStore } from '../store/workflowStore'
import { percentToRate, rateToPercent, removeNodes, updateNode } from '../canvas/workflow-edit'
import type { WorkflowNode } from '../types'
import { LOW_SHRINKAGE_WARNING_PERCENT } from '../simulation/des/shrinkage'
import { shrinkagePercentIssue, shrinkagePercentOf } from '../utils/shrinkage-setting'

interface InspectorProps {
  mode: 'build' | 'run'
}

const TYPE_NAMES: Record<WorkflowNode['type'], string> = {
  input: 'Input',
  processor: 'Step',
  junction: 'Junction',
  endpoint: 'End point',
}

const inputClass =
  'w-full rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm text-white focus:border-blue-500 focus:outline-none'

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs text-gray-400">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-gray-500 mt-0.5">{hint}</span>}
    </label>
  )
}

/** A number box that stores NaN when empty, so the run reports the missing value instead of guessing. */
function NumberField(props: {
  label: string
  hint?: string
  value: unknown
  step?: number
  min?: number
  onChange: (v: number) => void
}) {
  const v = typeof props.value === 'number' && Number.isFinite(props.value) ? props.value : ''
  return (
    <Field label={props.label} hint={props.hint}>
      <input
        type="number"
        className={inputClass}
        value={v}
        step={props.step ?? 'any'}
        min={props.min}
        onChange={(e) => props.onChange(e.target.value === '' ? NaN : Number(e.target.value))}
      />
    </Field>
  )
}

export default function Inspector({ mode }: InspectorProps) {
  const selectedNodeId = useWorkflowStore((s) => s.selectedNodeId)
  const workflow = useWorkflowStore((s) => s.workflow)
  const setWorkflow = useWorkflowStore((s) => s.setWorkflow)
  const selectNode = useWorkflowStore((s) => s.selectNode)
  const node = workflow.nodes.find((n) => n.id === selectedNodeId)
  const editable = mode === 'build'

  const setParam = (key: string, value: unknown): void => {
    if (!node) return
    setWorkflow(updateNode(useWorkflowStore.getState().workflow, node.id, { params: { [key]: value } }))
  }
  const p = (node?.params ?? {}) as Record<string, unknown>

  return (
    <aside className="w-64 shrink-0 bg-gray-800 border-l border-gray-700 p-4 overflow-y-auto">
      <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Inspector</h2>

      {!node && (
        <div className="space-y-3">
          <p className="text-xs text-gray-500">Select a node to see or change its settings.</p>
          <RunSettings editable={editable} />
        </div>
      )}

      {node && (
        <fieldset disabled={!editable} className="space-y-3">
          <div className="text-xs text-gray-400">
            {TYPE_NAMES[node.type]} <span className="font-mono text-gray-500">· {node.id}</span>
          </div>

          <Field label="Name">
            <input
              className={inputClass}
              value={node.label}
              onChange={(e) =>
                setWorkflow(updateNode(useWorkflowStore.getState().workflow, node.id, { label: e.target.value }))
              }
            />
          </Field>

          {node.type === 'input' && (
            <>
              <NumberField label="Work arriving" value={p.demandRate} min={0} onChange={(v) => setParam('demandRate', v)} />
              <Field label="Per">
                <select className={inputClass} value={String(p.demandUnit ?? '')} onChange={(e) => setParam('demandUnit', e.target.value)}>
                  <option value="hour">hour</option>
                  <option value="day">day</option>
                </select>
              </Field>
              <p className="text-[11px] text-gray-500">Arrivals are random around this average, spread evenly over 24 hours.</p>
            </>
          )}

          {node.type === 'processor' && <StepFields params={p} setParam={setParam} />}

          {node.type === 'junction' && (
            <p className="text-xs text-gray-500">Joins two flows into one. It has no settings.</p>
          )}
          {node.type === 'endpoint' && <p className="text-xs text-gray-500">Work that reaches here is finished.</p>}

          {editable && (
            <button
              type="button"
              className="w-full rounded border border-red-700 px-2 py-1 text-xs text-red-300 hover:bg-red-900/40"
              onClick={() => {
                setWorkflow(removeNodes(useWorkflowStore.getState().workflow, [node.id]))
                selectNode(null)
              }}
            >
              Delete {TYPE_NAMES[node.type].toLowerCase()}
            </button>
          )}
        </fieldset>
      )}
    </aside>
  )
}

function StepFields({ params: p, setParam }: { params: Record<string, unknown>; setParam: (k: string, v: unknown) => void }) {
  const pct = (key: string): number => (typeof p[key] === 'number' ? rateToPercent(p[key] as number) : NaN)
  const igo = pct('igoRate')
  const nigo = pct('nigoRate')
  const esc = pct('escalationRate')
  const total = igo + nigo + esc
  const totalOk = Number.isFinite(total) && Math.abs(total - 100) < 1e-6

  return (
    <>
      <NumberField label="People on the step" value={p.staffCount} step={1} min={1} onChange={(v) => setParam('staffCount', v)} />
      <NumberField label="Average handle time (minutes)" value={p.meanHandleTime} min={0} onChange={(v) => setParam('meanHandleTime', v)} />
      <Field label="Handle time shape">
        <select className={inputClass} value={String(p.handleTimeDist ?? '')} onChange={(e) => setParam('handleTimeDist', e.target.value)}>
          <option value="bell">Most items near the average (log-normal)</option>
          <option value="flat">Very variable (exponential)</option>
        </select>
      </Field>

      <div className="pt-2 border-t border-gray-700 space-y-2">
        <div className="text-xs text-gray-400">Where finished work goes (%)</div>
        <NumberField label="In good order (IGO)" value={igo} min={0} onChange={(v) => setParam('igoRate', percentToRate(v))} />
        <NumberField label="Not in good order (NIGO)" value={nigo} min={0} onChange={(v) => setParam('nigoRate', percentToRate(v))} />
        <NumberField label="Escalated" value={esc} min={0} onChange={(v) => setParam('escalationRate', percentToRate(v))} />
        <div className={`text-xs ${totalOk ? 'text-gray-400' : 'text-red-400 font-semibold'}`}>
          Total {Number.isFinite(total) ? +total.toFixed(4) : '—'}% {totalOk ? '' : '(must be exactly 100%)'}
        </div>
      </div>

      <NumberField
        label="Overload at backlog ≥ N × daily intake"
        hint="N; flags the step as overloaded in the results."
        value={p.failThreshold}
        min={0}
        onChange={(v) => setParam('failThreshold', v)}
      />
    </>
  )
}

/** Settings for the whole simulation, saved in the workflow file. */
function RunSettings({ editable }: { editable: boolean }) {
  const settings = useWorkflowStore((s) => s.workflow.settings)
  const setWorkflow = useWorkflowStore((s) => s.setWorkflow)
  const percent = shrinkagePercentOf(settings)
  const issue = shrinkagePercentIssue(percent)
  const low = !issue && percent < LOW_SHRINKAGE_WARNING_PERCENT
  return (
    <fieldset disabled={!editable} className="pt-2 border-t border-gray-700 space-y-2">
      <div className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Simulation settings</div>
      <NumberField
        label="Shrinkage (%)"
        hint="Paid time not available for work: holidays, sickness, breaks, meetings, training. Applies to every step."
        value={percent}
        min={0}
        onChange={(v) => {
          const w = useWorkflowStore.getState().workflow
          setWorkflow({ ...w, settings: { ...w.settings, shrinkagePercent: v } })
        }}
      />
      {issue && <p className="text-xs text-red-400">{issue}</p>}
      {low && (
        <p className="text-xs text-yellow-400">
          {percent === 0 ? 'No shrinkage: every paid minute counts as working time.' : `Below ${LOW_SHRINKAGE_WARNING_PERCENT}% is low for most offices.`}
        </p>
      )}
    </fieldset>
  )
}
