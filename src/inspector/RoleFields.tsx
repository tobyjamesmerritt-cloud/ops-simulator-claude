/**
 * Who works a step (SIM-53): people of its own, or a role it shares with other steps. The role
 * itself is changed here too, and a change counts for all its steps.
 */
import type { ReactNode } from 'react'
import type { Team } from '../project/project'
import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { Workflow, WorkflowNode } from '../types'
import {
  addGroup, addRole, describePeople, goesFirst, groupPeople, removeGroup, removeRole, roleColour, roleIdOf, roleIssues, roleName, roleOf, rolesOf,
  setStepRole, staffedSteps, stepsOfRole, updateGroup, updateRole,
} from '../utils/roles'
import { Field, inputClass, NumberField } from './fields'
import { addSplit, splitIssue } from '../utils/split'
import WorkingHoursEditor from './WorkingHoursEditor'

const NEW = 'new role'
const OWN = 'own people'
/** Apart from the two choices above, whatever the id of a role is. */
const ROLE = 'role:'
const smallButton = 'rounded border border-gray-600 px-2 py-0.5 text-xs text-ink hover:bg-gray-700 disabled:opacity-60'

const nameOf = (n: WorkflowNode): string => n.label || n.id

/** Edits the latest workflow, so quick edits in a row never undo each other. A role is not tied to one map. */
function edit(change: (w: Workflow) => Workflow, description: string, box?: string): void {
  const { workflow, setWorkflow } = useWorkflowStore.getState()
  setWorkflow(change(workflow), { description, box })
}

/** `children` are the settings for people of its own. */
export default function RoleFields({ step, children }: { step: WorkflowNode; children: ReactNode }) {
  const workflow = useWorkflowStore((s) => s.workflow)
  const roleId = roleIdOf(step)
  const role = roleOf(workflow, step)
  const choose = (value: string): void => {
    if (value === NEW) edit((w) => addRole(w, step.id).workflow, `Make a role for step “${nameOf(step)}”`)
    else edit((w) => setStepRole(w, step.id, value === OWN ? undefined : value.slice(ROLE.length)), `Change who works step “${nameOf(step)}”`)
  }
  return (
    <>
      <Field label="Who’s working this" tip={TIPS.who}>
        <select data-who className={inputClass} value={roleId === undefined ? OWN : ROLE + roleId} onChange={(e) => choose(e.target.value)}>
          <option value={OWN}>People of its own</option>
          {rolesOf(workflow).map((r) => <option key={r.id} value={ROLE + r.id}>{roleName(r)}</option>)}
          {roleId !== undefined && !role && <option value={ROLE + roleId}>Choose a role</option>}
          <option value={NEW}>+ New role</option>
        </select>
      </Field>
      {roleId === undefined ? children : role && <RoleEditor role={role} workflow={workflow} />}
    </>
  )
}

