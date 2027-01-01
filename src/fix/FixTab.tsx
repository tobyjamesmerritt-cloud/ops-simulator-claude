import { useRunStore } from '../store/runStore'
import FixRun from './FixRun'

/** The "Try a fix" tab of the results: change something, run again, compare. */
export default function FixTab({ onFixed }: { onFixed: () => void }) {
  const ran = useRunStore((s) => s.ran)
  const outcome = useRunStore((s) => s.outcome)
  if (!ran || outcome?.status !== 'done') return null
  return <FixRun workflow={ran.workflow} options={ran.options} outcome={outcome} onFixed={onFixed} />
}
