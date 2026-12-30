/**
 * Splits the people of a role between two kinds of work (SIM-118): a bar for each weekday, or for
 * each hour of one day. The height is the people on duty, and the orange part is the first kind.
 */
import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { WEEKDAYS } from '../simulation/des/calendar'
import type { Team, TeamSplit } from '../project/project'
import { inputClass } from '../inspector/fields'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { Workflow } from '../types'
import { clockHour, hourName } from '../utils/arrival-shape'
import { roleColour, roleName, rolesOf, stepsOfRole, updateRole } from '../utils/roles'
import {
  roundsToNobody, setOneShare, setShare, setSplitStep, shareOutsideHours, splitColumns, splitIssue, splitSteps, updateSplit, type SplitColumn,
} from '../utils/split'
import { peopleNeeded } from '../utils/split-need'
import { dayName } from '../utils/working-hours'

const BAR_HEIGHT = 120
/** A drag or an arrow key moves in steps of this many percent. The boxes take any number. */
const STEP = 5
const button = 'rounded bg-gray-700 px-2 py-0.5 text-xs text-ink hover:bg-gray-600'
const one = (n: number): string => n.toLocaleString('en', { maximumFractionDigits: 1 })
const people = (n: number): string => `${one(n)} ${n === 1 ? 'person' : 'people'}`

export default function SplitPanel() {
  const workflow = useWorkflowStore((s) => s.workflow)
  const roleId = useWorkflowStore((s) => s.splitRoleId)
  const role = rolesOf(workflow).find((r) => r.id === roleId)
  // The role or its split can be gone after an undo.
  return role?.split ? <Editor key={role.id} workflow={workflow} role={role} split={role.split} /> : null
}

