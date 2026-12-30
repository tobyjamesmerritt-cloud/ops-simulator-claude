import { useEffect, useRef } from 'react'
import { describeNode, updateNode } from '../canvas/workflow-edit'
import { Field, inputClass, NumberField } from '../inspector/fields'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { ArrivalShape, Workflow, WorkflowNode } from '../types'
import { arrivalsBySlot, averagePerDay, setShape, SHAPES, SHAPE_KINDS, shapeIssue, type ShapeKind } from '../utils/arrival-shape'

const BAR_HEIGHT = 120

const count = (n: number): string =>
  !Number.isFinite(n) ? '—' : n.toLocaleString('en', { maximumFractionDigits: n < 10 ? 1 : 0 })

/** Applies an edit to the latest workflow, so quick edits in a row never undo each other. */
function edit(node: WorkflowNode, change: (w: Workflow) => Workflow, what: string, box?: string): void {
  const { workflow, setWorkflow } = useWorkflowStore.getState()
  setWorkflow(change(workflow), { description: `Change ${describeNode(workflow, node.id)}: ${what}`, box: box && `${node.id} ${box}` })
}

/** How much work arrives at each input, and when (REQ-046). `inputId` is the one to start at. */
export default function ArrivalsScreen({ inputId }: { inputId: string | null }) {
  const nodes = useWorkflowStore((s) => s.workflow.nodes)
  const inputs = nodes.filter((n) => n.type === 'input')
  return (
    <main className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold">Arrivals</h1>
          <p className="text-sm text-gray-400">
            How much work comes in, and when. A run varies it at random around these averages.
            {inputs.length === 0 && ' There is no input on the map yet. Add one in Build, then set its arrivals here.'}
          </p>
        </div>
        {inputs.map((node) => <InputCard key={node.id} node={node} startHere={node.id === inputId} />)}
      </div>
    </main>
  )
}

function InputCard({ node, startHere }: { node: WorkflowNode; startHere: boolean }) {
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!startHere) return
    card.current?.scrollIntoView({ block: 'start' })
    card.current?.focus({ preventScroll: true })
  }, [startHere])
  const p = node.params ?? {}
  const shape = p.arrivalShape as ArrivalShape | undefined
  const perDay = averagePerDay(p)
  const setParams = (what: string, params: Record<string, unknown>, box?: string): void =>
    edit(node, (w) => updateNode(w, node.id, { params }), what, box)
  return (
    <section
      ref={card}
      tabIndex={-1}
      aria-label={node.label || node.id}
      className="scroll-mt-6 space-y-4 rounded-lg border border-gray-700 bg-gray-800 p-4 focus:outline focus:outline-2 focus:outline-blue-500"
    >
      <h2 className="font-semibold">{node.label || node.id}</h2>
      <div className="flex flex-wrap items-end gap-4">
        <div className="w-40">
          <NumberField label="Work arriving" tip={TIPS.workArriving} value={p.demandRate} min={0} onChange={(v) => setParams('work arriving', { demandRate: v }, 'demandRate')} />
        </div>
        <div className="w-32">
          <Field label="Per" tip={TIPS.per}>
            <select className={inputClass} value={String(p.demandUnit ?? '')} onChange={(e) => setParams('per hour or day', { demandUnit: e.target.value })}>
              <option value="hour">hour</option>
              <option value="day">day</option>
            </select>
          </Field>
        </div>
        <p className="pb-1 text-sm text-gray-400">
          Averages {count(perDay)} a day, {count(perDay * 7)} a week and {count(perDay * 365)} a year. The curves below move work around and never change this average.
        </p>
      </div>
      {SHAPE_KINDS.map((kind) => <ShapeEditor key={kind} node={node} kind={kind} weights={shape?.[kind]} perDay={perDay} />)}
    </section>
  )
}

