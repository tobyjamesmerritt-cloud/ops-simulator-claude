/** The tabs of the results. To add one, add it here and show its component in ResultsPanel. */
import { create } from 'zustand'

export type ResultsTab = 'overall' | 'people' | 'fix'

export const RESULTS_TABS: readonly { id: ResultsTab; label: string }[] = [
  { id: 'overall', label: 'Overall' },
  { id: 'people', label: 'People' },
  { id: 'fix', label: 'Try a fix' },
]

/** The chosen tab stays open when the map runs again, so that two runs are easy to compare. */
export const useResultsTab = create<{ tab: ResultsTab; open: (tab: ResultsTab) => void }>((set) => ({
  tab: 'overall',
  open: (tab) => set({ tab }),
}))
