import { useEffect, useRef, type ReactNode } from 'react'
import { describeNode, updateNode } from '../canvas/workflow-edit'
import { Field, inputClass, NumberField } from '../inspector/fields'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { ArrivalShape, ArrivalUnit, ArrivalVolumes, WorkCalendar, Workflow, WorkflowNode } from '../types'
import { arrivalsBySlot, averagePerDay, setShape, SHAPES, SHAPE_KINDS, shapeIssue, volumesOf, type ShapeKind } from '../utils/arrival-shape'
import { ARRIVAL_UNITS, calendarOf, firstRunDay, pastedNumbers, periodName, setByPeriod, setUnit, setVolumes, usesCalendar, volumesIssue } from '../utils/arrival-volumes'
import { formatDate } from '../utils/run-period'
import { dateOfDay, daysPerYear, MONTH_CHOICES, MONTHS, WEEKS_PER_YEAR, workYear, yearPeriods } from '../utils/work-calendar'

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
  const showCalendar = useWorkflowStore((s) => usesCalendar(s.workflow))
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
        {showCalendar && <CalendarBox />}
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
  const calendar = useWorkflowStore((s) => calendarOf(s.workflow.settings))
  const perDay = averagePerDay(p, calendar)
  const volumes = volumesOf(p)
  const unit = volumes?.per ?? String(p.demandUnit ?? '')
  const wholeWeeks = calendar.months !== 'calendar'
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
        {!volumes && (
          <div className="w-40">
            <NumberField label="Work arriving" tip={TIPS.workArriving} value={p.demandRate} min={0} onChange={(v) => setParams('work arriving', { demandRate: v }, 'demandRate')} />
          </div>
        )}
        <div className="w-32">
          <Field label="Per" tip={TIPS.per}>
            <select className={inputClass} value={unit} onChange={(e) => edit(node, (w) => setUnit(w, node.id, e.target.value as ArrivalUnit), 'the unit of arrivals')}>
              {ARRIVAL_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </Field>
        </div>
        <p className="pb-1 text-sm text-gray-400">
          Averages {count(perDay)} a day, {count(perDay * 7)} a week and {count((perDay * daysPerYear(calendar)) / 12)} a month.
          {wholeWeeks && !volumes && unit === 'month' && ` A 5-week month gets ${count(perDay * 35)} and a 4-week month ${count(perDay * 28)}.`}
          {' '}The curves below move work around and never change this average.
        </p>
      </div>
      {(unit === 'week' || unit === 'month') && (
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox" checked={volumes !== undefined}
              onChange={(e) => edit(node, (w) => setByPeriod(w, node.id, e.target.checked), `a number for each ${unit}`)}
            />
            Enter a number for each {unit}
          </label>
          <Tip text={TIPS.byPeriod} />
        </div>
      )}
      {volumes && <PeriodEditor node={node} volumes={volumes} />}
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
}

const usable = (w: number): number => (w > 0 && Number.isFinite(w) ? w : 0)

/** A bar for each number, with the box that sets it right below. */
function Bars({ slots, names, weights, labels, top, height = BAR_HEIGHT, className, onType, onPaste }: {
  slots: readonly ReactNode[]
  /** What each box is, for screen readers and as its tooltip. */
  names: readonly string[]
  weights: readonly number[]
  /** A number above each bar. Missing when the box itself says it all. */
  labels?: readonly number[]
  /** The number a full bar stands for. Missing means the highest here. */
  top?: number
  height?: number
  className?: string
  onType: (i: number, value: number) => void
  /** Called with the numbers when several are pasted at once. */
  onPaste?: (i: number, numbers: number[]) => void
}) {
  const highest = top ?? Math.max(...weights.map(usable), 0)
  return (
    <div className={`flex gap-0.5 ${className ?? ''}`}>
      {weights.map((w, i) => (
        <div key={names[i]} title={names[i]} className="flex min-w-0 flex-1 flex-col items-stretch text-center">
          <div className="flex flex-col justify-end" style={{ height: height + (labels ? 18 : 0) }}>
            {labels && <span className="text-[11px] text-gray-400">{labels[i] === 0 ? '' : count(labels[i])}</span>}
            <div className="mx-0.5 rounded-t" style={{ height: highest > 0 ? (usable(w) / highest) * height : 0, background: 'rgb(var(--series-1))' }} />
          </div>
          <span className="whitespace-nowrap border-t border-gray-600 py-1 text-[11px] text-gray-400">{slots[i]}</span>
          <input
            type="number" min={0} step="any" aria-label={names[i]}
            className={`${inputClass} !px-0.5 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`}
            value={Number.isFinite(w) ? w : ''}
            onChange={(e) => onType(i, e.target.value === '' ? NaN : Number(e.target.value))}
            onPaste={onPaste && ((e) => {
              const numbers = pastedNumbers(e.clipboardData.getData('text'))
              if (!numbers) return
              e.preventDefault()
              onPaste(i, numbers)
            })}
          />
        </div>
      ))}
    </div>
  )
}

