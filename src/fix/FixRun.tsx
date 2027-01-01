import { useMemo, useState } from 'react'
import DayChart from '../results/DayChart'
import { buildResultsView } from '../results/results-view'
import type { RunOptions } from '../run/run-workflow'
import { useTrialStore } from '../store/runStore'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { Workflow } from '../types'
import { addDays, formatDate, runDays } from '../utils/run-period'
import { compareRows, describeEffect, type Done } from './compare'
import CompareTable from './CompareTable'
import ConfirmChange from './ConfirmChange'
import { applyChanges, describeChange, LEVER_KINDS, leversOf, type Lever, type LeverChange } from './levers'
import { findProblems } from './problems'
import { fittingRows, rowsIssue, unusedLever, useTryState } from './try-state'

const inputClass = 'rounded border border-gray-600 bg-gray-900 px-2 py-1 text-xs text-ink focus:border-blue-500 focus:outline-none'

/** What to offer first: the thing that holds the work up. */
function firstLever(levers: readonly Lever[], outcome: Done): Lever | undefined {
  const p = findProblems(outcome)[0]
  const at = (id: string): Lever | undefined => levers.find((l) => l.id === id)
  const found = !p ? undefined : p.kind === 'limit' ? at(`limit ${p.stepId}`) : 'roleId' in p ? at(`role ${p.roleId} 0`) : at(`people ${p.stepId}`)
  return found ?? levers[0]
}

function ChangeRow({ lever, value, levers, taken, onPick, onValue, onRemove }: {
  lever: Lever
  value: number
  levers: readonly Lever[]
  /** Ids of what the other rows change. */
  taken: readonly string[]
  onPick: (lever: Lever) => void
  onValue: (value: number) => void
  onRemove?: () => void
}) {
  const free = levers.filter((l) => l.id === lever.id || !taken.includes(l.id))
  const kinds = LEVER_KINDS.filter((k) => free.some((l) => l.kind === k.kind))
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <select aria-label="What to change" className={inputClass} value={lever.kind} onChange={(e) => onPick(free.find((l) => l.kind === e.target.value)!)}>
        {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
      </select>
      <select aria-label="Where" className={`${inputClass} max-w-80`} value={lever.id} onChange={(e) => onPick(free.find((l) => l.id === e.target.value)!)}>
        {free.filter((l) => l.kind === lever.kind).map((l) => <option key={l.id} value={l.id}>{l.who}</option>)}
      </select>
      <span className="text-gray-400">from <span className="font-mono text-ink">{+lever.value.toFixed(2)}</span> to</span>
      <input
        aria-label="New number" type="number" min={0} step="any" className={`${inputClass} w-20`}
        value={Number.isFinite(value) ? value : ''} onChange={(e) => onValue(e.target.value === '' ? NaN : Number(e.target.value))}
      />
      <span className="text-gray-400">{lever.unit}</span>
      {onRemove && <button type="button" onClick={onRemove} className="text-gray-400 hover:text-ink hover:underline">Remove</button>}
    </div>
  )
}

