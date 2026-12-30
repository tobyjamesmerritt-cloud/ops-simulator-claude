import { flattenSubProcesses } from '../utils/sub-process'
import { Fragment, useState } from 'react'
import CurveEditor from '../inspector/CurveEditor'
import { safeCurveMean } from '../inspector/curve-edit'
import { Field, inputClass, NumberField } from '../inspector/fields'
import type { ClosedWithoutPayment, WorkType, WorkTypeGroup } from '../project/project'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { Workflow, WorkflowNode } from '../types'
import {
  addWorkType, minutesPerTouch, ownMix, NEW_CLOSED_WITHOUT_PAYMENT, NEW_WORK_TYPE, removeWorkType, setClosedWithoutPayment, sharesTotal100,
  targetIssue, totalShare, updateWorkType, workTypeIssues, workTypeName, workTypesOf,
} from '../utils/work-types'
import {
  addGroup, closedGroup, DEFAULT_GROUP_NAMES, groupName, groupsOf, hasGroups, inputGroup, removeGroup, renameGroup, scaleShares, typesInGroup, whyKeepGroup,
} from '../utils/work-groups'
import GroupGuideBox from './GroupGuideBox'
import { hoursADay, workingHoursOf } from '../utils/working-hours'

const cardClass = 'rounded-lg border border-gray-700 bg-gray-800 p-4'
const buttonClass = 'rounded bg-gray-700 px-3 py-1 text-sm hover:bg-gray-600'

const shown = (n: number, unit = ''): string => (Number.isFinite(n) ? `${Math.round(n * 10) / 10}${unit}` : '—')

/** The shared working day, for a time entered in days. */
const useDayMinutes = (): number => hoursADay(workingHoursOf(useWorkflowStore((s) => s.workflow.settings))) * 60

/** Applies an edit to the latest workflow, so quick edits in a row never undo each other. */
function edit(change: (w: Workflow) => Workflow, description: string, box?: string): void {
  const { workflow, setWorkflow } = useWorkflowStore.getState()
  setWorkflow(change(workflow), { description, box })
}

