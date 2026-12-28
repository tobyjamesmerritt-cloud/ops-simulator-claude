import type { ReactNode } from 'react'
import { useWorkflowStore } from '../store/workflowStore'
import { joinExits, percentToRate, rateToPercent, removeNodes, splitStep, stepSplits, updateNode } from '../canvas/workflow-edit'
import type { WorkflowNode } from '../types'
import { LOW_SHRINKAGE_WARNING_PERCENT } from '../simulation/des/shrinkage'
import { shrinkagePercentIssue, shrinkagePercentOf } from '../utils/shrinkage-setting'
import CurveEditor from './CurveEditor'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import { safeCurveMean, stepHandleTimeCurve } from './curve-edit'
import { defaultMissingDocuments, unansweredShare, type MissingDocuments } from '../utils/missing-documents'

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
  'w-full rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm text-ink focus:border-blue-500 focus:outline-none'

const exitButtonClass = 'w-full rounded border border-gray-600 px-2 py-1 text-xs text-ink hover:bg-gray-700 disabled:opacity-60'

function Field({ label, hint, tip, children }: { label: string; hint?: string; tip?: string; children: ReactNode }) {
  return (
    <div className="relative">
      <label className="block">
        <span className="block pr-5 text-xs text-gray-400">{label}</span>
        {children}
        {hint && <span className="block text-[11px] text-gray-500 mt-0.5">{hint}</span>}
      </label>
      {tip && <Tip text={tip} className="absolute right-0 top-0" />}
    </div>
  )
}

/** A number box that stores NaN when empty, so the run reports the missing value instead of guessing. */
function NumberField(props: {
  label: string
  hint?: string
  tip?: string
  value: unknown
  step?: number
  min?: number
  onChange: (v: number) => void
}) {
  const v = typeof props.value === 'number' && Number.isFinite(props.value) ? props.value : ''
  return (
    <Field label={props.label} hint={props.hint} tip={props.tip}>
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

          <Field label="Name" tip={TIPS.name}>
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
              <NumberField label="Work arriving" tip={TIPS.workArriving} value={p.demandRate} min={0} onChange={(v) => setParam('demandRate', v)} />
              <Field label="Per" tip={TIPS.per}>
                <select className={inputClass} value={String(p.demandUnit ?? '')} onChange={(e) => setParam('demandUnit', e.target.value)}>
                  <option value="hour">hour</option>
                  <option value="day">day</option>
                </select>
              </Field>
              <p className="text-[11px] text-gray-500">Arrivals are random around this average, spread evenly over 24 hours.</p>
            </>
          )}

          {node.type === 'processor' && (
            <StepFields
              params={p}
              setParam={setParam}
              splits={stepSplits(workflow, node.id)}
              targets={workflow.nodes.filter((n) => n.type === 'processor' || n.type === 'endpoint')}
              onSplit={() => setWorkflow(splitStep(useWorkflowStore.getState().workflow, node.id))}
              onJoin={() => setWorkflow(joinExits(useWorkflowStore.getState().workflow, node.id))}
            />
          )}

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

