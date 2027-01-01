import { useEffect, useMemo, useRef } from 'react'
import { useWorkflowStore } from '../store/workflowStore'
import { describeNode, joinExits, percentToRate, rateToPercent, removeNodes, splitStep, stepSplits, typeName, updateNode } from '../canvas/workflow-edit'
import { canHoldSteps, stepsInside, turnIntoSubProcess } from '../canvas/sub-process-edit'
import { mapHolding, WAYS_OUT } from '../utils/sub-process'
import { putWayOutToUse } from '../canvas/overflow'
import { subProcessTimes } from '../utils/sub-process-times'
import { formatDuration } from '../results/results-view'
import type { WorkflowNode } from '../types'
import { LOW_SHRINKAGE_WARNING_PERCENT } from '../simulation/des/shrinkage'
import { shrinkagePercentIssue, shrinkagePercentOf } from '../utils/shrinkage-setting'
import { describeWorkingHours, hoursADay, workingHoursOf, type WorkingHours } from '../utils/working-hours'
import { describeShape } from '../utils/arrival-shape'
import { ARRIVAL_UNITS, volumesPer } from '../utils/arrival-volumes'
import type { ArrivalShape, NewWorkLimit, StepTime } from '../types'
import { roleDayMinutes, peopleOn, roleOf } from '../utils/roles'
import { firstStepInside, isOutside, NEW_WORK_LIMIT, paramsOf, sendsOutside, unusedWayOut } from '../utils/new-work-limit'
import { unreachedSteps, whyUnreached } from '../utils/reach'
import { groupName, groupsOf, hasGroups, inputGroup } from '../utils/work-groups'
import CreatesFields from './CreatesFields'
import CurveEditor from './CurveEditor'
import { Field, inputClass, NumberField } from './fields'
import InputMix from './InputMix'
import NewWorkLimitFields from './NewWorkLimitFields'
import OutsideFields from './OutsideFields'
import RoleFields from './RoleFields'
import SendOutFields from './SendOutFields'
import SendWorkHere from './SendWorkHere'
import StepTimes from './StepTimes'
import WorkingHoursEditor from './WorkingHoursEditor'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import { safeCurveMean, stepHandleTimeCurve } from './curve-edit'

interface InspectorProps {
  mode: 'build' | 'run'
  /** Opens the Arrivals screen at this input. */
  onOpenArrivals: (inputId: string) => void
}

/**
 * Changes a node's settings as one edit. `what` is the setting, as named on screen. `box`
 * names the box typed in; leave it out for a one-off choice such as a list or a tick box.
 */
type SetParams = (what: string, params: Record<string, unknown>, box?: string) => void

const exitButtonClass = 'w-full rounded border border-gray-600 px-2 py-1 text-xs text-ink hover:bg-gray-700 disabled:opacity-60'

