/**
 * Who work can wait on (SIM-57, REQ-042): the list of parties, and what an outside step says
 * about them. The list belongs to the project and can be edited; this one is only the start.
 */
import type { Party } from '../project/project'
import { curveFromSpec, type CurveSpec } from '../simulation/des/curves'
import type { Sampler } from '../simulation/des/distributions'
import type { ProcessorParams, StepTime, Workflow, WorkflowNode } from '../types'
import { isOutside, paramsOf } from './new-work-limit'
import { allNodes } from './sub-process'

/** Our own people. Time in our queues waits on them, so this party can be renamed but not removed. */
export const OWN_PARTY = 'us'

/** From the Reference Scenario v1.0. */
export const DEFAULT_PARTIES: readonly Party[] = [
  { id: OWN_PARTY, name: 'Us' },
  { id: 'customer', name: 'Customer' },
  { id: 'vendor', name: 'Our vendor' },
  { id: 'supplier', name: "Vendor's supplier" },
  { id: 'organization', name: 'Outside organization' },
]

/** Who an outside step waits on until somebody is chosen. A guess: they began as work a vendor does. */
export const DEFAULT_OUTSIDE_PARTY = 'vendor'

export const partiesOf = (workflow: Pick<Workflow, 'parties'>): readonly Party[] => workflow.parties ?? DEFAULT_PARTIES

export const partyName = (parties: readonly Party[], id: string): string | undefined => {
  const party = parties.find((p) => p.id === id)
  return party && (party.name || 'Unnamed')
}

/** The party an outside step waits on. */
export const waitsOn = (node: WorkflowNode): string => paramsOf(node).waitingOn ?? DEFAULT_OUTSIDE_PARTY

/** Names of the outside steps that wait on a party. */
export const usedBy = (workflow: Workflow, partyId: string): string[] =>
  allNodes(workflow.nodes).filter((n) => isOutside(n) && waitsOn(n) === partyId).map((n) => n.label || n.id)

export function addParty(workflow: Workflow): { workflow: Workflow; id: string } {
  const parties = partiesOf(workflow)
  let n = 1
  while (parties.some((p) => p.id === `party-${n}`)) n++
  return { workflow: { ...workflow, parties: [...parties, { id: `party-${n}`, name: 'New party' }] }, id: `party-${n}` }
}

export const renameParty = (workflow: Workflow, id: string, name: string): Workflow =>
  ({ ...workflow, parties: partiesOf(workflow).map((p) => (p.id === id ? { ...p, name } : p)) })

/** Takes a party off the list. Our own, and one that an outside step waits on, stay. */
export const removeParty = (workflow: Workflow, id: string): Workflow =>
  id === OWN_PARTY || allNodes(workflow.nodes).some((n) => isOutside(n) && waitsOn(n) === id)
    ? workflow
    : { ...workflow, parties: partiesOf(workflow).filter((p) => p.id !== id) }

type OutsideParams = Partial<Pick<ProcessorParams, 'needsPercent' | 'needsByType' | 'timeByType'>>

/** Percent of the work, or of one work type, that needs an outside step at all. The rest goes straight on. */
export const needsPercent = (p: OutsideParams, typeId?: string): number =>
  (typeId === undefined ? undefined : p.needsByType?.[typeId]) ?? p.needsPercent ?? 100

/** The time away of one work type, or undefined when it takes the step's. */
export const ownTimeAway = (p: OutsideParams, typeId?: string): CurveSpec | undefined => {
  const time: StepTime | undefined = typeId === undefined ? undefined : p.timeByType?.[typeId]
  // "One touch" is about our people, so it means nothing for work done by others.
  return time === 'touch' ? undefined : time
}

/** Time away, with none at all for work that does not need the step. */
export function timeAway(curve: Sampler, percent: number): Sampler {
  if (percent >= 100) return curve
  return (rng) => (rng.next() * 100 < percent ? curve(rng) : 0)
}

/** A work type's own time away, when its time or its share differs from the step's. */
export function ownAway(p: OutsideParams, typeId: string, stepCurve: Sampler): Sampler | undefined {
  const own = ownTimeAway(p, typeId)
  if (own === undefined && p.needsByType?.[typeId] === undefined) return undefined
  return timeAway(own ? curveFromSpec(own, 'timeByType') : stepCurve, needsPercent(p, typeId))
}