function StepFields({ params: p, setParam, splits, targets, onSplit, onJoin }: {
  params: Record<string, unknown>
  setParam: (k: string, v: unknown) => void
  splits: boolean
  targets: WorkflowNode[]
  onSplit: () => void
  onJoin: () => void
}) {
  const pct = (key: string): number => (typeof p[key] === 'number' ? rateToPercent(p[key] as number) : NaN)
  const igo = pct('igoRate')
  const nigo = pct('nigoRate')
  const esc = pct('escalationRate')
  const total = igo + nigo + esc
  const totalOk = Number.isFinite(total) && Math.abs(total - 100) < 1e-6

  return (
    <>
      <NumberField label="People on the step" tip={TIPS.people} value={p.staffCount} step={1} min={1} onChange={(v) => setParam('staffCount', v)} />
      <CurveEditor
        label="Handle time"
        tip={TIPS.handleTime}
        unit="min"
        curve={stepHandleTimeCurve(p)}
        onChange={(curve) => {
          setParam('handleTimeCurve', curve)
          // Keep the average alongside, for the node card and older readers of the file.
          setParam('meanHandleTime', safeCurveMean(curve))
        }}
      />

      {splits ? (
        <div className="pt-2 border-t border-gray-700 space-y-2">
          <div className="text-xs text-gray-400">Where finished work goes (%)</div>
          <NumberField label="In good order (IGO)" tip={TIPS.inGoodOrder} value={igo} min={0} onChange={(v) => setParam('igoRate', percentToRate(v))} />
          <NumberField label="Not in good order (NIGO)" tip={TIPS.notInGoodOrder} value={nigo} min={0} onChange={(v) => setParam('nigoRate', percentToRate(v))} />
          <NumberField label="Escalated" tip={TIPS.escalated} value={esc} min={0} onChange={(v) => setParam('escalationRate', percentToRate(v))} />
          <div className={`text-xs ${totalOk ? 'text-gray-400' : 'text-red-400 font-semibold'}`}>
            Total {Number.isFinite(total) ? +total.toFixed(4) : '—'}% {totalOk ? '' : '(must be exactly 100%)'}
          </div>
          <button type="button" className={exitButtonClass} onClick={onJoin}>Use one exit</button>
          <p className="text-[11px] text-gray-500">Sends everything down one line and removes the others.</p>
        </div>
      ) : (
        <div className="pt-2 border-t border-gray-700 space-y-2">
          <div className="text-xs text-gray-400">All finished work leaves by one exit.</div>
          <button type="button" className={exitButtonClass} onClick={onSplit}>Split the work</button>
          <p className="text-[11px] text-gray-500">Adds exits for work that is not in good order or is escalated.</p>
        </div>
      )}

      <MissingDocumentsFields
        value={p.missingDocuments as MissingDocuments | undefined}
        targets={targets}
        onChange={(v) => setParam('missingDocuments', v)}
      />

      <NumberField
        label="Overload at backlog (× daily intake)"
        tip={TIPS.overload}
        value={p.failThreshold}
        min={0}
        onChange={(v) => setParam('failThreshold', v)}
      />
    </>
  )
}

/** SIM-32: part of the finished work waits for the customer's documents and is chased. */
function MissingDocumentsFields({ value, targets, onChange }: {
  value: MissingDocuments | undefined
  targets: WorkflowNode[]
  onChange: (v: MissingDocuments | undefined) => void
}) {
  const set = (change: Partial<MissingDocuments>): void => { if (value) onChange({ ...value, ...change }) }
  const neverReplies = value ? unansweredShare(value) : NaN
  return (
    <div className="pt-2 border-t border-gray-700 space-y-2">
      <div className="relative">
        <label className="flex items-center gap-2 pr-5 text-xs text-gray-400">
          <input
            type="checkbox"
            checked={value !== undefined}
            onChange={(e) => onChange(e.target.checked ? defaultMissingDocuments() : undefined)}
          />
          Missing documents
        </label>
        <Tip text={TIPS.missingDocuments} className="absolute right-0 top-0" />
      </div>
      {value && (
        <>
          <p className="text-[11px] text-gray-500">Starts with default values. Change them to match your work.</p>
          <NumberField label="Share of finished work (%)" tip={TIPS.missingShare} value={value.sharePercent} min={0} onChange={(v) => set({ sharePercent: v })} />
          <CurveEditor label="Customer reply time" tip={TIPS.replyTime} unit="days" curve={value.replyTimeCurve} onChange={(c) => set({ replyTimeCurve: c })} />
          <NumberField label="Chance of a reply each time (%)" tip={TIPS.replyChance} value={value.replyPercent} min={0} onChange={(v) => set({ replyPercent: v })} />
          <NumberField label="Chases at most" tip={TIPS.chases} value={value.chases} step={1} min={0} onChange={(v) => set({ chases: v })} />
          <CurveEditor label="Time per chase" tip={TIPS.chaseTime} unit="min" curve={value.chaseTimeCurve} onChange={(c) => set({ chaseTimeCurve: c })} />
          <Field label="If the customer never replies, send to" tip={TIPS.unansweredTo}>
            <select className={inputClass} value={value.unansweredTo} onChange={(e) => set({ unansweredTo: e.target.value })}>
              <option value="">Where in-good-order work goes</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>{t.label || t.id}</option>
              ))}
            </select>
          </Field>
          {Number.isFinite(neverReplies) && (
            <p className="text-[11px] text-gray-500">
              About {+(neverReplies * 100).toFixed(1)}% of this work never gets a reply.
            </p>
          )}
        </>
      )}
    </div>
  )
}

/** Settings for the whole simulation, saved in the project file. */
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
        tip={TIPS.shrinkage}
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
