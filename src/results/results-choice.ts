/** Which side of the results to show: every day, or only where things stood at the end. Set in the Run box or on the results. */
import { create } from 'zustand'

export type ResultsChoice = 'days' | 'end'

export const RESULTS_CHOICES: readonly { id: ResultsChoice; label: string }[] = [
  { id: 'days', label: 'All days' },
  { id: 'end', label: 'End result' },
]

export const useResultsChoice = create<{ choice: ResultsChoice; choose: (choice: ResultsChoice) => void }>((set) => ({
  choice: 'days',
  choose: (choice) => set({ choice }),
}))