/** A number for each week or month of the year, in the order the year runs. */
function PeriodEditor({ node, volumes }: { node: WorkflowNode; volumes: ArrivalVolumes }) {
  const settings = useWorkflowStore((s) => s.workflow.settings)
  const calendar = calendarOf(settings)
  const { per, values } = volumes
  const periods = yearPeriods(calendar, per, firstRunDay(settings))
  const order = periods.map((p) => p.index)
  const shown = order.map((i) => values[i])
  const top = Math.max(...shown.map(usable), 0)
  const issue = volumesIssue(volumes)
  const total = values.reduce((a, b) => a + b, 0)
  const wholeWeeks = calendar.months !== 'calendar'
  const shortDate = (day: number): string => formatDate(dateOfDay(day), false).replace(/^\w+, /, '')
  const names = periods.map((p) => `${periodName(per, p.index)}, ${shortDate(p.start)} to ${shortDate(p.start + p.days - 1)}`)
  const slots = periods.map((p) => (
    <span key={p.index}>
      {per === 'week' ? p.index + 1 : MONTHS[p.index].slice(0, 3)}
      <span className="block text-[10px] text-gray-500">{per === 'week' ? shortDate(p.start) : wholeWeeks ? `${p.days / 7} weeks` : `${p.days} days`}</span>
    </span>
  ))
  const set = (at: number, numbers: number[]): void =>
    edit(node, (w) => setVolumes(w, node.id, order[at], numbers, order), `arrivals, ${periodName(per, order[at])}`, numbers.length === 1 ? `arrivals ${per} ${order[at]}` : undefined)
  // Weeks go in rows of a quarter, so that they fit without scrolling.
  const perRow = per === 'week' ? 13 : 12
  const rows = Array.from({ length: shown.length / perRow }, (_, r) => r * perRow)
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto pb-1">
        <div className="min-w-[680px] space-y-3">
          {rows.map((from) => (
            <Bars
              key={from} top={top} height={per === 'week' ? 48 : BAR_HEIGHT}
              slots={slots.slice(from, from + perRow)} names={names.slice(from, from + perRow)} weights={shown.slice(from, from + perRow)}
              onType={(i, v) => set(from + i, [v])} onPaste={(i, numbers) => set(from + i, numbers)}
            />
          ))}
        </div>
      </div>
      {issue && <p role="status" className="text-xs text-red-400">{issue}</p>}
      <p className="text-xs text-gray-400">
        {`Totals ${count(total)} a year. Each number is the whole ${per}, and the same numbers repeat every year. To fill many boxes at once, copy the numbers from a spreadsheet and paste them into the first box.`}
      </p>
    </div>
  )
}

/** How weeks and months fit together, for every input. */
function CalendarBox() {
  const settings = useWorkflowStore((s) => s.workflow.settings)
  const calendar = calendarOf(settings)
  const year = workYear(calendar, firstRunDay(settings))
  const set = (change: Partial<WorkCalendar>): void => {
    const { workflow, setWorkflow } = useWorkflowStore.getState()
    setWorkflow({ ...workflow, settings: { ...workflow.settings, calendar: { ...calendarOf(workflow.settings), ...change } } }, { description: 'Change how months are counted' })
  }
  return (
    <section aria-label="Weeks and months" className="space-y-2 rounded-lg border border-gray-700 bg-gray-800 p-4">
      <h2 className="font-semibold">Weeks and months</h2>
      <div className="flex flex-wrap items-end gap-4">
        <div className="w-44">
          <Field label="Months are" tip={TIPS.monthsAre}>
            <select className={inputClass} value={calendar.months} onChange={(e) => set({ months: e.target.value as WorkCalendar['months'] })}>
              {MONTH_CHOICES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </Field>
        </div>
        <div className="w-44">
          <Field label="Week 1 is in" tip={TIPS.yearStart}>
            <select className={inputClass} value={calendar.yearStart} onChange={(e) => set({ yearStart: Number(e.target.value) })}>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
          </Field>
        </div>
        <p className="max-w-xl pb-1 text-sm text-gray-400">
          {`The year of this run starts on ${formatDate(dateOfDay(year.start))} and has ${year.weeks} weeks.`}
          {year.weeks > WEEKS_PER_YEAR && ` Week 53 is as busy as week 52${calendar.months === 'calendar' ? '' : ', and makes the last month a week longer'}.`}
        </p>
      </div>
      <p className="text-xs text-gray-500">This applies to every input.</p>
    </section>
  )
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
  const total = (weights ?? []).map(usable).reduce((a, b) => a + b, 0)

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
            <Bars
              slots={slots} names={slotNames.map((n) => `Weight, ${n}`)} weights={weights} labels={arrivals}
              onType={setSlot} className={kind === 'hourly' ? 'min-w-[960px]' : 'max-w-xl'}
            />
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
