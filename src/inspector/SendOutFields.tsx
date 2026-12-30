import { setBoxSendOut, setSendOut } from '../canvas/overflow'
import { useFixOverflow } from '../canvas/use-fix-overflow'
import { describeNode } from '../canvas/workflow-edit'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { SendOut, WorkflowNode } from '../types'
import { overflowProblem, paramsOf, sendsOut } from '../utils/new-work-limit'
import { roleOf } from '../utils/roles'
import { DEFAULT_LONGEST_WAIT, matchVendor, SEND_OUT, sendOutIssues, vendorOf, vendorProblem } from '../utils/send-out'
import { typesAt } from '../utils/work-groups'
import { describeWorkingHours, isAroundTheClock, workingHoursOf } from '../utils/working-hours'
import { workTypeName } from '../utils/work-types'
import { Field, FixBox, inputClass, NumberField } from './fields'

/**
 * Work that a step sends outside after hours, or once it has waited too long (SIM-65, SIM-137).
 * With `firstInside`, `stepId` is a sub-process and `step` the first step inside it, whose setting this is.
 */
export default function SendOutFields({ stepId, step, firstInside }: { stepId: string; step: WorkflowNode; firstInside?: string }) {
  const map = useWorkflowStore((s) => s.map)
  const workflow = useWorkflowStore((s) => s.workflow)
  const setMap = useWorkflowStore((s) => s.setMap)
  const setWorkflow = useWorkflowStore((s) => s.setWorkflow)
  const openBoxId = useWorkflowStore((s) => s.openBoxId)
  const fixOverflow = useFixOverflow()
  const p = paramsOf(step)
  const { sendOut, newWorkLimit } = p
  const limitSendsToo = newWorkLimit?.whenFull === 'sendOutside'
  const set = (next: SendOut | undefined, what: string, box?: string): void => {
    const current = useWorkflowStore.getState().map
    setMap((firstInside === undefined ? setSendOut : setBoxSendOut)(current, stepId, next), {
      description: `Change ${describeNode(current, stepId)}: ${what}`,
      box: box && `${stepId} sendOut ${box}`,
    })
  }
  const types = typesAt(workflow, step.id)
  const named = (id: string): string => { const t = types.find((x) => x.id === id); return t ? workTypeName(t) : id }
  const role = roleOf(workflow, step)
  const hours = role ? role.shifts : [p.workingHours ?? workingHoursOf(workflow.settings)]
  const alwaysOn = hours.some(isAroundTheClock)
  const problem = sendsOut(p) ? overflowProblem(map, stepId) : null
  const vendor = vendorProblem(workflow, step.id)
  const goesTo = vendorOf(workflow, step.id)
  const withType = (id: string, value: number | 'never' | undefined): SendOut['byType'] => {
    const { [id]: _old, ...rest } = sendOut?.byType ?? {}
    const next = value === undefined ? rest : { ...rest, [id]: value }
    return Object.keys(next).length > 0 ? next : undefined
  }

  return (
    <div className="space-y-2 border-t border-gray-700 pt-2">
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-xs text-gray-400">
          <input type="checkbox" checked={sendOut !== undefined} onChange={(e) => set(e.target.checked ? { ...SEND_OUT } : undefined, 'send work outside')} />
          Send work outside
        </label>
        <Tip text={TIPS.sendOut} />
      </div>
      {!sendOut && vendor && <FixBox text={vendor.why} fix="Do the same there" onFix={() => setWorkflow(matchVendor(workflow, step.id), { description: 'Get the vendor ready', map: openBoxId })} />}
      {sendOut && (
        <>
          {firstInside !== undefined && <p className="text-[11px] text-gray-500">This is about “{firstInside}”, the first step inside. It is the same setting as on that step.</p>}
          {problem && !limitSendsToo && <FixBox text={problem} onFix={() => fixOverflow(stepId)} />}
          {vendor && <FixBox text={vendor.why} fix="Use the same as here" onFix={() => setWorkflow(matchVendor(workflow, step.id), { description: 'Get the vendor ready', map: openBoxId })} />}
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-xs text-ink">
              <input type="checkbox" checked={sendOut.afterHours} onChange={(e) => set({ ...sendOut, afterHours: e.target.checked }, 'send after hours')} />
              After hours
            </label>
            <Tip text={TIPS.sendAfterHours} />
          </div>
          {sendOut.afterHours && (alwaysOn
            ? <p className="text-[11px] text-yellow-400">Somebody is on duty around the clock, so nothing is after hours yet. Change the working hours{role ? ' of the role' : ''} first.</p>
            : <p className="text-[11px] text-gray-500">On duty {hours.map(describeWorkingHours).join('; ')}. Work that arrives at any other time goes outside at once.</p>)}
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-xs text-ink">
              <input
                type="checkbox" checked={sendOut.longestWait !== undefined}
                onChange={(e) => set({ ...sendOut, longestWait: e.target.checked ? DEFAULT_LONGEST_WAIT : undefined }, 'send after a wait')}
              />
              When it waits too long
            </label>
            <Tip text={TIPS.sendAfterWait} />
          </div>
          {sendOut.longestWait !== undefined && (
            <NumberField label="Longest wait (minutes)" value={sendOut.longestWait} min={0} onChange={(longestWait) => set({ ...sendOut, longestWait }, 'longest wait', 'longestWait')} />
          )}
          {types.length > 1 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-gray-400">By work type <Tip text={TIPS.sendByType} /></div>
              {types.map((t) => {
                const own = sendOut.byType?.[t.id]
                return (
                  <div key={t.id} className="space-y-1">
                    <Field label={workTypeName(t)}>
                      <select
                        className={inputClass} value={own === undefined ? 'same' : own === 'never' ? 'never' : 'own'}
                        onChange={(e) => set({
                          ...sendOut, byType: withType(t.id, e.target.value === 'same' ? undefined : e.target.value === 'never' ? 'never' : sendOut.longestWait ?? DEFAULT_LONGEST_WAIT),
                        }, `send ${workTypeName(t)} outside`)}
                      >
                        <option value="same">Same as above</option>
                        <option value="own">Its own longest wait</option>
                        <option value="never">Never sent outside</option>
                      </select>
                    </Field>
                    {typeof own === 'number' && (
                      <NumberField label={`Longest wait for ${workTypeName(t)} (minutes)`} value={own} min={0} onChange={(v) => set({ ...sendOut, byType: withType(t.id, v) }, `longest wait for ${workTypeName(t)}`, `byType ${t.id}`)} />
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {limitSendsToo
            ? <p className="text-[11px] text-gray-500">Each item costs the same as one sent outside by the limit above.</p>
            : <NumberField label="Cost of each item sent outside ($)" value={sendOut.costPerItem} min={0} onChange={(costPerItem) => set({ ...sendOut, costPerItem }, 'cost of sending work outside', 'costPerItem')} />}
          {sendOutIssues(sendOut, named).map((m) => <p key={m} className="text-xs text-red-400">{m}</p>)}
          {!sendsOut(p) && <p className="text-[11px] text-yellow-400">Choose at least one reason, or nothing is sent outside.</p>}
          {goesTo && !vendor && <p className="text-[11px] text-gray-500">Goes to “{goesTo.label || goesTo.id}”. How long it takes there is set on that step.</p>}
          <p className="text-[11px] text-gray-500">Starts with default values. Change them to match your work.</p>
        </>
      )}
    </div>
  )
}
