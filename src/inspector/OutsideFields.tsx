import { useWorkflowStore } from '../store/workflowStore'
import type { CurveSpec } from '../simulation/des/curves'
import Tip from '../tips/Tip'
import { TIME_AWAY_CHOICES, TIME_AWAY_UNIT } from '../tips/time-away-tips'
import { TIPS } from '../tips/tips'
import type { ProcessorParams, WorkflowNode } from '../types'
import { addParty, needsPercent, OWN_PARTY, ownTimeAway, partiesOf, partyName, removeParty, renameParty, usedBy, waitsOn } from '../utils/parties'
import { withNeed, withStepTime, workTypeName } from '../utils/work-types'
import { typesAt } from '../utils/work-groups'
import { curveWithMean, safeCurveMean, stepHandleTimeCurve } from './curve-edit'
import CurveEditor from './CurveEditor'
import { Field, inputClass, NumberField } from './fields'

/** The world clock runs outside our hours, so a day away is 24 hours. */
const DAY_AWAY = 1440

type SetParams = (what: string, params: Record<string, unknown>, box?: string) => void

/** An outside step: who the work waits on, why, how long, and how much of it needs this at all (SIM-57). */
export default function OutsideFields({ node, setParams }: { node: WorkflowNode; setParams: SetParams }) {
  const workflow = useWorkflowStore((s) => s.workflow)
  const p = (node.params ?? {}) as Partial<ProcessorParams>
  const parties = partiesOf(workflow)
  const party = waitsOn(node)
  const curve = stepHandleTimeCurve(node.params ?? {})
  const types = typesAt(workflow, node.id)

  return (
    <>
      <Field label="Waiting on" tip={TIPS.waitingOn}>
        <select className={inputClass} value={party} onChange={(e) => setParams('who it waits on', { waitingOn: e.target.value })}>
          {partyName(parties, party) === undefined && <option value={party}>Choose…</option>}
          {parties.map((x) => <option key={x.id} value={x.id}>{partyName(parties, x.id)}</option>)}
        </select>
      </Field>
      <PartyList />
      <Field label="Pending reason" tip={TIPS.pendingReason}>
        <input
          className={inputClass}
          value={p.pendingReason ?? ''}
          placeholder={node.label}
          onChange={(e) => setParams('pending reason', { pendingReason: e.target.value }, 'pendingReason')}
        />
      </Field>
      <CurveEditor
        label="Time away"
        tip={TIPS.timeOutside}
        choiceHelp={TIME_AWAY_CHOICES}
        unitTip={TIME_AWAY_UNIT}
        unit="min"
        dayMinutes={DAY_AWAY}
        curve={curve}
        onChange={(c, box) => setParams('time away', { handleTimeCurve: c, meanHandleTime: safeCurveMean(c) }, box && `handleTime ${box}`)}
      />
      <NumberField
        label="Work that needs this (%)" tip={TIPS.needsPercent} min={0} value={needsPercent(p)}
        onChange={(v) => setParams('work that needs this', { needsPercent: v }, 'needsPercent')}
      />

      {types.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-gray-400">
            By work type <Tip text={TIPS.outsideByType} />
          </div>
          {types.map((type) => {
            const name = workTypeName(type)
            const time = ownTimeAway(p, type.id)
            const own = time !== undefined || p.needsByType?.[type.id] !== undefined
            const setTime = (next: CurveSpec, box?: string): void =>
              setParams(`time away for ${name}`, { timeByType: withStepTime(p.timeByType, type.id, next) }, box && `timeByType ${type.id} ${box}`)
            return (
              <div key={type.id} className="space-y-2">
                <label className="flex items-center gap-2 text-xs text-gray-400">
                  <input
                    type="checkbox"
                    checked={own}
                    // Starts from the numbers above, so that switching changes nothing yet.
                    onChange={(e) => setParams(`own numbers for ${name}`, {
                      needsByType: withNeed(p.needsByType, type.id, e.target.checked ? needsPercent(p) : undefined),
                      timeByType: withStepTime(p.timeByType, type.id, e.target.checked ? curve ?? curveWithMean('lognormal', NaN) : undefined),
                    })}
                  />
                  <span className="truncate" title={name}>{name} has its own</span>
                </label>
                {own && (
                  <div className="space-y-2 border-l-2 border-gray-600 pl-2">
                    <NumberField
                      label={`${name} that needs this (%)`} min={0} value={needsPercent(p, type.id)}
                      onChange={(v) => setParams(`${name} that needs this`, { needsByType: withNeed(p.needsByType, type.id, v) }, `needsByType ${type.id}`)}
                    />
                    <CurveEditor label={`Time away for ${name}`} tip={TIPS.timeOutside} choiceHelp={TIME_AWAY_CHOICES} unitTip={TIME_AWAY_UNIT} unit="min" dayMinutes={DAY_AWAY} curve={time ?? curve} onChange={setTime} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
      <p className="text-[11px] text-gray-500">These start with defaults you can change. The cost of sending work out is set on the step that sends it.</p>
    </>
  )
}

/** The parties of the whole project. Changing one here changes it everywhere. */
function PartyList() {
  const workflow = useWorkflowStore((s) => s.workflow)
  const setMap = useWorkflowStore((s) => s.setMap)
  const current = () => useWorkflowStore.getState().map
  const parties = partiesOf(workflow)
  return (
    <details className="text-xs text-gray-400">
      <summary className="cursor-pointer">Change this list</summary>
      <ul className="mt-2 space-y-1">
        {parties.map((x) => {
          const steps = usedBy(workflow, x.id)
          const why = x.id === OWN_PARTY ? 'Time in our own queues waits on this one, so it stays.' : steps.length > 0 ? `Used by ${steps.join(', ')}.` : ''
          return (
            <li key={x.id} className="flex items-center gap-1">
              <input
                className={inputClass}
                aria-label={`Name of ${partyName(parties, x.id)}`}
                value={x.name}
                onChange={(e) => setMap(renameParty(current(), x.id, e.target.value) , { description: 'Rename who work waits on', box: `party ${x.id}` })}
              />
              <button
                type="button"
                className="rounded px-1 text-ink hover:bg-gray-700 disabled:opacity-40"
                aria-label={`Remove ${partyName(parties, x.id)}`}
                title={why || 'Remove'}
                disabled={why !== ''}
                onClick={() => setMap(removeParty(current(), x.id), { description: `Remove “${partyName(parties, x.id)}” from who work waits on` })}
              >
                ×
              </button>
            </li>
          )
        })}
      </ul>
      <button
        type="button"
        className="mt-2 w-full rounded border border-gray-600 px-2 py-1 text-ink hover:bg-gray-700"
        onClick={() => setMap(addParty(current()).workflow, { description: 'Add to who work waits on' })}
      >
        Add another
      </button>
    </details>
  )
}