function RoleEditor({ role, workflow }: { role: Team; workflow: Workflow }) {
  const steps = stepsOfRole(workflow, role.id)
  const name = roleName(role)
  const change = (what: string, next: (w: Workflow) => Workflow, box?: string): void =>
    edit(next, `Change role “${name}”: ${what}`, box && `${role.id} ${box}`)
  const setFirst = (ids: string[]): void => change('what goes first', (w) => updateRole(w, role.id, { goesFirst: ids.length > 0 ? ids : undefined }))
  const first = goesFirst(workflow, role)
  const rest = steps.filter((s) => !first.includes(s.id))
  const several = role.shifts.length > 1
  const showSplit = useWorkflowStore((s) => s.showSplit)
  const splitProblem = splitIssue(workflow, role)

  return (
    <section aria-label={`Role ${name}`} className="min-w-0 space-y-3 rounded border border-gray-600 border-l-[6px] p-2" style={{ borderLeftColor: roleColour(workflow, role.id) }}>
      <p className="text-[11px] text-gray-500">
        {steps.length > 1 ? `Shared by ${steps.length} steps. A change here counts for all of them.` : 'Only this step uses this role so far.'}
      </p>
      <Field label="Role name">
        <input className={inputClass} value={role.name} onChange={(e) => change('name', (w) => updateRole(w, role.id, { name: e.target.value }), 'name')} />
      </Field>

      {role.shifts.map((group, i) => (
        <fieldset key={i} className="min-w-0 space-y-2 border-t border-gray-700 pt-2">
          {several && (
            <div className="flex items-center justify-between text-xs text-gray-400">
              Start time {i + 1}
              <button type="button" className={smallButton} aria-label={`Remove start time ${i + 1}`} onClick={() => change('remove a start time', (w) => removeGroup(w, role, i))}>Remove</button>
            </div>
          )}
          <NumberField label="People" value={groupPeople(role, group)} step={1} min={1} onChange={(headcount) => change('people', (w) => updateGroup(w, role, i, { headcount }), `people ${i}`)} />
          <WorkingHoursEditor value={group} onChange={(h, box) => change('working hours', (w) => updateGroup(w, role, i, h), box && `hours ${i} ${box}`)} />
        </fieldset>
      ))}
      <div className="flex items-center justify-between gap-2">
        <button type="button" className={smallButton} onClick={() => change('add a start time', (w) => addGroup(w, role))}>Add a start time</button>
        <Tip text={TIPS.roleStart} />
      </div>
      {several && <p className="text-xs text-ink">{describePeople(role)} in all</p>}

      <NumberField label="Shrinkage (%)" tip={TIPS.roleShrinkage} value={role.shrinkagePercent} min={0} onChange={(shrinkagePercent) => change('shrinkage', (w) => updateRole(w, role.id, { shrinkagePercent }), 'shrinkage')} />
      {roleIssues(role).map((m) => <p key={m} className="text-xs text-red-400">{m[0].toUpperCase() + m.slice(1)}</p>)}

      <details className="border-t border-gray-700 pt-2 text-xs">
        <summary className="cursor-pointer text-gray-400">Steps this role does ({steps.length})</summary>
        <div className="mt-1 space-y-1">
          {staffedSteps(workflow).map((s) => {
            const other = roleOf(workflow, s)
            return (
              <label key={s.id} className="flex items-start gap-2 text-ink">
                <input
                  type="checkbox" className="mt-0.5" checked={other?.id === role.id}
                  onChange={(e) => {
                    const id = e.target.checked ? role.id : undefined
                    edit((w) => setStepRole(w, s.id, id), `Change who works step “${nameOf(s)}”`)
                  }}
                />
                <span>{nameOf(s)}{other && other.id !== role.id && <span className="text-gray-500"> (now {roleName(other)})</span>}</span>
              </label>
            )
          })}
        </div>
      </details>

      {steps.length > 1 && (
        <div className="space-y-1 border-t border-gray-700 pt-2 text-xs">
          <div className="flex items-center justify-between text-gray-400">What goes first <Tip text={TIPS.goesFirst} /></div>
          {first.length > 0 && (
            <ol className="space-y-1">
              {first.map((id, i) => {
                const label = nameOf(steps.find((s) => s.id === id)!)
                return (
                  <li key={id} className="flex items-center gap-1 text-ink">
                    <span className="min-w-0 flex-1 truncate" title={label}>{i + 1}. {label}</span>
                    <button type="button" className={smallButton} disabled={i === 0} aria-label={`Move ${label} up`} onClick={() => setFirst(first.map((x, j) => (j === i - 1 ? id : j === i ? first[i - 1] : x)))}>↑</button>
                    <button type="button" className={smallButton} aria-label={`${label} no longer goes first`} onClick={() => setFirst(first.filter((x) => x !== id))}>✕</button>
                  </li>
                )
              })}
            </ol>
          )}
          <p className="text-gray-500">{first.length > 0 ? 'Then the oldest item at any other step.' : 'The oldest item, at any of its steps.'}</p>
          {rest.length > 0 && (
            <select aria-label="Add a step that goes first" className={inputClass} value="" onChange={(e) => setFirst([...first, e.target.value])}>
              <option value="">Add a step that goes first…</option>
              {rest.map((s) => <option key={s.id} value={s.id}>{nameOf(s)}</option>)}
            </select>
          )}
        </div>
      )}

      {(steps.length > 1 || role.split) && (
        <div className="space-y-1 border-t border-gray-700 pt-2 text-xs">
          <div className="flex items-center justify-between text-gray-400">Split their time <Tip text={TIPS.split} /></div>
          <p className="text-gray-500">{role.split ? `Between ${role.split.name} and ${role.split.restName}.` : 'Off. Everyone does every step.'}</p>
          {splitProblem && <p className="text-red-400">{splitProblem[0].toUpperCase() + splitProblem.slice(1)}</p>}
          <button
            type="button" className={smallButton}
            onClick={() => {
              if (!role.split) change('split their time', (w) => addSplit(w, role))
              showSplit(role.id)
            }}
          >
            {role.split ? 'Change the split' : 'Split their time'}
          </button>
        </div>
      )}

      <button
        type="button" className="w-full rounded border border-red-700 px-2 py-1 text-xs text-red-300 hover:bg-red-900/40"
        onClick={() => edit((w) => removeRole(w, role.id), `Delete role “${name}”`)}
      >
        Delete role
      </button>
      <p className="text-[11px] text-gray-500">Its steps go back to the people and hours they had before.</p>
    </section>
  )
}
