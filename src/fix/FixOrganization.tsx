import { useState } from 'react'
import { Target } from '../results/PeopleTab'
import { useTargetOccupancy } from '../results/target-occupancy'
import type { RunOptions } from '../run/run-workflow'
import { useOrgStore } from '../store/orgStore'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { Workflow } from '../types'
import type { Done } from './compare'
import CompareTable from './CompareTable'
import ConfirmChange from './ConfirmChange'
import type { Fix } from './fixes'
import { useTryState } from './try-state'

function badge(fix: Fix, recommended: boolean): { text: string; colour: string } {
  if (recommended) return { text: 'Recommended', colour: 'bg-green-700 text-white' }
  if (!fix.keepsUp) return { text: 'Not enough', colour: 'bg-gray-700 text-ink' }
  return fix.wasteful ? { text: 'Works, but leaves people idle', colour: 'bg-gray-700 text-ink' } : { text: 'Also works', colour: 'bg-gray-700 text-ink' }
}

function FixCard({ fix, recommended, canUse, onUse, onTry }: {
  fix: Fix
  recommended: boolean
  canUse: boolean
  onUse: () => void
  onTry: () => void
}) {
  const { text, colour } = badge(fix, recommended)
  return (
    <li className={`space-y-2 rounded border p-3 text-xs ${recommended ? 'border-green-700' : 'border-gray-700'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold text-ink">{fix.title}</h4>
        <span className={`rounded px-2 py-0.5 ${colour}`}>{text}</span>
      </div>
      <p className="text-gray-400">{fix.why}</p>
      <ul className="ml-4 list-disc text-ink">{fix.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      <p className="text-ink">{fix.verdict}</p>
      <details>
        <summary className="cursor-pointer text-blue-400">Compare with now</summary>
        <CompareTable rows={fix.rows} />
      </details>
      <div className="flex flex-wrap gap-2">
        {canUse && (
          <button type="button" onClick={onUse} className={`rounded px-3 py-1 font-medium ${recommended ? 'bg-blue-600 text-white hover:bg-blue-700' : 'bg-gray-700 text-ink hover:bg-gray-600'}`}>
            Use this on my map…
          </button>
        )}
        {fix.changes.length > 0 && (
          <button type="button" onClick={onTry} className="rounded bg-gray-700 px-3 py-1 text-ink hover:bg-gray-600">Try it from a chosen day</button>
        )}
      </div>
    </li>
  )
}

/** Finds what holds the work up, tries fixes for it, and changes the map only after a yes (SIM-113). */
export default function FixOrganization({ workflow, options, outcome, onFixed }: {
  /** What the results on screen were made with. */
  workflow: Workflow
  options: RunOptions
  outcome: Done
  onFixed: () => void
}) {
  const org = useOrgStore()
  const target = useTargetOccupancy((s) => s.percent)
  const current = useWorkflowStore((s) => s.workflow)
  const [chosen, setChosen] = useState<Fix | null>(null)
  // A search on an earlier map has nothing to do with these results.
  const fits = org.workflow === workflow
  const found = fits ? org.diagnosis : null
  const running = fits && org.phase === 'running'
  const canUse = current === workflow

  const use = (fix: Fix): void => {
    const { workflow: now, setWorkflow } = useWorkflowStore.getState()
    if (now !== workflow) return
    setWorkflow(fix.workflow, { description: fix.title })
    onFixed()
  }
  const tryIt = (fix: Fix): void => {
    useTryState.getState().setRows(fix.changes)
    document.getElementById('change-from')?.focus()
  }

  return (
    <section aria-label="Fix my organization" className="space-y-3">
      <div>
        <h3 className="font-semibold text-ink">Fix my organization <Tip text={TIPS.fixOrganization} /></h3>
        <p className="text-xs text-gray-400">Finds what holds the work up and runs a few ways to fix it. Your map changes only when you say yes.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button" disabled={running} onClick={() => void org.start(workflow, options, outcome, target)}
          className="rounded bg-green-700 px-3 py-1 text-xs font-medium text-white disabled:opacity-60"
        >
          {found ? 'Look again' : 'Find the problem'}
        </button>
        <Target />
        {running && <>
          <span role="status" className="text-xs text-gray-400">{org.step}…</span>
          <button type="button" onClick={org.cancel} className="rounded bg-gray-700 px-2 py-1 text-xs hover:bg-gray-600">Cancel</button>
        </>}
      </div>
      {fits && org.phase === 'failed' && <p className="text-red-400">That didn’t work: {org.message}</p>}
      {found && found.title === null && <p className="text-ink">Nothing to fix: every step keeps up, and nobody has far too little to do.</p>}
      {found?.title && (
        <div className="space-y-3">
          <div>
            <p className="font-semibold text-ink">{found.title}</p>
            <p className="text-ink">{found.facts}</p>
            {found.also.length > 0 && <p className="text-xs text-gray-400">Also: {found.also.join(' ')}</p>}
          </div>
          {org.target !== target && <p className="text-xs text-yellow-300">These fixes aim at {org.target}% occupancy. Look again to use {target}%.</p>}
          {!canUse && <p className="text-xs text-yellow-300">The map has changed since these results. Run it again before you use a fix.</p>}
          {found.recommended === null && <p className="text-xs text-yellow-300">None of these is good enough by itself, so there is no recommendation.</p>}
          <ul className="grid gap-3 lg:grid-cols-2">
            {found.fixes.map((f) => (
              <FixCard key={f.id} fix={f} recommended={f.id === found.recommended} canUse={canUse} onUse={() => setChosen(f)} onTry={() => tryIt(f)} />
            ))}
          </ul>
        </div>
      )}
      {chosen && <ConfirmChange lines={chosen.lines} onYes={() => use(chosen)} onClose={() => setChosen(null)} />}
    </section>
  )
}
