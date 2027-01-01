import { Fragment, useMemo, useState } from 'react'
import type { RunOutcome } from '../run/run-workflow'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import Cell from './Cell'
import { buildPeopleView, type PeopleRow } from './people-view'
import { isOccupancy, useTargetOccupancy } from './target-occupancy'

const FILL = { working: 'bg-[rgb(var(--series-1))]', free: 'bg-[rgb(var(--series-2))]', away: 'bg-gray-600' } as const

/** Where paid time went, as a bar and as a number of people. */
function TimeBar({ time }: { time: PeopleRow['time'] }) {
  return (
    <div className="min-w-44 space-y-1">
      <div aria-hidden className="flex h-3 gap-0.5 overflow-hidden rounded">
        {time.filter((t) => t.share > 0).map((t) => <div key={t.id} className={FILL[t.id]} style={{ width: `${t.share * 100}%` }} />)}
      </div>
      <div className="flex flex-wrap gap-x-3 text-[11px] text-gray-400">
        {time.map((t) => (
          <span key={t.id} className="whitespace-nowrap">
            <span aria-hidden className={`mr-1 inline-block h-2 w-2 rounded-sm ${FILL[t.id]}`} />
            {t.label} <span className="font-mono text-ink">{t.people}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

/** The target can be changed here, and the people needed follow at once without a new run. */
export function Target() {
  const { percent, setPercent } = useTargetOccupancy()
  const [typed, setTyped] = useState(String(percent))
  const valid = typed.trim() !== '' && isOccupancy(Number(typed))
  return (
    <div className="flex items-center gap-1 text-xs">
      <label className="text-gray-400" htmlFor="target-occupancy">Target occupancy, %</label>
      <input
        id="target-occupancy" type="number" min={1} max={100} value={typed} aria-invalid={!valid}
        onChange={(e) => { setTyped(e.target.value); if (e.target.value.trim() !== '') setPercent(Number(e.target.value)) }}
        onBlur={() => setTyped(String(percent))}
        className={`w-16 rounded border bg-gray-900 px-2 py-0.5 text-ink ${valid ? 'border-gray-600' : 'border-red-400'}`}
      />
      <Tip text={TIPS.targetOccupancy} />
      {!valid && <span className="text-red-400">Use 1 to 100.</span>}
    </div>
  )
}

/** Each role, and each step with its own people: how busy they were and what they got done (SIM-147). */
export default function PeopleTab({ outcome }: { outcome: Extract<RunOutcome, { status: 'done' }> }) {
  const target = useTargetOccupancy((s) => s.percent)
  const view = useMemo(() => buildPeopleView(outcome, target), [outcome, target])
  if (view.rows.length === 0) return <p className="text-gray-400">No step on this map has people of your own.</p>
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs">
        <Target />
        <span className="text-gray-400">Close rate <Tip text={TIPS.closeRate} /> <Cell c={view.closeRate} /></span>
        {view.closedOutside && <span className="text-gray-400">Closed by others, outside <Cell c={view.closedOutside} /></span>}
      </div>
      {view.caution && <p className="text-xs text-yellow-300">{view.caution}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-left align-bottom text-gray-400">
            <tr>
              <th className="pr-4 font-normal">People</th>
              <th className="pr-4 font-normal">Where paid time goes, in people <Tip text={TIPS.paidTime} /></th>
              <th className="pr-4 font-normal">Occupancy <Tip text={TIPS.occupancy} /></th>
              <th className="pr-4 font-normal">People needed <Tip text={TIPS.peopleNeeded} /></th>
              <th className="pr-4 font-normal">Finished, each person a day <Tip text={TIPS.finishedPerPerson} /></th>
              <th className="pr-4 font-normal">Closed, each person a day <Tip text={TIPS.closedPerPerson} /></th>
              <th className="font-normal">Finished of what came <Tip text={TIPS.finishedShare} /></th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((r) => (
              <Fragment key={r.id}>
                <tr className="border-t border-gray-700 align-top">
                  <td className="max-w-80 py-1.5 pr-4">
                    <div className="font-semibold text-ink">{r.name}: {r.people}</div>
                    <div className={r.overload.level === 'yes' ? 'text-red-400' : 'text-ink'}>{r.story}</div>
                    <div className="text-[11px] text-gray-400">{r.shrinkage.text} <Tip text={TIPS.shrinkageLoss} /></div>
                    {r.overload.level === 'yes' && <div className="text-[11px] text-gray-400">{r.overload.text.replace(/^Yes: /, '')}</div>}
                    {r.limited.map((l) => <div key={l} className="text-yellow-300">{l}</div>)}
                  </td>
                  <td className="py-1.5 pr-4"><TimeBar time={r.time} /></td>
                  <td className="py-1.5 pr-4"><Cell c={r.occupancy} /></td>
                  <td className="py-1.5 pr-4"><Cell c={r.needed} />{r.hours && <div className="text-[11px] text-gray-400">{r.hours}</div>}</td>
                  <td className="py-1.5 pr-4"><Cell c={r.finishedPerPersonDay} /><div className="text-[11px] text-gray-400">{r.finished.mid} in all</div></td>
                  <td className="py-1.5 pr-4"><Cell c={r.closedPerPersonDay} /><div className="text-[11px] text-gray-400">{r.closed.mid} in all</div></td>
                  <td className="py-1.5"><Cell c={r.finishedShare} /></td>
                </tr>
                {r.steps.map((s) => (
                  <tr key={s.id} className="text-gray-400">
                    <td className="py-0.5 pl-4 pr-4" colSpan={2}>{s.label}</td>
                    <td className="pr-4"><Cell c={s.occupancy} /></td>
                    <td />
                    <td className="pr-4"><Cell c={s.finishedPerPersonDay} /></td>
                    <td className="pr-4"><Cell c={s.closedPerPersonDay} /></td>
                    <td />
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
