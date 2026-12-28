/**
 * SIM-32 (app side, REQ-032): the "Missing documents" setting on a step.
 *
 * Part of the work finishing a step is missing documents. That work waits for the
 * customer to reply, using none of our staff. If the customer has not replied by the
 * end of a wait, someone at the step chases them and the work waits again, up to a
 * number of chases. Work that gets a reply comes back to the step to be done again
 * (rework). Work that never gets one moves on without the documents.
 *
 * This compiles onto the engine's generic chase loop (src/simulation/des/network.ts,
 * `ChaseLoop`); the engine knows nothing of documents or customers.
 *
 * How it combines with "Where finished work goes": the missing-documents share is taken
 * first, from all finished work; the rest is split IGO / NIGO / escalate as set. So the
 * split still totals exactly 100% (hard constraint 5). Open question for the PO; see the PR.
 */
import type { CurveSpec } from '../simulation/des/curves'
import { lognormalFromTypicalSlow } from './typical-slow'

export interface MissingDocuments {
  /** Percent of the work finishing the step that is missing documents. 0 or more, under 100. */
  sharePercent: number
  /** How long the customer takes to reply to a request or a chase, in days. */
  replyTimeCurve: CurveSpec
  /** Chance (%) that the customer replies within each wait. */
  replyPercent: number
  /** Chases at most after the first request. Whole number, 0 or more. */
  chases: number
  /** Hands-on time of one chase, in minutes, done by the step's own people. */
  chaseTimeCurve: CurveSpec
  /**
   * Step or end point (node id) for work that never gets a reply. Empty: it goes where
   * the step's in-good-order work goes.
   */
  unansweredTo: string
}

/**
 * Starting values when a user turns the setting on. Every one is editable in the
 * inspector. Source: Reference Scenario v1.0 (synthetic), "Missing documents, quality
 * and reopens": 15% of claims, reply in 5 (14) days, 70% reply to each chase, up to 3
 * chases. Minutes per chase (8) is a default guess, the same as a status call there.
 */
const round2 = (n: number): number => Math.round(n * 100) / 100
const replyDays = lognormalFromTypicalSlow(5, 14)

const DEFAULTS: MissingDocuments = {
  sharePercent: 15,
  // Rounded so the inspector shows 6.9 days and 0.95, still 5 (14) to within a few hours.
  replyTimeCurve: { type: 'lognormal', mean: round2(replyDays.mean), cv: round2(replyDays.cv) },
  replyPercent: 70,
  chases: 3,
  chaseTimeCurve: { type: 'constant', value: 8 },
  unansweredTo: '',
}
export const MISSING_DOCUMENTS_DEFAULTS: Readonly<MissingDocuments> = Object.freeze(DEFAULTS)

/** A fresh copy of the defaults, safe to store in a node's params. */
export function defaultMissingDocuments(): MissingDocuments {
  return JSON.parse(JSON.stringify(MISSING_DOCUMENTS_DEFAULTS)) as MissingDocuments
}

/**
 * Rounds of waiting in the engine's chase loop. The engine counts the first request as a
 * round, so 3 chases are 4 rounds, and (1 - reply)^4 of the work never gets a reply.
 */
export function chaseRounds(chases: number): number {
  return chases + 1
}

/** Share of the work in the loop that never gets a reply: (1 - reply%)^(chases + 1). */
export function unansweredShare(md: Pick<MissingDocuments, 'replyPercent' | 'chases'>): number {
  return Math.pow(1 - md.replyPercent / 100, chaseRounds(md.chases))
}
