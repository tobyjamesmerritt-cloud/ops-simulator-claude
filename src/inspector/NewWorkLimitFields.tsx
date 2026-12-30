import { setBoxLimit, setNewWorkLimit } from '../canvas/overflow'
import { useFixOverflow } from '../canvas/use-fix-overflow'
import { describeNode } from '../canvas/workflow-edit'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { NewWorkLimit, WhenFull } from '../types'
import { NEW_WORK_LIMIT, newWorkLimitIssues, overflowProblem, stepLimit, WHEN_FULL_CHOICES } from '../utils/new-work-limit'
import { Field, inputClass, NumberField } from './fields'

/**
 * How much new work a step takes, and what happens to the rest (SIM-117). With `firstInside`,
 * `stepId` is a sub-process, and this is the limit of that step, the first one inside it (SIM-140).
 */
export default function NewWorkLimitFields({ stepId, limit, people, firstInside }: {
  stepId: string
  limit: NewWorkLimit | undefined
  people: number
  firstInside?: string
}) {
  const workflow = useWorkflowStore((s) => s.map)
  const setMap = useWorkflowStore((s) => s.setMap)
  const fixOverflow = useFixOverflow()
  const set = (next: NewWorkLimit | undefined, what: string, box?: string): void => {
    const current = useWorkflowStore.getState().map
    setMap((firstInside === undefined ? setNewWorkLimit : setBoxLimit)(current, stepId, next), {
      description: `Change ${describeNode(current, stepId)}: ${what}`,
      box: box && `${stepId} newWorkLimit ${box}`,
    })
  }
  const problem = overflowProblem(workflow, stepId)
  const total = limit ? stepLimit(limit, people) : NaN

  return (
    <div className="space-y-2 border-t border-gray-700 pt-2">
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-xs text-gray-400">
          <input type="checkbox" checked={limit !== undefined} onChange={(e) => set(e.target.checked ? { ...NEW_WORK_LIMIT } : undefined, 'limit on new work')} />
          Limit new work
        </label>
        <Tip text={TIPS.newWorkLimit} />
      </div>
      {limit && (
        <>
          {firstInside !== undefined && (
            <p className="text-[11px] text-gray-500">New work is counted at “{firstInside}”, the first step inside, for the people on it. It is the same setting as on that step.</p>
          )}
          <NumberField
            label="New items per person" value={limit.perPerson} min={0}
            onChange={(perPerson) => set({ ...limit, perPerson }, 'new items per person', 'perPerson')}
          />
          <Field label="Per">
            <select className={inputClass} value={limit.per} onChange={(e) => set({ ...limit, per: e.target.value as NewWorkLimit['per'] }, 'limit per day or week')}>
              <option value="day">working day</option>
              <option value="week">week (starts Monday)</option>
            </select>
          </Field>
          {total >= 1 && <p className="text-[11px] text-gray-500">{firstInside === undefined ? 'The step' : 'It'} takes {total} new {total === 1 ? 'item' : 'items'} a {limit.per}, counting everyone, also people who are away.</p>}
          <Field label="When everyone is full" tip={TIPS.whenFull} hint={WHEN_FULL_CHOICES.find((c) => c.id === limit.whenFull)?.effect}>
            <select className={inputClass} value={limit.whenFull} onChange={(e) => set({ ...limit, whenFull: e.target.value as WhenFull }, 'when everyone is full')}>
              {WHEN_FULL_CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </Field>
          {problem && (
            <div role="status" className="space-y-1 rounded bg-yellow-900/50 p-2 text-xs text-yellow-100">
              <p>{problem}</p>
              <button
                type="button" className="rounded bg-blue-600 px-2 py-1 font-medium text-white hover:bg-blue-700"
                onClick={() => fixOverflow(stepId)}
              >
                Fix it
              </button>
            </div>
          )}
          {limit.whenFull === 'sendOutside' && (
            <NumberField
              label="Cost of each item sent outside ($)" value={limit.costPerItem} min={0}
              onChange={(costPerItem) => set({ ...limit, costPerItem }, 'cost of sending work outside', 'costPerItem')}
            />
          )}
          {newWorkLimitIssues(limit, people).map((m) => <p key={m} className="text-xs text-red-400">{m}</p>)}
          <p className="text-[11px] text-gray-500">Starts with default values. Change them to match your work.</p>
        </>
      )}
    </div>
  )
}
