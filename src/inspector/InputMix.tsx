import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import { mixOf, sharesTotal100, totalShare, typesWithMix, workTypeName } from '../utils/work-types'
import { typesInGroup } from '../utils/work-groups'
import { NumberField } from './fields'

/** What kinds of work an input brings in: the shared mix, or shares of its own (SIM-124). */
export default function InputMix({ groupId, mix, onChange }: {
  /** The group this input brings in. */
  groupId: string | undefined
  mix: Record<string, number> | undefined
  /** `box` names the box typed in; it is left out for a one-off choice. */
  onChange: (mix: Record<string, number> | undefined, box?: string) => void
}) {
  const shared = typesInGroup(useWorkflowStore((s) => s.workflow), groupId)
  if (shared.length === 0) return null
  const types = typesWithMix(shared, mix)
  const total = totalShare(types)
  const ok = sharesTotal100(types)

  return (
    <div className="space-y-2 border-t border-gray-700 pt-2">
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-xs text-gray-400">
          {/* Starts from the shared mix, so that switching changes nothing yet. */}
          <input type="checkbox" checked={mix !== undefined} onChange={(e) => onChange(e.target.checked ? mixOf(shared) : undefined)} />
          Own mix of work types
        </label>
        <Tip text={TIPS.ownMix} />
      </div>
      {mix ? (
        <>
          {types.map((t) => (
            <NumberField
              key={t.id} label={`${workTypeName(t)} (%)`} min={0} value={t.sharePercent}
              onChange={(v) => onChange({ ...mixOf(types), [t.id]: v }, t.id)}
            />
          ))}
          <div role="status" className={`text-xs ${ok ? 'text-gray-400' : 'font-semibold text-red-400'}`}>
            Total {Number.isFinite(total) ? total : '—'}% {ok ? '' : '(must be exactly 100%)'}
          </div>
        </>
      ) : (
        <p className="text-[11px] text-gray-500">
          Same as the Work types screen: {types.map((t) => `${workTypeName(t)} ${Number.isFinite(t.sharePercent) ? t.sharePercent : '—'}%`).join(', ')}.
        </p>
      )}
    </div>
  )
}