const WORDS: Record<ShapeKind, { tick: string; tip: string; off: string; bars: string; note: string }> = {
  hourly: {
    tick: 'Follow a curve through the day',
    tip: TIPS.arrivalsByHour,
    off: 'Now spread evenly over 24 hours, nights included.',
    bars: 'Average arrivals in each hour',
    note: 'The default is a typical national call centre, 8 am to 8 pm, with guessed percentages. Hours use the same clock as working hours. If the curve is in Eastern time, enter working hours in Eastern time too.',
  },
  weekly: {
    tick: 'Differ by day of the week',
    tip: TIPS.arrivalsByWeekday,
    off: 'Now the same every day, weekends included.',
    bars: 'Average arrivals on each day',
    note: 'The default is a rough guess: busiest on Monday, quiet at the weekend.',
  },
  monthly: {
    tick: 'Differ by month',
    tip: TIPS.arrivalsByMonth,
    off: 'Now the same all year.',
    bars: 'Average arrivals in each month',
    note: 'The default is the reference scenario: winter (December to February) 120, summer (June to August) 80, other months 100. A month with more days gets more work at the same number. The start date of the run decides which months a run covers.',
  },
}

/** One shape: a bar for each hour or weekday, with the box that sets it right below. */
function ShapeEditor({ node, kind, weights, perDay }: { node: WorkflowNode; kind: ShapeKind; weights: number[] | undefined; perDay: number }) {
  const { start, name, slots, slotNames } = SHAPES[kind]
  const words = WORDS[kind]
  const set = (next: readonly number[] | undefined, what: string, box?: string): void =>
    edit(node, (w) => setShape(w, node.id, kind, next), what, box)
  const setSlot = (i: number, value: number): void => {
    // From the store, not from this render, so two quick edits both count.
    const latest = useWorkflowStore.getState().workflow.nodes.find((n) => n.id === node.id)?.params?.arrivalShape as ArrivalShape | undefined
    set((latest?.[kind] ?? start).map((w, j) => (j === i ? value : w)), `arrivals, ${slotNames[i]}`, `arrivals ${kind} ${i}`)
  }

  const issue = weights && shapeIssue(kind, weights)
  const arrivals = weights ? arrivalsBySlot(kind, weights, perDay) : []
  const usable = (weights ?? []).map((w) => (w > 0 && Number.isFinite(w) ? w : 0))
  const highest = Math.max(...usable, 0)
  const total = usable.reduce((a, b) => a + b, 0)

  return (
    <fieldset className="min-w-0 space-y-3 border-t border-gray-700 pt-3">
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={weights !== undefined} onChange={(e) => set(e.target.checked ? start : undefined, `arrivals by ${name}`)} />
          {words.tick}
        </label>
        <Tip text={words.tip} />
        {!weights && <span className="text-xs text-gray-500">{words.off}</span>}
      </div>
      {weights && (
        <>
          <div className="text-xs text-gray-400">{words.bars}</div>
          <div className="overflow-x-auto pb-1">
            <div className={`flex gap-0.5 ${kind === 'hourly' ? 'min-w-[960px]' : kind === 'monthly' ? 'max-w-3xl' : 'max-w-xl'}`}>
              {weights.map((w, i) => (
                <div key={slots[i]} className="flex min-w-0 flex-1 flex-col items-stretch text-center">
                  <div className="flex flex-col justify-end" style={{ height: BAR_HEIGHT + 18 }}>
                    <span className="text-[11px] text-gray-400">{arrivals[i] === 0 ? '' : count(arrivals[i])}</span>
                    <div className="mx-0.5 rounded-t" style={{ height: highest > 0 ? (usable[i] / highest) * BAR_HEIGHT : 0, background: 'rgb(var(--series-1))' }} />
                  </div>
                  <span className="whitespace-nowrap border-t border-gray-600 py-1 text-[11px] text-gray-400">{slots[i]}</span>
                  <input
                    type="number" min={0} step="any" aria-label={`Weight, ${slotNames[i]}`}
                    className={`${inputClass} !px-0.5 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`}
                    value={Number.isFinite(w) ? w : ''}
                    onChange={(e) => setSlot(i, e.target.value === '' ? NaN : Number(e.target.value))}
                  />
                </div>
              ))}
            </div>
          </div>
          {issue && <p role="status" className="text-xs text-red-400">{issue}</p>}
          <div className="flex flex-wrap items-center gap-3 text-xs text-gray-400">
            <button type="button" className="rounded bg-gray-700 px-3 py-1 text-ink hover:bg-gray-600" onClick={() => set(start, `default arrivals by ${name}`)}>
              Back to the default
            </button>
            <span>Boxes total {+total.toFixed(2)}. Only the proportions matter, so type percentages or real counts.</span>
          </div>
          <p className="text-xs text-gray-500">{words.note}</p>
        </>
      )}
    </fieldset>
  )
}
