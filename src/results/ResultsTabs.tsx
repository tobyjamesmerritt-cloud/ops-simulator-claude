import type { KeyboardEvent } from 'react'
import { RESULTS_TABS, type ResultsTab } from './results-tab'

export const TAB_PANEL_ID = 'results-tab-panel'
export const tabId = (tab: ResultsTab): string => `results-tab-${tab}`

/** Each tab shows the same run from another side, so changing tabs runs nothing. */
export default function ResultsTabs({ tab, open }: { tab: ResultsTab; open: (tab: ResultsTab) => void }) {
  const onKeyDown = (e: KeyboardEvent): void => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (step === 0) return
    const at = RESULTS_TABS.findIndex((t) => t.id === tab)
    const next = RESULTS_TABS[(at + step + RESULTS_TABS.length) % RESULTS_TABS.length].id
    open(next)
    document.getElementById(tabId(next))?.focus()
  }
  return (
    <div role="tablist" aria-label="Results" onKeyDown={onKeyDown} className="flex gap-4 border-b border-gray-700">
      {RESULTS_TABS.map((t) => (
        <button
          key={t.id} id={tabId(t.id)} type="button" role="tab" aria-selected={tab === t.id} aria-controls={TAB_PANEL_ID}
          tabIndex={tab === t.id ? 0 : -1} onClick={() => open(t.id)}
          className={`-mb-px border-b-2 px-1 py-1 ${tab === t.id ? 'border-blue-600 font-semibold text-ink' : 'border-transparent text-gray-400 hover:text-ink'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}