/** The kinds of work, how much there is of each and how long people spend on it (REQ-038). */
export default function WorkTypesScreen() {
  const workflow = useWorkflowStore((s) => s.workflow)
  const types = workTypesOf(workflow)
  const closed = workflow.closedWithoutPayment
  const groups = groupsOf(workflow)
  const grouped = hasGroups(workflow)
  const problems = workTypeIssues(types, closed, groups)

  return (
    <main className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold">Work types</h1>
          <p className="text-sm text-gray-400">
            The kinds of work that come in, how much there is of each, and how long people spend on it.
            {types.length === 0 && ' Without any, all work is treated alike.'}
          </p>
        </div>

        {grouped ? groups.map((g) => <TypesCard key={g.id} group={g} />) : <TypesCard />}

        <div className="flex items-center gap-3">
          <button type="button" className={`whitespace-nowrap ${buttonClass}`} onClick={() => edit(addGroup, 'Add a group of work types')}>+ Add a group</button>
          <p className="text-xs text-gray-500">
            {grouped
              ? 'A group is work that shares one 100%. Each card says how its work moves over the map, and what is still missing.'
              : `Use groups when one kind of work creates another, such as ${DEFAULT_GROUP_NAMES[1]} that become ${DEFAULT_GROUP_NAMES[0]}. The types above become the first group.`}
          </p>
        </div>

        <ClosedEarly closed={closed} nodes={flattenSubProcesses(workflow).workflow.nodes} workflow={workflow} />

        {problems.length > 0 && (
          <ul role="status" className="ml-4 list-disc text-xs text-red-400">
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        {types.length > 0 && (
          <p className="text-xs text-gray-500">
            To use the touch times in a run, select a step on the map and set its time for a work type to “One touch”.
            Until then the step’s own handle time applies.
          </p>
        )}
      </div>
    </main>
  )
}

/** The types of one group, or of the whole project when it has no groups. */
function TypesCard({ group }: { group?: WorkTypeGroup }) {
  const workflow = useWorkflowStore((s) => s.workflow)
  const [openTime, setOpenTime] = useState<string | null>(null)
  const types = group ? typesInGroup(workflow, group.id) : workTypesOf(workflow)
  const withOwnMix = workflow.nodes.filter((n) => ownMix(n) && (!group || inputGroup(workflow, n) === group.id)).map((n) => `“${n.label || n.id}”`)

  const add = (): void => {
    edit((w) => addWorkType(w, group?.id), 'Add a work type')
    setOpenTime(null)
  }

  return (
    <section className={cardClass} aria-label={group ? groupName(group) : 'Work types'}>
      {group && <GroupHeader group={group} />}
      {group && <GroupGuideBox group={group} />}
      {types.length > 0 && (
        <table className="w-full table-fixed text-left text-sm">
          <thead className="text-xs text-gray-400">
            <tr>
              <th className="w-[26%] pb-2 pr-3 font-normal">Name</th>
              <Heading label="Share (%)" tip={TIPS.workTypeShare} />
              <Heading label="Touches" tip={TIPS.touches} />
              <Heading label="Touch time" tip={TIPS.touchTime} />
              <Heading label="Half closed by (day)" tip={TIPS.target} />
              <Heading label="90% closed by (day)" tip={TIPS.target} />
              {group && <Heading label="Group" tip={TIPS.workGroup} />}
              <th className="w-8 pb-2"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {types.map((type) => (
              <Row key={type.id} type={type} group={group} timeOpen={openTime === type.id} toggleTime={() => setOpenTime(openTime === type.id ? null : type.id)} />
            ))}
          </tbody>
          <tfoot>
            <Totals types={types} groupId={group?.id} />
          </tfoot>
        </table>
      )}
      {types.length > 0 && withOwnMix.length > 0 && (
        <p className="mt-2 text-xs text-gray-400">
          These shares are not used by {withOwnMix.join(', ')}, which {withOwnMix.length === 1 ? 'has a mix of its' : 'have a mix of their'} own.
          To change it, right-click the input on the map and choose Properties.
        </p>
      )}
      <button type="button" onClick={add} className={`${buttonClass} ${types.length > 0 ? 'mt-3' : ''}`}>+ Add work type</button>
      <p className="mt-2 text-xs text-gray-500">
        A new work type starts with default values: {NEW_WORK_TYPE.touches} touch, {NEW_WORK_TYPE.touchTime.mean / 60} hours
        and half closed in {NEW_WORK_TYPE.target.halfClosedDays / 7} weeks. Change them to match your work.
      </p>
    </section>
  )
}

function GroupHeader({ group }: { group: WorkTypeGroup }) {
  const why = whyKeepGroup(useWorkflowStore((s) => s.workflow), group.id)
  return (
    <div className="mb-3 flex items-center gap-2">
      <input
        aria-label={`Name of the group ${groupName(group)}`} className={`${inputClass} max-w-xs font-semibold`} value={group.name}
        onChange={(e) => edit((w) => renameGroup(w, group.id, e.target.value), `Rename group to “${e.target.value}”`, `${group.id} name`)}
      />
      <Tip text={TIPS.workGroup} />
      <button
        type="button" disabled={why !== null} title={why ?? undefined} className={`ml-auto ${buttonClass} disabled:opacity-40`}
        onClick={() => edit((w) => removeGroup(w, group.id), `Remove group “${groupName(group)}”`)}
      >
        Remove group
      </button>
    </div>
  )
}

function Heading({ label, tip }: { label: string; tip: string }) {
  return (
    <th className="pb-2 pr-3 font-normal">
      <span className="inline-flex items-center gap-1">{label} <Tip text={tip} /></span>
    </th>
  )
}

function Row({ type, group, timeOpen, toggleTime }: { type: WorkType; group?: WorkTypeGroup; timeOpen: boolean; toggleTime: () => void }) {
  const dayMinutes = useDayMinutes()
  const groups = groupsOf(useWorkflowStore((s) => s.workflow))
  const columns = group ? 8 : 7
  const name = workTypeName(type)
  const set = (what: string, change: Partial<WorkType>, box?: string): void =>
    edit((w) => updateWorkType(w, type.id, change), `Change work type “${name}”: ${what}`, box && `${type.id} ${box}`)
  const target = type.target ?? { halfClosedDays: NaN, mostClosedDays: NaN }
  const issue = targetIssue(target)

  const numberCell = (label: string, value: number, onChange: (v: number) => void) => (
    <td className="py-1 pr-3">
      <input
        type="number" step="any" min={0} aria-label={`${label}, ${name}`} className={inputClass}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
      />
    </td>
  )

  return (
    <Fragment>
      <tr>
        <td className="py-1 pr-3">
          <input
            aria-label={`Name, ${name}`} className={inputClass} value={type.name}
            onChange={(e) => edit((w) => updateWorkType(w, type.id, { name: e.target.value }), `Rename work type to “${e.target.value}”`, `${type.id} name`)}
          />
        </td>
        {numberCell('Share', type.sharePercent, (v) => set('share', { sharePercent: v }, 'share'))}
        {numberCell('Touches', type.touches, (v) => set('touches', { touches: v }, 'touches'))}
        <td className="py-1 pr-3">
          <button
            type="button" aria-expanded={timeOpen} aria-label={`Touch time, ${name}`} onClick={toggleTime}
            className={`whitespace-nowrap rounded border px-2 py-1 text-sm hover:border-blue-500 ${timeOpen ? 'border-blue-500' : 'border-gray-600'}`}
          >
            {shown(safeCurveMean(type.touchTime), ' min')} {timeOpen ? '▴' : '▾'}
          </button>
        </td>
        {numberCell('Half closed by', target.halfClosedDays, (v) => set('target', { target: { ...target, halfClosedDays: v } }, 'half'))}
        {numberCell('90% closed by', target.mostClosedDays, (v) => set('target', { target: { ...target, mostClosedDays: v } }, 'most'))}
        {group && (
          <td className="py-1 pr-3">
            <select aria-label={`Group, ${name}`} className={inputClass} value={group.id} onChange={(e) => set('group', { groupId: e.target.value })}>
              {groups.map((g) => <option key={g.id} value={g.id}>{groupName(g)}</option>)}
            </select>
          </td>
        )}
        <td className="py-1 text-right">
          <button
            type="button" aria-label={`Remove ${name}`} title={`Remove ${name}`} className="px-1 text-gray-400 hover:text-red-300"
            onClick={() => edit((w) => removeWorkType(w, type.id), `Remove work type “${name}”`)}
          >
            ✕
          </button>
        </td>
      </tr>
      {issue && (
        <tr><td colSpan={columns} className="pb-2 text-xs text-red-400">{name}: {issue}</td></tr>
      )}
      {timeOpen && (
        <tr>
          <td colSpan={columns} className="pb-3">
            <div className="max-w-sm rounded border border-gray-700 p-3">
              <CurveEditor
                label={`Touch time for ${name}`} unit="min" dayMinutes={dayMinutes} curve={type.touchTime}
                onChange={(touchTime, box) => set('touch time', { touchTime }, box && `touch time ${box}`)}
              />
              <p className="mt-1 text-xs text-gray-400">One touch: {shown(minutesPerTouch(type), ' min')} on average</p>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  )
}

/** The running total, and what an average piece of work looks like with this mix. */
function Totals({ types, groupId }: { types: readonly WorkType[]; groupId?: string }) {
  const ok = sharesTotal100(types)
  const total = totalShare(types)
  const average = (of: (t: WorkType) => number): number => (ok ? types.reduce((sum, t) => sum + (of(t) * t.sharePercent) / 100, 0) : NaN)
  return (
    <tr className="border-t border-gray-700 text-xs text-gray-400">
      <td className="pr-3 pt-2">Total share, and averages for this mix</td>
      <td role="status" className={`pr-3 pt-2 ${ok ? '' : 'font-semibold text-red-400'}`}>
        {Number.isFinite(total) ? total : '—'}%{ok ? '' : ' (must be 100%)'}
        {!ok && total > 0 && (
          <button
            type="button" className="mt-1 block whitespace-nowrap rounded border border-gray-600 px-1.5 py-0.5 font-normal text-ink hover:bg-gray-700"
            onClick={() => edit((w) => scaleShares(w, groupId), 'Scale the shares to 100%')}
          >
            Scale to 100%
          </button>
        )}
      </td>
      <td className="pr-3 pt-2">{shown(average((t) => t.touches))}</td>
      <td className="pr-3 pt-2" colSpan={groupId === undefined ? 4 : 5}>{shown(average((t) => safeCurveMean(t.touchTime)), ' min')}</td>
    </tr>
  )
}

function ClosedEarly({ closed, nodes, workflow }: { workflow: Workflow; closed: ClosedWithoutPayment | undefined; nodes: WorkflowNode[] }) {
  const dayMinutes = useDayMinutes()
  const set = (what: string, change: Partial<ClosedWithoutPayment>, box?: string): void =>
    edit(
      (w) => (w.closedWithoutPayment ? setClosedWithoutPayment(w, { ...w.closedWithoutPayment, ...change }) : w),
      `Change closed without payment: ${what}`,
      box && `closed without payment ${box}`,
    )
  return (
    <section className={`${cardClass} space-y-3`}>
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox" checked={closed !== undefined}
            onChange={(e) => {
              const on = e.target.checked
              edit((w) => setClosedWithoutPayment(w, on ? structuredClone(NEW_CLOSED_WITHOUT_PAYMENT) : undefined), `Turn ${on ? 'on' : 'off'} closed without payment`)
            }}
          />
          Some work is closed without payment
        </label>
        <Tip text={TIPS.closedWithoutPayment} />
      </div>
      {closed && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-3">
            {hasGroups(workflow) && (
              <Field label="Taken from">
                <select className={inputClass} value={closedGroup(workflow)} onChange={(e) => set('group', { groupId: e.target.value })}>
                  {groupsOf(workflow).map((g) => <option key={g.id} value={g.id}>{groupName(g)}</option>)}
                </select>
              </Field>
            )}
            <NumberField label={hasGroups(workflow) ? 'Share of that group (%)' : 'Share of all work (%)'} min={0} value={closed.sharePercent} onChange={(v) => set('share', { sharePercent: v }, 'share')} />
            <NodeChoice label="Closed at step" tip={TIPS.closedAtStep} type="processor" nodes={nodes} value={closed.stepId} onChange={(stepId) => set('step', { stepId })} />
            <NodeChoice label="Leaves by end point" type="endpoint" nodes={nodes} value={closed.endId} onChange={(endId) => set('end point', { endId })} />
            <p className="text-xs text-gray-500">Starts with default values. Change them to match your work.</p>
          </div>
          <CurveEditor label="Touch time to close it" unit="min" dayMinutes={dayMinutes} curve={closed.touchTime} onChange={(touchTime, box) => set('touch time', { touchTime }, box && `touch time ${box}`)} />
        </div>
      )}
    </section>
  )
}

/** Picks a box on the map. With only one to pick, no choice is needed. */
function NodeChoice({ label, tip, type, nodes, value, onChange }: {
  label: string
  tip?: string
  type: WorkflowNode['type']
  nodes: WorkflowNode[]
  value: string
  onChange: (id: string) => void
}) {
  const options = nodes.filter((n) => n.type === type)
  const missing = value === '' && options.length > 1
  return (
    <Field label={label} tip={tip} hint={missing ? 'Choose one before you run.' : undefined}>
      <select className={inputClass} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{options.length === 0 ? 'None on the map yet' : options.length === 1 ? `${options[0].label || options[0].id} (the only one)` : 'Choose…'}</option>
        {options.length > 1 && options.map((n) => <option key={n.id} value={n.id}>{n.label || n.id}</option>)}
        {options.length === 1 && value === options[0].id && <option value={value}>{options[0].label || value}</option>}
      </select>
    </Field>
  )
}
