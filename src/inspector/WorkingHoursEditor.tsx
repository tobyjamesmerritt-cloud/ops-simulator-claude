import { useState } from 'react'
import { undoKey } from '../project/history'
import { WEEKDAYS } from '../simulation/des/calendar'
import { DEFAULT_WORKING_HOURS, dayName, hoursADay, toggleDay, withDay, workingHoursIssue, type WorkingHours } from '../utils/working-hours'

const inputClass =
  'w-full rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm text-ink focus:border-blue-500 focus:outline-none disabled:opacity-60'

/** Days, start time and hours a day. Hours are what people change most, so they are typed, not worked out from an end time. */
export default function WorkingHoursEditor({ value, onChange }: {
  value: WorkingHours
  /** `box` names the box typed in; it is left out for a one-off choice. */
  onChange: (w: WorkingHours, box?: string) => void
}) {
  const hours = hoursADay(value)
  // What is being typed, kept only while it is not a usable length yet.
  const [draft, setDraft] = useState<string | null>(null)
  const issue = draft !== null ? 'Hours a day must be more than 0 and at most 24.' : workingHoursIssue(value)

  const typeHours = (text: string): void => {
    const h = Number(text)
    if (text !== '' && h >= 1 / 60 && h <= 24) {
      setDraft(null)
      // A 24-hour day has no start of its own, so a shorter one goes back to the usual start.
      onChange(withDay(value, hours === 24 ? DEFAULT_WORKING_HOURS.start : value.start, h), 'hours')
    } else setDraft(text)
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-1" role="group" aria-label="Working days">
        {WEEKDAYS.map((d) => {
          const on = value.days.includes(d)
          return (
            <button
              key={d} type="button" aria-pressed={on} aria-label={dayName(d)} title={dayName(d)}
              onClick={() => onChange(toggleDay(value, d))}
              className={`flex-1 rounded py-1 text-[11px] ${on ? 'bg-blue-600 text-white' : 'bg-gray-700 text-ink hover:bg-gray-600'}`}
            >
              {dayName(d).slice(0, 2)}
            </button>
          )
        })}
      </div>
      <div className="flex gap-2">
        <label className="flex-1 min-w-0">
          <span className="block text-xs text-gray-400">Start</span>
          <input
            type="time" className={`${inputClass} min-w-0`} value={value.start} disabled={hours === 24}
            onChange={(e) => { if (e.target.value) onChange(withDay(value, e.target.value, hours), 'start') }}
          />
        </label>
        <label className="w-[4.25rem] shrink-0">
          <span className="block whitespace-nowrap text-xs text-gray-400">Hours a day</span>
          <input
            type="number" className={inputClass} min={0} max={24} step="any"
            value={draft ?? +hours.toFixed(2)} onChange={(e) => typeHours(e.target.value)} onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              // Text that is not saved yet is not an edit: undo puts the saved hours back.
              if (draft === null || undoKey(e) !== 'undo') return
              e.preventDefault()
              setDraft(null)
            }}
          />
        </label>
      </div>
      {issue && <p className="text-xs text-red-400">{issue}</p>}
    </div>
  )
}
