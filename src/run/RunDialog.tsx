import { useEffect, useRef, useState } from 'react'
import { useWorkflowStore } from '../store/workflowStore'
import { useResultsChoice } from '../results/results-choice'
import ResultsSwitch from '../results/ResultsSwitch'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import {
  addDays, defaultStartDate, formatDate, MAX_RUN_DAYS, periodIssue, RUN_LENGTH_CHOICES, runDays, withPeriod,
} from '../utils/run-period'

const inputClass =
  'w-full rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm text-ink focus:border-blue-500 focus:outline-none'

/**
 * Asks which period to run (REQ-037). The answer is saved with the project, so the next
 * run offers it again and Enter is enough. Nothing changes until Start run.
 */
export default function RunDialog({ onStart, onClose }: { onStart: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [settings] = useState(() => useWorkflowStore.getState().workflow.settings)
  const [startDate, setStartDate] = useState(settings.startDate ?? defaultStartDate())
  const [days, setDays] = useState(runDays(settings))
  const [choice, setChoice] = useState(() => useResultsChoice.getState().choice)
  const issue = periodIssue(startDate, days)

  useEffect(() => { ref.current?.showModal() }, [])

  const start = (): void => {
    if (issue) return
    const { workflow, setWorkflow } = useWorkflowStore.getState()
    setWorkflow(
      { ...workflow, settings: withPeriod(workflow.settings, startDate, days) },
      { description: 'Change the period of the run' },
    )
    useResultsChoice.getState().choose(choice)
    onStart()
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby="run-dialog-title"
      onClose={onClose}
      className="w-96 rounded-lg border border-gray-600 bg-gray-800 p-0 text-ink shadow-xl backdrop:bg-black/40"
    >
      <form className="space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); start() }}>
        <h2 id="run-dialog-title" className="text-base font-semibold">What should the run cover?</h2>

        <div className="relative">
          <label className="block">
            <span className="block text-xs text-gray-400 mb-1">Start date</span>
            <input type="date" className={inputClass} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </label>
          <Tip text={TIPS.startDate} className="absolute right-0 top-0" />
        </div>

        <div className="space-y-2">
          <label className="block">
            <span className="block text-xs text-gray-400 mb-1">Number of days</span>
            <input
              type="number" min={1} max={MAX_RUN_DAYS} step={1} className={inputClass}
              value={Number.isFinite(days) ? days : ''}
              onChange={(e) => setDays(e.target.value === '' ? NaN : Number(e.target.value))}
            />
          </label>
          <div className="flex gap-2">
            {RUN_LENGTH_CHOICES.map((c) => (
              <button
                key={c.days} type="button" aria-pressed={days === c.days} onClick={() => setDays(c.days)}
                className={`flex-1 rounded px-2 py-1 text-xs ${days === c.days ? 'bg-blue-600 text-white' : 'bg-gray-700 hover:bg-gray-600'}`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-400">Show in the results</span>
          <ResultsSwitch choice={choice} choose={setChoice} />
        </div>

        <p role="status" className={`text-xs ${issue ? 'text-red-400' : 'text-gray-400'}`}>
          {issue ?? `Runs from the start of ${formatDate(startDate)} to the end of ${formatDate(addDays(startDate, days - 1))}.`}
        </p>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded bg-gray-700 px-3 py-1 text-sm hover:bg-gray-600">Cancel</button>
          <button type="submit" autoFocus disabled={issue !== null} className="rounded bg-green-700 px-3 py-1 text-sm font-medium text-white disabled:opacity-60">
            Start run
          </button>
        </div>
      </form>
    </dialog>
  )
}