function Editor({ workflow, role, split }: { workflow: Workflow; role: Team; split: TeamSplit }) {
  const [day, setDay] = useState<number | null>(null)
  const showSplit = useWorkflowStore((s) => s.showSplit)
  const need = useMemo(() => peopleNeeded(workflow, role), [workflow, role])
  const columns = splitColumns(role, need, day)
  const chosen = splitSteps(workflow, role)
  const name = roleName(role)
  const oneShare = typeof split.percent === 'number'

  /** Works on the latest split, so quick edits in a row never undo each other. */
  const change = (what: string, next: (w: Workflow, r: Team & { split: TeamSplit }) => Workflow, box?: string): void => {
    const { workflow: w, setWorkflow } = useWorkflowStore.getState()
    const latest = rolesOf(w).find((r) => r.id === role.id)
    if (!latest?.split) return
    setWorkflow(next(w, { ...latest, split: latest.split }), { description: `Change role “${name}”: ${what}`, box: box && `${role.id} split ${box}` })
  }
  const setPercent = (at: number, percent: number): void => {
    const [d, h] = day === null ? [at, null] : [day, at]
    change(`share for ${split.name}, ${dayName(WEEKDAYS[d])}${h === null ? '' : `, ${hourName(h)}`}`,
      (w, r) => updateSplit(w, r, { percent: setShare(r.split, d, h, percent) }), `${d} ${h ?? 'day'}`)
  }

  const label = (c: SplitColumn): string => (day === null ? dayName(WEEKDAYS[c.at]) : clockHour(c.at))
  const open = columns.filter((c) => c.people > 0)
  const list = (of: SplitColumn[]): string => of.map(label).join(', ')
  const short = open.filter((c) => c.need !== null && (c.people * c.percent) / 100 < c.need - 0.05)
  const nobody = open.filter(roundsToNobody)
  const outside = need ? shareOutsideHours(role, need) : 0
  const issue = splitIssue(workflow, role)

  return (
    <section aria-label={`Split the time of ${name}`} className="max-h-[50vh] shrink-0 overflow-y-auto border-t border-gray-700 bg-gray-800 px-4 py-3">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <span className="h-3 w-3 rounded-full" style={{ background: roleColour(workflow, role.id) }} />
        <h2 className="text-sm font-semibold">Split the time of {name}</h2>
        <span className="flex-1" />
        <button
          type="button" className={button}
          onClick={() => { change('stop splitting their time', (w, r) => updateRole(w, r.id, { split: undefined })); showSplit(null) }}
        >
          Turn the split off
        </button>
        <button type="button" className={button} onClick={() => showSplit(null)}>Close</button>
      </div>
      <div className="flex flex-wrap gap-6">
        <div className="w-72 space-y-2 text-xs">
          <p className="text-gray-400">Two kinds of work. Rename them, then say which each step is.</p>
          <div className="flex gap-2">
            {(['name', 'restName'] as const).map((key, i) => (
              <label key={key} className="min-w-0 flex-1">
                <span className="flex items-center gap-1 text-gray-400"><Swatch series={2 - i} />{i === 0 ? 'First kind' : 'The rest'}</span>
                <input className={inputClass} value={split[key]} onChange={(e) => change('names of the work', (w, r) => updateSplit(w, r, { [key]: e.target.value }), key)} />
              </label>
            ))}
          </div>
          <ul className="space-y-1">
            {stepsOfRole(workflow, role.id).map((s) => {
              const step = s.label || s.id
              return (
                <li key={s.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-ink" title={step}>{step}</span>
                  <select
                    aria-label={`Kind of work, ${step}`} className="w-28 rounded border border-gray-600 bg-gray-900 px-1 py-0.5 text-ink"
                    value={chosen.includes(s.id) ? 'first' : 'rest'}
                    onChange={(e) => change(`what “${step}” is`, (w, r) => setSplitStep(w, r, s.id, e.target.value === 'first'))}
                  >
                    <option value="first">{split.name}</option>
                    <option value="rest">{split.restName}</option>
                  </select>
                </li>
              )
            })}
          </ul>
          {issue && <p role="status" className="text-red-400">{issue[0].toUpperCase() + issue.slice(1)}</p>}
        </div>

        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-2">
              <input
                type="checkbox" checked={oneShare}
                onChange={(e) => { setDay(null); change('one share for the whole week', (w, r) => updateSplit(w, r, { percent: setOneShare(r.split, e.target.checked) })) }}
              />
              One share for the whole week
            </label>
            {typeof split.percent === 'number' ? (
              <label className="flex items-center gap-2">
                {split.name}
                <PercentBox label={`Share for ${split.name}, all week`} value={split.percent} onChange={(v) => change(`share for ${split.name}`, (w, r) => updateSplit(w, r, { percent: v }), 'week')} />%
              </label>
            ) : (
              <div className="flex gap-1" role="group" aria-label="What to change">
                {[null, ...WEEKDAYS.keys()].map((d) => (
                  <button
                    key={d ?? 'week'} type="button" aria-pressed={d === day} onClick={() => setDay(d)}
                    className={`rounded px-2 py-0.5 ${d === day ? 'bg-blue-600 text-white' : 'bg-gray-700 hover:bg-gray-600'}`}
                  >
                    {d === null ? 'Week' : dayName(WEEKDAYS[d])}
                  </button>
                ))}
              </div>
            )}
            <Tip text={TIPS.splitShare} />
          </div>
          {open.length === 0 ? <p className="text-xs text-gray-400">Nobody of this role is on duty then.</p> : (
            <Bars columns={columns} label={label} name={split.name} locked={oneShare} onChange={setPercent} />
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-400">
            <span className="flex items-center gap-1"><Swatch series={2} />On {split.name}</span>
            <span className="flex items-center gap-1"><Swatch series={1} />On {split.restName}</span>
            {need && <span className="flex items-center gap-1"><i className="w-4 border-t-2 border-dashed border-ink" />People {split.name} needs, on average <Tip text={TIPS.splitNeeded} /></span>}
          </div>
          <div role="status" className="space-y-1 text-xs">
            {!need && !issue && <p className="text-gray-400">The line for how many people {split.name} needs shows once the map can run.</p>}
            {need && (short.length > 0
              ? <p className="text-red-400">Not enough people on {split.name}: {list(short)}.</p>
              : open.length > 0 && <p className="text-gray-400">Enough people on {split.name} on average{day === null ? '' : ' in every hour'}.</p>)}
            {nobody.length > 0 && <p className="text-yellow-300">Too small a share: it rounds to nobody on {split.name} at {list(nobody)}.</p>}
            {outside >= 0.005 && <p className="text-gray-400">About {Math.round(outside * 100)}% of {split.name} comes in when nobody is on duty. It waits for the next working hour, and the line leaves it out.</p>}
            {day === null && !oneShare && open.some((c) => c.varies) && <p className="text-gray-400">* An average of different hours. Changing it sets every hour of that day.</p>}
          </div>
        </div>
      </div>
    </section>
  )
}

const Swatch = ({ series }: { series: number }) => <i className="h-2.5 w-2.5 rounded-sm" style={{ background: `rgb(var(--series-${series}))` }} />

function PercentBox({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <input
      type="number" min={0} max={100} step={STEP} aria-label={label}
      className={`${inputClass} !w-12 !px-0.5 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`}
      value={Number.isFinite(value) ? Math.round(value * 10) / 10 : ''}
      onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
    />
  )
}

function Bars({ columns, label, name, locked, onChange }: {
  columns: SplitColumn[]; label: (c: SplitColumn) => string; name: string; locked: boolean; onChange: (at: number, percent: number) => void
}) {
  const highest = Math.max(...columns.map((c) => c.people))
  const whole = (v: number): number => Math.max(0, Math.min(100, Math.round(v / STEP) * STEP))
  const slide = (c: SplitColumn, e: PointerEvent<HTMLElement>): void => {
    const box = e.currentTarget.getBoundingClientRect()
    const next = whole(((box.bottom - e.clientY) / box.height) * 100)
    if (next !== c.percent || c.varies) onChange(c.at, next)
  }
  const press = (c: SplitColumn, e: KeyboardEvent): void => {
    const by = { ArrowUp: STEP, ArrowRight: STEP, ArrowDown: -STEP, ArrowLeft: -STEP }[e.key]
    if (by === undefined) return
    e.preventDefault()
    onChange(c.at, whole((c.percent || 0) + by))
  }
  return (
    <div className="overflow-x-auto pb-1">
      <div className="flex gap-2">
        {columns.map((c) => {
          const share = Number.isFinite(c.percent) ? Math.max(0, Math.min(100, c.percent)) : 0
          const text = `${Math.round(share)}% of ${people(c.people)}: ${one((c.people * share) / 100)} on ${name}${c.need === null ? '' : `. It needs ${one(c.need)} on average`}`
          return (
            <div key={c.at} className="flex w-14 shrink-0 flex-col items-center text-center">
              <div className="flex w-full flex-col justify-end" style={{ height: BAR_HEIGHT }}>
                {c.people > 0 && (
                  <div
                    role="slider" tabIndex={locked ? -1 : 0} aria-disabled={locked} aria-orientation="vertical" aria-label={`Share for ${name}, ${label(c)}`}
                    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)} aria-valuetext={text} title={text}
                    className={`relative mx-1 overflow-hidden rounded-t focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${locked ? '' : 'cursor-ns-resize touch-none'}`}
                    style={{ height: (c.people / highest) * BAR_HEIGHT, background: 'rgb(var(--series-1))' }}
                    onPointerDown={locked ? undefined : (e) => { e.currentTarget.setPointerCapture(e.pointerId); slide(c, e) }}
                    onPointerMove={locked ? undefined : (e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) slide(c, e) }}
                    onKeyDown={locked ? undefined : (e) => press(c, e)}
                  >
                    <div className="absolute inset-x-0 bottom-0" style={{ height: `${share}%`, background: 'rgb(var(--series-2))' }} />
                    {c.need !== null && c.need > 0 && (
                      <div className="absolute inset-x-0 border-t-2 border-dashed border-ink" style={{ bottom: `min(${(c.need / c.people) * 100}%, 100% - 2px)` }} />
                    )}
                  </div>
                )}
              </div>
              <span className="w-full whitespace-nowrap border-t border-gray-600 py-0.5 text-[11px] text-gray-400">{label(c)}{c.varies && '*'}</span>
              {c.people > 0
                ? <><fieldset disabled={locked}><PercentBox label={`Share for ${name} in percent, ${label(c)}`} value={c.percent} onChange={(v) => onChange(c.at, v)} /></fieldset>
                    <span className="text-[11px] text-gray-500">of {one(c.people)}</span></>
                : <span className="py-1 text-[11px] text-gray-500">off</span>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