export default function Inspector({ mode, onOpenArrivals }: InspectorProps) {
  const selectedNodeId = useWorkflowStore((s) => s.selectedNodeId)
  const workflow = useWorkflowStore((s) => s.map)
  /** The main map, with everything the project shares. */
  const whole = useWorkflowStore((s) => s.workflow)
  const setMap = useWorkflowStore((s) => s.setMap)
  const selectNode = useWorkflowStore((s) => s.selectNode)
  const openBox = useWorkflowStore((s) => s.openBox)
  const node = workflow.nodes.find((n) => n.id === selectedNodeId)
  const editable = mode === 'build'

  // Properties was chosen on the map: start at the top of the settings, with an outline round them.
  const panel = useRef<HTMLElement>(null)
  const propertiesRevision = useWorkflowStore((s) => s.propertiesRevision)
  const propertiesPart = useWorkflowStore((s) => s.propertiesPart)
  const lastProperties = useRef(propertiesRevision)
  useEffect(() => {
    if (lastProperties.current === propertiesRevision) return
    lastProperties.current = propertiesRevision
    panel.current?.scrollTo({ top: 0 })
    // In Run the settings are locked, so the panel takes the focus.
    const who = propertiesPart === 'who' ? panel.current?.querySelector<HTMLSelectElement>('select[data-who]:enabled') : null
    ;(who ?? panel.current)?.focus()
  }, [propertiesRevision, propertiesPart])

  const setParams: SetParams = (what, params, box) => {
    if (!node) return
    const current = useWorkflowStore.getState().map
    setMap(updateNode(current, node.id, { params }), {
      description: `Change ${describeNode(current, node.id)}: ${what}`,
      box: box && `${node.id} ${box}`,
    })
  }
  const p = (node?.params ?? {}) as Record<string, unknown>

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Inspector"
      className="w-64 shrink-0 bg-gray-800 border-l border-gray-700 p-4 overflow-y-auto focus:outline focus:outline-2 focus:-outline-offset-2 focus:outline-blue-500"
    >
      <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Inspector</h2>

      {!node && (
        <div className="space-y-3">
          <p className="text-xs text-gray-500">Select a node to see or change its settings.</p>
          <RunSettings editable={editable} />
        </div>
      )}

      {node && (
        <fieldset disabled={!editable} className="min-w-0 space-y-3">
          <div className="text-xs text-gray-400">
            {isOutside(node) ? 'Outside step' : typeName(node)} <span className="font-mono text-gray-500">· {node.id}</span>
          </div>

          {node.type !== 'wayin' && node.type !== 'wayout' && <Field label="Name" tip={TIPS.name}>
            <input
              className={inputClass}
              value={node.label}
              onChange={(e) => {
                const next = updateNode(useWorkflowStore.getState().map, node.id, { label: e.target.value })
                setMap(next, { description: `Rename to ${describeNode(next, node.id)}`, box: `${node.id} name` })
              }}
            />
          </Field>}

          <Unreached node={node} />
          {isOutside(node) && editable && <SendWorkHere key={node.id} vendor={node} />}

          {node.type === 'input' && (
            <>
              {volumesPer(p) === undefined && (
                <>
                  <NumberField label="Work arriving" tip={TIPS.workArriving} value={p.demandRate} min={0} onChange={(v) => setParams('work arriving', { demandRate: v }, 'demandRate')} />
                  <Field label="Per" tip={TIPS.per}>
                    <select className={inputClass} value={String(p.demandUnit ?? '')} onChange={(e) => setParams('the unit of arrivals', { demandUnit: e.target.value })}>
                      {ARRIVAL_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </Field>
                </>
              )}
              <p className="text-[11px] text-gray-500">
                New work varies at random around this average. It {describeShape(p.arrivalShape as ArrivalShape | undefined, volumesPer(p))}
              </p>
              <button type="button" className={exitButtonClass} onClick={() => onOpenArrivals(node.id)}>Set when work arrives</button>
              {hasGroups(whole) && (
                <Field label="Brings in" tip={TIPS.inputGroup}>
                  <select
                    className={inputClass} value={inputGroup(whole, node)}
                    // A mix of its own is about the types of the other group.
                    onChange={(e) => setParams('what it brings in', { groupId: e.target.value, workTypeMix: undefined })}
                  >
                    {groupsOf(whole).map((g) => <option key={g.id} value={g.id}>{groupName(g)}</option>)}
                  </select>
                </Field>
              )}
              <InputMix
                groupId={inputGroup(whole, node)}
                mix={p.workTypeMix as Record<string, number> | undefined}
                onChange={(workTypeMix, box) => setParams('mix of work types', { workTypeMix }, box && `workTypeMix ${box}`)}
              />
            </>
          )}

          {isOutside(node) && (
            <>
              <OutsideFields node={node} setParams={setParams} />
              <CreatesFields step={node} onChange={(what, creates) => setParams(what, { creates })} />
            </>
          )}

          {node.inside && <SubProcessFields box={node} />}

          {node.type === 'processor' && !node.inside && !isOutside(node) && (
            <StepFields
              node={node}
              params={p}
              setParams={setParams}
              splits={stepSplits(workflow, node.id)}
              onSplit={() => {
                const current = useWorkflowStore.getState().map
                setMap(splitStep(current, node.id), { description: `Split the work of ${describeNode(current, node.id)}` })
              }}
              onJoin={() => {
                const current = useWorkflowStore.getState().map
                setMap(joinExits(current, node.id), { description: `Use one exit for ${describeNode(current, node.id)}` })
              }}
            />
          )}

          {editable && canHoldSteps(workflow, node) && (
            <div className="pt-2 border-t border-gray-700 space-y-2">
              <button
                type="button"
                className={exitButtonClass}
                onClick={() => {
                  const current = useWorkflowStore.getState().map
                  setMap(turnIntoSubProcess(current, node.id), { description: `Turn ${describeNode(current, node.id)} into a sub-process` })
                  openBox(node.id)
                }}
              >
                Turn into a sub-process
              </button>
              <p className="text-[11px] text-gray-500">Gives this step a map of its own. Its settings move inside, and its lines stay.</p>
            </div>
          )}

          {node.type === 'wayin' && <p className="text-xs text-gray-500">Work that reaches the sub-process starts here. It has no settings.</p>}
          {node.type === 'wayout' && (
            <p className="text-xs text-gray-500">
              Work that reaches this leaves the sub-process by the {WAYS_OUT.find((o) => o.id === node.params?.port)?.dot} dot, “{node.label}”.
            </p>
          )}
          {node.type === 'wayout' && node.params?.port === 'overflow' && <UnusedWayOut editable={editable} />}
          {node.type === 'junction' && (
            <p className="text-xs text-gray-500">Joins two flows into one. It has no settings.</p>
          )}
          {node.type === 'endpoint' && <p className="text-xs text-gray-500">Work that reaches here is finished.</p>}

          {editable && node.type !== 'wayin' && (
            <button
              type="button"
              className="w-full rounded border border-red-700 px-2 py-1 text-xs text-red-300 hover:bg-red-900/40"
              onClick={() => {
                const current = useWorkflowStore.getState().map
                setMap(removeNodes(current, [node.id]), { description: `Delete ${describeNode(current, node.id)}` })
                selectNode(null)
              }}
            >
              Delete {typeName(node).toLowerCase()}
            </button>
          )}
        </fieldset>
      )}
    </aside>
  )
}

