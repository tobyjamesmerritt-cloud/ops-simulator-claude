import { useMemo, useState } from 'react'
import { sendExtraOutside } from '../canvas/overflow'
import { useFixOverflow } from '../canvas/use-fix-overflow'
import { useRunStore } from '../store/runStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import DayChart from './DayChart'
import type { DaysView } from './day-view'
import { useResultsChoice } from './results-choice'
import { useResultsSize } from './results-size'
import ResultsDivider from './ResultsDivider'
import ResultsSwitch from './ResultsSwitch'
import { buildResultsView, type HoldingWarning, type LimitRow, type RangeCell, type RoleRow, type SentOutRow, type SplitView, type TimeView, type WorkRow } from './results-view'

const OVERLOAD_COLOUR = { no: 'text-gray-500', sometimes: 'text-yellow-300', yes: 'text-red-400' } as const

function Cell({ c }: { c: RangeCell }) {
  return (
    <span>
      <span className="text-ink font-mono">{c.mid}</span>
      {c.spread && <span className="text-gray-500 font-mono text-[11px] ml-1">({c.spread})</span>}
    </span>
  )
}

/** How each day went: a sentence, the chart, and the numbers behind it. */
function Days({ days }: { days: DaysView }) {
  return (
    <div className="space-y-2">
      <p className="text-ink">{days.story}</p>
      {days.rows.length > 1 && (
        <div>
          <div className="flex flex-wrap items-baseline gap-x-4 text-xs text-gray-400">
            <span className="font-semibold text-ink">Open work at the end of each day</span>
            <span>Line: median. Blue band: P10–P90 spread.{days.rows.some((r) => r.dayOff) && ' Grey: nobody at work.'}</span>
          </div>
          <DayChart rows={days.rows} />
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="text-xs w-full whitespace-nowrap">
          <thead className="text-gray-400 text-left">
            <tr>
              <th className="font-normal pr-4">Day</th>
              <th className="font-normal pr-4">Arrived</th>
              <th className="font-normal pr-4">Finished</th>
              <th className="font-normal pr-4">Open at end <Tip text={TIPS.openAtEnd} /></th>
              {days.held.map((s) => <th key={`held ${s.id}`} className="font-normal pr-4">Held: {s.label} full</th>)}
              {days.steps.map((s) => <th key={s.id} className="font-normal pr-4">Waiting: {s.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {days.rows.map((r) => (
              <tr key={r.day} className={`border-t border-gray-700 ${r.dayOff ? 'bg-gray-700/50' : ''}`}>
                <td className="pr-4 py-1 text-ink">
                  {r.day}{r.date && ` · ${r.date}`}
                  {r.partDay && <span className="text-gray-500"> (part day)</span>}
                </td>
                <td className="pr-4"><Cell c={r.arrived} /></td>
                <td className="pr-4"><Cell c={r.finished} /></td>
                <td className="pr-4"><Cell c={r.open} /></td>
                {r.held.map((c, i) => <td key={`held ${days.held[i].id}`} className="pr-4"><Cell c={c} /></td>)}
                {r.waiting.map((c, i) => <td key={days.steps[i].id} className="pr-4"><Cell c={c} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Each role over all its steps: its people count once (SIM-53). */
function Roles({ rows }: { rows: RoleRow[] }) {
  return (
    <table className="text-xs w-full">
      <thead className="text-gray-400 text-left">
        <tr>
          <th className="font-normal pr-4">Role</th>
          <th className="font-normal pr-4">Busy <Tip text={TIPS.busy} /></th>
          <th className="font-normal pr-4">Work that comes in, a day</th>
          <th className="font-normal pr-4">Time it has, a day <Tip text={TIPS.roleTime} /></th>
          <th className="font-normal">Short of time <Tip text={TIPS.roleShort} /></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-t border-gray-700 align-top">
            <td className="pr-4 py-1 text-ink">
              {r.label}: {r.people}
              <div className="text-[11px] text-gray-400">{r.steps.join(' · ')}</div>
            </td>
            <td className="pr-4 py-1"><Cell c={r.utilisation} /></td>
            <td className="pr-4 py-1"><Cell c={r.needed} /></td>
            <td className="pr-4 py-1"><Cell c={r.available} /></td>
            <td className={`py-1 ${OVERLOAD_COLOUR[r.overload.level]}`}>
              {r.overload.text}
              {r.overload.detail && <span className="text-gray-500 text-[11px] ml-1">({r.overload.detail})</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The first kind of work of a split role, hour by hour (SIM-118). */
function Split({ split }: { split: SplitView }) {
  const [chosen, setChosen] = useState(split.worst)
  const day = split.days[chosen] ?? split.days[split.worst]
  return (
    <section aria-label={`${split.name} by hour, ${split.label}`} className="space-y-1">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-ink">{split.name} by hour, {split.label}</span>
        <div className="flex gap-1" role="group" aria-label="Day of the week">
          {split.days.map((d, i) => (
            <button
              key={d.label} type="button" aria-pressed={d === day} onClick={() => setChosen(i)}
              className={`rounded px-2 py-0.5 ${d === day ? 'bg-blue-600 text-white' : 'bg-gray-700 hover:bg-gray-600'}`}
            >
              {d.label}
            </button>
          ))}
        </div>
        {split.days.length > 1 && <span className="text-gray-500">Most waiting on {split.days[split.worst].label}</span>}
      </div>
      <table className="text-xs w-full max-w-3xl">
        <thead className="text-gray-400 text-left">
          <tr>
            <th className="font-normal pr-4">Hour</th>
            <th className="font-normal pr-4">{split.name} waiting <Tip text={TIPS.splitWaiting} /></th>
            <th className="font-normal pr-4">People on {split.name}</th>
            <th className="font-normal">Of them, free <Tip text={TIPS.splitFree} /></th>
          </tr>
        </thead>
        <tbody>
          {day.rows.map((r) => (
            <tr key={r.label} className="border-t border-gray-700">
              <td className="pr-4 py-0.5 text-ink">{r.label}</td>
              <td className="pr-4"><Cell c={r.waiting} /></td>
              <td className="pr-4"><Cell c={r.people} /></td>
              <td><Cell c={r.free} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

/** New work against each step's limit, and what happened to the rest (SIM-117). */
function Limits({ rows }: { rows: LimitRow[] }) {
  return (
    <table className="text-xs w-full">
      <thead className="text-gray-400 text-left">
        <tr>
          <th className="font-normal pr-4">Limit on new work</th>
          <th className="font-normal pr-4">Limit</th>
          <th className="font-normal pr-4">New work</th>
          <th className="font-normal pr-4">Taken</th>
          <th className="font-normal">When everyone is full</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-t border-gray-700 align-top">
            <td className="pr-4 py-1 text-ink">{r.label}</td>
            <td className="pr-4 py-1 text-ink">{r.limit}</td>
            <td className="pr-4 py-1"><Cell c={r.offered} /></td>
            <td className="pr-4 py-1"><Cell c={r.taken} /></td>
            <td className="py-1">
              <div className="text-ink">{r.whenFull}</div>
              <div className="flex flex-wrap gap-x-4 text-gray-400">
                {r.extra.map((x) => <span key={x.label}>{x.label}: <Cell c={x.value} /></span>)}
                {r.extra.some((x) => x.label === 'Mean time held') && <Tip text={TIPS.heldTime} />}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Work sent outside after hours or for waiting, and what it cost (SIM-65). */
function SentOut({ rows }: { rows: SentOutRow[] }) {
  return (
    <table className="text-xs w-full">
      <thead className="text-gray-400 text-left">
        <tr>
          <th className="font-normal pr-4">Sent outside</th>
          <th className="font-normal pr-4">To</th>
          <th className="font-normal pr-4">After hours</th>
          <th className="font-normal pr-4">Waited too long</th>
          <th className="font-normal pr-4">Share of all its work <Tip text={TIPS.sentOutShare} /></th>
          <th className="font-normal">Cost</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-t border-gray-700 align-top">
            <td className="pr-4 py-1 text-ink">{r.label}</td>
            <td className="pr-4 py-1 text-ink">{r.to}</td>
            <td className="pr-4 py-1">{r.afterHours ? <Cell c={r.afterHours} /> : <span className="text-gray-500">off</span>}</td>
            <td className="pr-4 py-1">{r.afterWait ? <Cell c={r.afterWait} /> : <span className="text-gray-500">off</span>}</td>
            <td className="pr-4 py-1 text-ink">{r.share}</td>
            <td className="py-1"><Cell c={r.cost} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Touch time and waiting by who it waits on, for an average finished item (SIM-57). */
function TimeSplit({ time, together }: { time: TimeView; together: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-left text-gray-400">
          <tr>
            <th className="pr-4 font-normal">Where the time goes, average finished item{together && ', all groups together'} <Tip text={TIPS.timeSplit} /></th>
            <th className="pr-4 font-normal">Time</th>
            <th className="pr-4 font-normal">Share of waiting <Tip text={TIPS.timeSplitShare} /></th>
            {time.types.map((t, i) => <th key={i} className="pr-4 font-normal">{t}</th>)}
          </tr>
        </thead>
        <tbody>
          {time.rows.map((r) => (
            <tr key={r.id} className={`border-t border-gray-700 align-top ${r.id === 'total' ? 'font-semibold' : ''}`}>
              <td className="py-1 pr-4 text-ink">
                {r.label}
                {r.reasons.length > 0 && (
                  <div className="text-[11px] text-gray-400">{r.reasons.map((x) => `${x.label} ${x.time.mid}`).join(' · ')}</div>
                )}
              </td>
              <td className="py-1 pr-4"><Cell c={r.time} /></td>
              <td className="py-1 pr-4">{r.share && <Cell c={r.share} />}</td>
              {r.byType.map((c, i) => <td key={i} className="py-1 pr-4"><Cell c={c} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Each group of work and its types: what came in, what it became and how long it took (SIM-136). */
function Work({ rows }: { rows: WorkRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-left text-gray-400">
          <tr>
            <th className="pr-4 font-normal">Work</th>
            <th className="pr-4 font-normal">Arrived</th>
            <th className="pr-4 font-normal">Created here <Tip text={TIPS.groupCreated} /></th>
            <th className="pr-4 font-normal">Became other work <Tip text={TIPS.groupTurned} /></th>
            <th className="pr-4 font-normal">Finished</th>
            <th className="pr-4 font-normal">Open at end</th>
            <th className="pr-4 font-normal">Lead time <Tip text={TIPS.groupTime} /></th>
            <th className="font-normal">Lead time from the very start <Tip text={TIPS.groupFromStart} /></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={`border-t border-gray-700 ${r.isGroup ? 'font-semibold' : ''}`}>
              <td className={`py-1 pr-4 text-ink ${r.isGroup ? '' : 'pl-4'}`}>{r.label}</td>
              {[r.arrived, r.created, r.turnedInto, r.finished, r.open, r.time, r.timeFromStart].map((c, i) => <td key={i} className="py-1 pr-4"><Cell c={c} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A limit that holds back more and more work: what happened, what to change, and a button that does it (SIM-145). */
function Holding({ warning, onSendOutside }: { warning: HoldingWarning; onSendOutside: () => void }) {
  return (
    <div role="alert" className="rounded border border-red-400 px-3 py-2 space-y-1">
      <p className="font-semibold text-red-400">{warning.title}</p>
      <p className="text-ink">{warning.facts}</p>
      <p className="text-ink">{warning.advice}</p>
      <button type="button" onClick={onSendOutside} className="rounded bg-blue-600 px-2 py-0.5 text-xs font-medium text-white hover:bg-blue-700">
        Send the extra work outside
      </button>
      <span className="ml-2 text-xs text-gray-400">Changes the map. Undo takes it back.</span>
    </div>
  )
}

/** Run progress, cancel, and the results of the last run as ranges (P50 with P10–P90). */
export default function ResultsPanel({ onFixed }: { onFixed: () => void }) {
  const fixOverflow = useFixOverflow()
  const sendOutside = useFixOverflow(sendExtraOutside)
  const phase = useRunStore((s) => s.phase)
  const done = useRunStore((s) => s.done)
  const total = useRunStore((s) => s.total)
  const outcome = useRunStore((s) => s.outcome)
  const message = useRunStore((s) => s.message)
  const cancel = useRunStore((s) => s.cancel)
  const choice = useResultsChoice((s) => s.choice)
  const choose = useResultsChoice((s) => s.choose)
  const share = useResultsSize((s) => s.share)
  const view = useMemo(() => (outcome ? buildResultsView(outcome) : null), [outcome])

  if (phase === 'idle') return null

  /** Progress and messages are short, so only results can be sized. */
  const sized = view?.kind === 'done'

  return (
    <>
    {sized && <ResultsDivider />}
    <section
      aria-label="Results"
      // A chosen size gives way when the window or the split panel leaves too little for the map.
      className={`overflow-y-auto bg-gray-800 border-t border-gray-700 px-4 py-3 text-sm ${sized && share !== null ? 'min-h-20' : 'shrink-0 max-h-[55%]'}`}
      style={sized && share !== null ? { height: `${share * 100}%` } : undefined}
    >
      {phase === 'running' && (
        <div className="flex items-center gap-3">
          <span className="text-gray-300">
            Running… {total > 0 ? `${done} of ${total} runs` : 'compiling'}
          </span>
          <div className="flex-1 h-1.5 bg-gray-700 rounded">
            <div className="h-1.5 bg-green-500 rounded" style={{ width: `${total ? (100 * done) / total : 0}%` }} />
          </div>
          <button onClick={cancel} className="px-2 py-0.5 rounded bg-gray-700 hover:bg-gray-600 text-xs">
            Cancel
          </button>
        </div>
      )}

      {phase === 'cancelled' && <p className="text-gray-400">Run cancelled.</p>}
      {phase === 'failed' && <p className="text-red-400">The run failed: {message}</p>}

      {view?.kind === 'invalid' && (
        <div>
          <p className="text-red-400 font-medium mb-1">This map can’t run yet. To fix it:</p>
          <ul className="list-disc ml-5 text-red-300 space-y-0.5">
            {view.errors.map((e, i) => {
              const stepId = view.fixes[i]
              return (
                <li key={i}>
                  {e}
                  {stepId !== null && (
                    <button type="button" onClick={() => { fixOverflow(stepId); onFixed() }} className="ml-2 rounded bg-blue-600 px-2 py-0.5 text-xs font-medium text-white hover:bg-blue-700">
                      Fix it
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {view?.kind === 'done' && (
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-semibold text-ink">{view.period}</p>
              <p className="text-ink">{view.headline}</p>
            </div>
            <ResultsSwitch choice={choice} choose={choose} />
          </div>
          {view.holding.map((w) => <Holding key={w.stepId} warning={w} onSendOutside={() => { sendOutside(w.stepId); onFixed() }} />)}
          <p className="text-xs text-gray-400">{view.assumptions}</p>
          {choice === 'days' && <Days days={view.days} />}
          {choice === 'end' && <>
          <div className="flex gap-6 flex-wrap text-xs">
            {view.totals.map((t, i) => (
              <div key={i}>
                <div className="text-gray-400">{t.label}</div>
                <Cell c={t.value} />
              </div>
            ))}
          </div>
          {view.caution && <p className="text-xs text-yellow-300">{view.caution}</p>}
          {view.work.length > 0 && <Work rows={view.work} />}
          {view.time && <TimeSplit time={view.time} together={view.work.length > 0} />}
          {view.roles.length > 0 && <Roles rows={view.roles} />}
          {view.splits.map((s) => <Split key={s.id} split={s} />)}
          <table className="text-xs w-full">
            <thead className="text-gray-400 text-left">
              <tr>
                <th className="font-normal pr-4">Step</th>
                <th className="font-normal pr-4">Busy <Tip text={TIPS.busy} /></th>
                <th className="font-normal pr-4">Mean wait <Tip text={TIPS.meanWait} /></th>
                <th className="font-normal pr-4">New item would wait at least <Tip text={TIPS.newItemWait} /></th>
                <th className="font-normal pr-4">Backlog at end <Tip text={TIPS.backlogAtEnd} /></th>
                <th className="font-normal">Overloaded <Tip text={TIPS.overloaded} /></th>
              </tr>
            </thead>
            <tbody>
              {view.steps.map((s) => (
                <tr key={s.id} className="border-t border-gray-700">
                  <td className="pr-4 py-1 text-ink">{s.label}</td>
                  <td className="pr-4">
                    <Cell c={s.utilisation} />
                    {s.busyOf && <div className="text-[11px] text-gray-400">{s.busyOf}</div>}
                  </td>
                  <td className="pr-4"><Cell c={s.meanWait} /></td>
                  <td className="pr-4"><Cell c={s.newItemWait} /></td>
                  <td className="pr-4"><Cell c={s.backlogAtEnd} /></td>
                  <td className={OVERLOAD_COLOUR[s.overload.level]}>
                    {s.overload.text}
                    {s.overload.detail && <span className="text-gray-500 text-[11px] ml-1">({s.overload.detail})</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {view.limits.length > 0 && <Limits rows={view.limits} />}
          {view.sentOut.length > 0 && <SentOut rows={view.sentOut} />}
          </>}
          <p className="text-gray-500 text-[11px]">
            Median of {view.replications} runs, with the P10–P90 spread in brackets.
          </p>
        </div>
      )}

      {view && view.warnings.length > 0 && (
        <details className="mt-2 text-xs text-yellow-300">
          <summary className="cursor-pointer">{view.warnings.length === 1 ? '1 note' : `${view.warnings.length} notes`} about the settings</summary>
          <ul className="list-disc ml-5 mt-1 space-y-0.5">
            {view.warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        </details>
      )}
    </section>
    </>
  )
}
