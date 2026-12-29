import { RESULTS_CHOICES, type ResultsChoice } from './results-choice'

/** Switches between all days and the end result. The run has both, so nothing runs again. */
export default function ResultsSwitch({ choice, choose }: { choice: ResultsChoice; choose: (c: ResultsChoice) => void }) {
  return (
    <div role="group" aria-label="Results to show" className="inline-flex shrink-0 rounded bg-gray-700 p-0.5">
      {RESULTS_CHOICES.map((c) => (
        <button
          key={c.id} type="button" aria-pressed={choice === c.id} onClick={() => choose(c.id)}
          className={`rounded px-3 py-1 text-xs ${choice === c.id ? 'bg-blue-600 text-white' : 'text-ink hover:bg-gray-600'}`}
        >
          {c.label}
        </button>
      ))}
    </div>
  )
}