/** Says when the settings below do nothing, because no work gets to this box. */
function Unreached({ node }: { node: WorkflowNode }) {
  const workflow = useWorkflowStore((s) => s.workflow)
  const unreached = useMemo(() => unreachedSteps(workflow), [workflow])
  if (!unreached.has(node.id)) return null
  const why = whyUnreached(workflow, node)
  return <p role="status" className="rounded bg-yellow-900/50 p-2 text-xs text-yellow-100">{why[0].toUpperCase() + why.slice(1)}</p>
}

/** What to do with a purple way out that nothing leads to, and a button that does it. */
function UnusedWayOut({ editable }: { editable: boolean }) {
  const workflow = useWorkflowStore((s) => s.workflow)
  const boxId = useWorkflowStore((s) => s.openBoxId)
  const setWorkflow = useWorkflowStore((s) => s.setWorkflow)
  const unused = boxId === null ? null : unusedWayOut(workflow, boxId)
  if (!unused) return null
  const step = mapHolding(workflow, unused.stepId ?? '').nodes.find((n) => n.id === unused.stepId)
  const limit = paramsOf(step).newWorkLimit ?? NEW_WORK_LIMIT
  const sending = sendsOutside(step)
  return (
    <div role="status" className="space-y-2 rounded bg-yellow-900/50 p-2 text-xs text-yellow-100">
      <p>{unused.why}</p>
      {step && editable && (
        <>
          <button
            type="button" className="rounded bg-blue-600 px-2 py-1 font-medium text-white hover:bg-blue-700"
            onClick={() => setWorkflow(putWayOutToUse(workflow, step.id), { description: `Send work of “${step.label || step.id}” outside`, map: boxId })}
          >
            Set it up
          </button>
          <p>
            {sending ? 'The work this step sends outside then leaves by this, and goes to a vendor on the main map.' : <>“{step.label || step.id}” then takes {Number.isFinite(limit.perPerson) ? limit.perPerson : '?'} new for each person a {limit.per}. The rest leaves by this, and goes to a vendor on the main map. You can change the numbers on that step, or choose there to send work outside after hours or after a wait.</>}
          </p>
        </>
      )}
    </div>
  )
}

