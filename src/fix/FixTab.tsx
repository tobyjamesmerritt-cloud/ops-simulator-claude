import { useRunStore } from '../store/runStore'
import FixOrganization from './FixOrganization'
import FixRun from './FixRun'

/** The "Try a fix" tab of the results: let the app look for a fix, or change something yourself and compare. */
export default function FixTab({ onFixed }: { onFixed: () => void }) {
  const ran = useRunStore((s) => s.ran)
  const outcome = useRunStore((s) => s.outcome)
  if (!ran || outcome?.status !== 'done') return null
  const run = { workflow: ran.workflow, options: ran.options, outcome, onFixed }
  return (
    <div className="space-y-5">
      <FixOrganization {...run} />
      <div className="border-t border-gray-700 pt-4"><FixRun {...run} /></div>
    </div>
  )
}
