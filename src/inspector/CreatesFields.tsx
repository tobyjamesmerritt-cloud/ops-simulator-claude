import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { CreatesWork, WorkflowNode } from '../types'
import { createsAt, groupName, groupOfType, groupsOf, hasGroups, newCreates, typesAt } from '../utils/work-groups'
import { workTypeName } from '../utils/work-types'
import { Field, inputClass } from './fields'

/** Whether finished work ends at this step and creates new work of another group, such as a call that becomes a claim (SIM-136). */
export default function CreatesFields({ step, onChange }: { step: WorkflowNode; onChange: (what: string, creates: CreatesWork | undefined) => void }) {
  const workflow = useWorkflowStore((s) => s.workflow)
  if (!hasGroups(workflow)) return null
  const creates = createsAt(workflow, step)
  const groups = groupsOf(workflow)
  const target = groups.find((g) => g.id === creates?.groupId)
  const types = creates ? typesAt(workflow, step.id).filter((t) => groupOfType(workflow, t) !== creates.groupId) : []
  const ends = workflow.nodes.filter((n) => n.type === 'endpoint')
  const someEnd = types.some((t) => creates?.except.includes(t.id))

  return (
    <div className="space-y-2 border-t border-gray-700 pt-2">
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-xs text-gray-400">
          <input
            type="checkbox" checked={creates !== undefined}
            onChange={(e) => onChange('creating new work', e.target.checked ? newCreates(workflow, step.id) ?? undefined : undefined)}
          />
          Finished work creates new work
        </label>
        <Tip text={TIPS.creates} />
      </div>
      {creates && (
        <>
          <Field label="It creates">
            <select className={inputClass} value={creates.groupId} onChange={(e) => onChange('what it creates', { ...creates, groupId: e.target.value })}>
              {groups.map((g) => <option key={g.id} value={g.id}>{groupName(g)}</option>)}
            </select>
          </Field>
          {types.length === 0
            ? <p className="text-[11px] text-yellow-400">Only {target ? groupName(target) : 'that work'} gets to this step, so nothing new is created. Choose another group.</p>
            : (
              <fieldset className="space-y-1">
                <legend className="text-xs text-gray-400">Which work does this?</legend>
                {types.map((t) => (
                  <label key={t.id} className="flex items-center gap-2 text-xs text-ink">
                    <input
                      type="checkbox" checked={!creates.except.includes(t.id)}
                      onChange={(e) => onChange(`what ${workTypeName(t)} creates`, {
                        ...creates, except: e.target.checked ? creates.except.filter((x) => x !== t.id) : [...creates.except, t.id],
                      })}
                    />
                    <span className="truncate" title={workTypeName(t)}>{workTypeName(t)}</span>
                  </label>
                ))}
              </fieldset>
            )}
          {someEnd && (
            <Field label="The rest ends at" tip={TIPS.createsNothing} hint={creates.endId === '' && ends.length > 1 ? 'Choose one before you run.' : undefined}>
              <select className={inputClass} value={creates.endId} onChange={(e) => onChange('where the rest ends', { ...creates, endId: e.target.value })}>
                <option value="">{ends.length === 0 ? 'None on the map yet' : ends.length === 1 ? `${ends[0].label || ends[0].id} (the only one)` : 'Choose…'}</option>
                {(ends.length > 1 || creates.endId !== '') && ends.map((n) => <option key={n.id} value={n.id}>{n.label || n.id}</option>)}
              </select>
            </Field>
          )}
          <p className="text-[11px] text-gray-500">The new work leaves by the lines of this step. Its type comes from the shares on the Work types screen.</p>
        </>
      )}
    </div>
  )
}