/** What is inside a sub-process, and how to get there. Its people and times are on the steps inside. */
function SubProcessFields({ box }: { box: WorkflowNode }) {
  const workflow = useWorkflowStore((s) => s.workflow)
  const openBox = useWorkflowStore((s) => s.openBox)
  const times = subProcessTimes(workflow, box)
  const steps = stepsInside(box)
  const first = firstStepInside(box)
  return (
    <div className="space-y-2 text-xs text-gray-400">
      <p>{steps} {steps === 1 ? 'step' : 'steps'} inside. People and times are set on those.</p>
      {times ? (
        <dl className="space-y-1">
          <div className="flex items-center justify-between"><dt>Work per item</dt><dd className="flex items-center gap-1 text-ink">{formatDuration(times.work)} <Tip text={TIPS.subProcessWork} /></dd></div>
          <div className="flex items-center justify-between"><dt>Start to finish</dt><dd className="flex items-center gap-1 text-ink">at least {formatDuration(times.atLeast)} <Tip text={TIPS.subProcessStartToFinish} /></dd></div>
        </dl>
      ) : <p>Its times show here once every step inside is connected and filled in.</p>}
      {/* Not a form control, so that it still works in Run, where the settings are locked. */}
      <a
        href="#open"
        role="button"
        className={`block text-center ${exitButtonClass}`}
        onClick={(e) => { e.preventDefault(); openBox(box.id) }}
      >
        Open sub-process
      </a>
      {first
        ? (
          <>
            <NewWorkLimitFields stepId={box.id} limit={paramsOf(first).newWorkLimit} people={peopleOn(workflow, first)} firstInside={first.label || first.id} />
            <SendOutFields stepId={box.id} step={first} firstInside={first.label || first.id} />
          </>
        )
        : <p className="border-t border-gray-700 pt-2">To limit new work or send it outside, open it and draw a line from the way in to a step with people.</p>}
    </div>
  )
}

function StepFields({ node, params: p, setParams, splits, onSplit, onJoin }: {
  node: WorkflowNode
  params: Record<string, unknown>
  setParams: SetParams
  splits: boolean
  onSplit: () => void
  onJoin: () => void
}) {
  const pct = (key: string): number => (typeof p[key] === 'number' ? rateToPercent(p[key] as number) : NaN)
  const igo = pct('igoRate')
  const nigo = pct('nigoRate')
  const esc = pct('escalationRate')
  const total = igo + nigo + esc
  const workflow = useWorkflowStore((s) => s.workflow)
  const role = roleOf(workflow, node)
  const dayMinutes = role ? roleDayMinutes(role) : hoursADay((p.workingHours as WorkingHours | undefined) ?? workingHoursOf(workflow.settings)) * 60
  const totalOk = Number.isFinite(total) && Math.abs(total - 100) < 1e-6

  return (
    <>
      <RoleFields step={node}>
      <NumberField label="People on the step" tip={TIPS.people} value={p.staffCount} step={1} min={1} onChange={(v) => setParams('people on the step', { staffCount: v }, 'staffCount')} />
      <StepHours own={p.workingHours as WorkingHours | undefined} onChange={(w, box) => setParams('working hours', { workingHours: w }, box && `workingHours ${box}`)} />
      </RoleFields>
      <CurveEditor
        label="Handle time"
        tip={TIPS.handleTime}
        unit="min"
        dayMinutes={dayMinutes}
        curve={stepHandleTimeCurve(p)}
        onChange={(curve, box) => {
          // Keep the average alongside, for the node card and older readers of the file.
          const params = { handleTimeCurve: curve, meanHandleTime: safeCurveMean(curve) }
          setParams('handle time', params, box && `handleTime ${box}`)
        }}
      />
      <StepTimes
        stepId={node.id}
        dayMinutes={dayMinutes}
        stepCurve={stepHandleTimeCurve(p)}
        times={p.timeByType as Record<string, StepTime> | undefined}
        onChange={(workType, timeByType, box) => setParams(`time for ${workType}`, { timeByType }, box && `timeByType ${box}`)}
      />

      <NewWorkLimitFields stepId={node.id} limit={p.newWorkLimit as NewWorkLimit | undefined} people={peopleOn(workflow, node)} />
      <SendOutFields stepId={node.id} step={node} />

      {splits ? (
        <div className="pt-2 border-t border-gray-700 space-y-2">
          <div className="text-xs text-gray-400">Where finished work goes (%)</div>
          <NumberField label="In good order (IGO)" tip={TIPS.inGoodOrder} value={igo} min={0} onChange={(v) => setParams('in good order', { igoRate: percentToRate(v) }, 'igoRate')} />
          <NumberField label="Not in good order (NIGO)" tip={TIPS.notInGoodOrder} value={nigo} min={0} onChange={(v) => setParams('not in good order', { nigoRate: percentToRate(v) }, 'nigoRate')} />
          <NumberField label="Escalated" tip={TIPS.escalated} value={esc} min={0} onChange={(v) => setParams('escalated', { escalationRate: percentToRate(v) }, 'escalationRate')} />
          <div className={`text-xs ${totalOk ? 'text-gray-400' : 'text-red-400 font-semibold'}`}>
            Total {Number.isFinite(total) ? +total.toFixed(4) : '—'}% {totalOk ? '' : '(must be exactly 100%)'}
          </div>
          <button type="button" className={exitButtonClass} onClick={onJoin}>Use one exit</button>
          <p className="text-[11px] text-gray-500">Sends everything down one line and removes the others.</p>
        </div>
      ) : (
        <div className="pt-2 border-t border-gray-700 space-y-2">
          <div className="text-xs text-gray-400">All finished work leaves by one exit.</div>
          <button type="button" className={exitButtonClass} onClick={onSplit}>Split the work</button>
          <p className="text-[11px] text-gray-500">Adds exits for work that is not in good order or is escalated.</p>
        </div>
      )}

      <CreatesFields step={node} onChange={(what, creates) => setParams(what, { creates })} />

      <NumberField
        label="Overload at backlog (× daily intake)"
        tip={TIPS.overload}
        value={p.failThreshold}
        min={0}
        onChange={(v) => setParams('overload', { failThreshold: v }, 'failThreshold')}
      />
    </>
  )
}