/** Change something from a chosen day, run again, and see what it does to the result (SIM-146). */
export default function FixRun({ workflow, options, outcome, onFixed }: {
  /** What the results on screen were made with. */
  workflow: Workflow
  options: RunOptions
  outcome: Done
  onFixed: () => void
}) {
  const levers = useMemo(() => leversOf(workflow), [workflow])
  const current = useWorkflowStore((s) => s.workflow)
  const { rows: typed, fromDay: chosenDay, setRows, setFromDay } = useTryState()
  const trial = useTrialStore()
  const [asking, setAsking] = useState(false)

  const first = useMemo(() => firstLever(levers, outcome), [levers, outcome])
  const kept = fittingRows(levers, typed ?? [])
  const rows = kept.length > 0 || !first ? kept : [{ leverId: first.id, value: first.value, lever: first }]
  const days = runDays(workflow.settings)
  const fromDay = Math.min(chosenDay, days)
  const issue = rowsIssue(rows)
  const set = (next: LeverChange[]): void => setRows(next.map(({ leverId, value }) => ({ leverId, value })))
  const replace = (at: number, change: LeverChange): void => set(rows.map((r, i) => (i === at ? change : r)))
  const more = unusedLever(levers, rows)
  const { startDate } = workflow.settings
  const dayName = (d: number): string => `Day ${d}${startDate ? ` · ${formatDate(addDays(startDate, d - 1), false)}` : ''}`

  // A trial of an earlier run has nothing to do with these results.
  const fits = trial.ran?.workflow === workflow
  const change = fits ? trial.ran?.options.change : undefined
  const after = fits && trial.outcome?.status === 'done' ? trial.outcome : null
  const compared = useMemo(() => {
    if (!after) return null
    const openByDay = (o: Done) => { const v = buildResultsView(o); return v.kind === 'done' ? v.days.rows : [] }
    return { rows: compareRows(outcome, after), before: openByDay(outcome), after: openByDay(after) }
  }, [outcome, after])
  const lines = change ? fittingRows(levers, change.changes).map((r) => describeChange(r.lever, r.value)) : []

  if (!first) return <p className="text-gray-400">This map has nothing to change yet. Add an input or a step with people first.</p>

  const run = (): void => {
    const changes = rows.filter((r) => r.value !== r.lever.value).map(({ leverId, value }) => ({ leverId, value }))
    void trial.start(workflow, { replications: options.replications, baseSeed: options.baseSeed, change: { fromDay, changes } })
  }
  const use = (): void => {
    const { workflow: now, setWorkflow } = useWorkflowStore.getState()
    if (!change || now !== workflow) return
    setWorkflow(applyChanges(workflow, change.changes), { description: 'Use the change tried in the results' })
    useTryState.setState({ rows: null, fromDay: 1 })
    onFixed()
  }

  return (
    <section aria-label="Change something and run again" className="space-y-3">
      <div>
        <h3 className="font-semibold text-ink">Change something and run again <Tip text={TIPS.fixRun} /></h3>
        <p className="text-xs text-gray-400">See what a change does to this result. Your map stays as it is.</p>
      </div>
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (!issue) run() }}>
        {rows.map((r, i) => (
          <ChangeRow
            key={r.leverId} lever={r.lever} value={r.value} levers={levers} taken={rows.map((x) => x.leverId)}
            onPick={(l) => replace(i, { leverId: l.id, value: l.value })}
            onValue={(value) => replace(i, { leverId: r.leverId, value })}
            onRemove={rows.length > 1 ? () => set(rows.filter((_, j) => j !== i)) : undefined}
          />
        ))}
        {more && (
          <button type="button" onClick={() => set([...rows, { leverId: more.id, value: more.value }])} className="text-xs text-blue-400 hover:underline">
            + Change something else too
          </button>
        )}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="text-gray-400" htmlFor="change-from">Starting</label>
          <select id="change-from" className={inputClass} value={fromDay} onChange={(e) => setFromDay(Number(e.target.value))}>
            {Array.from({ length: days }, (_, i) => <option key={i} value={i + 1}>{dayName(i + 1)}{i === 0 ? ' (the whole run)' : ''}</option>)}
          </select>
          <button type="submit" disabled={issue !== null || trial.phase === 'running'} className="rounded bg-green-700 px-3 py-1 font-medium text-white disabled:opacity-60">
            {trial.phase === 'running' ? `Running… ${trial.done} of ${trial.total}` : 'Run with this change'}
          </button>
          {trial.phase === 'running' && <button type="button" onClick={trial.cancel} className="rounded bg-gray-700 px-2 py-1 hover:bg-gray-600">Cancel</button>}
          {issue && <span role="status" className="text-gray-400">{issue}</span>}
        </div>
      </form>

      {fits && trial.phase === 'failed' && <p className="text-red-400">The run failed: {trial.message}</p>}
      {fits && trial.outcome?.status === 'invalid' && <p className="text-red-400">That can’t run: {trial.outcome.errors.map((e) => e.message).join(' ')}</p>}

      {after && compared && change && (
        <div className="space-y-3 border-t border-gray-700 pt-3">
          <div>
            <p className="text-xs text-gray-400">Tried from {dayName(change.fromDay)}: {lines.join('; ')}</p>
            <p className="font-semibold text-ink">{describeEffect(outcome, after, change.fromDay)}</p>
          </div>
          {compared.after.length > 1 && (
            <div>
              <div className="flex flex-wrap items-baseline gap-x-4 text-xs text-gray-400">
                <span className="font-semibold text-ink">Open work at the end of each day</span>
                <span><span aria-hidden className="mr-1 inline-block h-0.5 w-4 align-middle bg-[rgb(var(--series-1))]" />With the change</span>
                <span><span aria-hidden className="mr-1 inline-block w-4 border-t-2 border-dashed border-[rgb(var(--series-2))] align-middle" />As it was</span>
              </div>
              <DayChart rows={compared.after} before={compared.before} />
            </div>
          )}
          <CompareTable rows={compared.rows} />
          {compared.rows.some((r) => r.effect === 'older') && <p className="text-xs text-gray-400">{TIPS.leadTimeFinished}</p>}
          {current === workflow
            ? <button type="button" onClick={() => setAsking(true)} className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700">Use this on my map…</button>
            : <p className="text-xs text-yellow-300">The map has changed since these results. Run it again before you use this.</p>}
        </div>
      )}
      {asking && change && (
        <ConfirmChange
          lines={lines} onYes={use} onClose={() => setAsking(false)}
          note={change.fromDay > 1 ? 'A map has no dates, so on your map this counts from day 1.' : undefined}
        />
      )}
    </section>
  )
}