/** A step works the shared hours unless it is given its own. */
function StepHours({ own, onChange }: { own: WorkingHours | undefined; onChange: (w: WorkingHours | undefined, box?: string) => void }) {
  const shared = workingHoursOf(useWorkflowStore((s) => s.workflow.settings))
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-xs text-gray-400">
          <input type="checkbox" checked={own !== undefined} onChange={(e) => onChange(e.target.checked ? shared : undefined)} />
          Own working hours
        </label>
        <Tip text={TIPS.ownHours} />
      </div>
      {own
        ? <WorkingHoursEditor value={own} onChange={onChange} />
        : <p className="text-[11px] text-gray-500">Same as every step: {describeWorkingHours(shared)}.</p>}
    </div>
  )
}

/** Settings for the whole simulation, saved in the project file. */
function RunSettings({ editable }: { editable: boolean }) {
  const settings = useWorkflowStore((s) => s.workflow.settings)
  const setMap = useWorkflowStore((s) => s.setMap)
  const percent = shrinkagePercentOf(settings)
  const issue = shrinkagePercentIssue(percent)
  const low = !issue && percent < LOW_SHRINKAGE_WARNING_PERCENT
  return (
    <fieldset disabled={!editable} className="pt-2 border-t border-gray-700 space-y-2">
      <div className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Simulation settings</div>
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs text-gray-400">
          Working hours <Tip text={TIPS.workingHours} />
        </div>
        <WorkingHoursEditor
          value={workingHoursOf(settings)}
          onChange={(workingHours, box) => {
            const w = useWorkflowStore.getState().map
            setMap(
              { ...w, settings: { ...w.settings, workingHours } },
              { description: 'Change the shared working hours', box: box && `shared workingHours ${box}` },
            )
          }}
        />
        <p className="text-[11px] text-gray-500">Used by every step that has no hours or role of its own.</p>
      </div>
      <NumberField
        label="Shrinkage (%)"
        tip={TIPS.shrinkage}
        hint="Paid time not available for work: holidays, sickness, breaks, meetings, training. Applies to every step without a role."
        value={percent}
        min={0}
        onChange={(v) => {
          const w = useWorkflowStore.getState().map
          setMap(
            { ...w, settings: { ...w.settings, shrinkagePercent: v } },
            { description: 'Change shrinkage', box: 'shrinkage' },
          )
        }}
      />
      {issue && <p className="text-xs text-red-400">{issue}</p>}
      {low && (
        <p className="text-xs text-yellow-400">
          {percent === 0 ? 'No shrinkage: every paid minute counts as working time.' : `Below ${LOW_SHRINKAGE_WARNING_PERCENT}% is low for most offices.`}
        </p>
      )}
    </fieldset>
  )
}
