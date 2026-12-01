/**
 * Reference scenario v1 (Auto physical damage), from the Confluence page
 * "Reference Scenario — Claims Assumptions v0.1". Synthetic, illustrative data only.
 *
 * channels -> FNOL (15% NIGO) -> triage (5% SIU) -> [assignment] -> handling -> payment -> closed
 *
 * Staffed 24/7 with fixed headcounts here; rostered variants live in the calendar tests.
 * Handling is touch time only; repair and appraisal waits arrive with the case lifecycle.
 * Reference Scenario v0.2 adds failure demand (status contacts), switched on with
 * `failureDemandBy`.
 */
import { exponential, triangular } from '../../src/simulation/des/distributions'
import { nigoRoutes, type FailureDemand, type NetworkModel, type QueueOrder } from '../../src/simulation/des/network'

export const DAY = 1440
export const AUTO_CLAIMS_PER_YEAR = 80_000
export const AUTO_CLAIMS_PER_MINUTE = AUTO_CLAIMS_PER_YEAR / 365 / DAY

/** Customer document returns: usually 5 days, 1 to 21 (mean 9 days). */
export const customerDocumentWait = triangular(1 * DAY, 5 * DAY, 21 * DAY)
export const CUSTOMER_DOCUMENT_WAIT_MEAN = ((1 + 5 + 21) / 3) * DAY

/** Mean touch time per visit (triangular mean = (easy + usual + hard) / 3). */
/**
 * Failure demand (status contacts): 15% of open claims make a contact each week, and the
 * rate doubles after 14 days without an update. A contact usually takes 8 minutes
 * (4 easy, 20 hard; mean 32/3).
 */
export const STATUS_CONTACTS_PER_OPEN_CLAIM_PER_WEEK = 0.15
export const statusContact = triangular(4, 8, 20)
export const STATUS_CONTACT_MEAN = 32 / 3
export function referenceFailureDemand(handledBy: string): FailureDemand {
  return {
    perItemPerMinute: STATUS_CONTACTS_PER_OPEN_CLAIM_PER_WEEK / (7 * DAY),
    escalateAfterMinutes: 14 * DAY,
    escalationFactor: 2,
    handledBy,
    contact: statusContact,
  }
}

export const MEAN_TOUCH: Record<string, number> = {
  fnol: 25, triage: 35 / 3, assignment: 7, handling: 300, payment: 15,
}

export interface ReferenceAutoPdOptions {
  /** % of triaged claims assigned automatically, skipping the assignment step. Default 60. */
  autoAssignShare?: number
  /** % of NIGO claims that wait for customer documents (rest: immediate callback). Default 100. */
  nigoWaitShare?: number
  /** Queue order at FNOL. Default: engine default (oldest claim first). */
  fnolQueueOrder?: QueueOrder
  /**
   * Status contacts about open claims, answered by this step ('fnol' = intake,
   * 'handling' = the adjuster). Default: off.
   */
  failureDemandBy?: 'fnol' | 'handling'
}

export function referenceAutoPd(opts: ReferenceAutoPdOptions = {}): NetworkModel {
  const auto = opts.autoAssignShare ?? 60
  const toHandlingAfterTriage = 95
  return {
    sources: [{ id: 'channels', interarrival: exponential(1 / AUTO_CLAIMS_PER_MINUTE), routes: [{ to: 'fnol', share: 100 }] }],
    steps: [
      {
        id: 'fnol', servers: 6, service: triangular(10, 20, 45), queueOrder: opts.fnolQueueOrder,
        routes: [
          { to: 'triage', share: 85 },
          ...nigoRoutes({ to: 'fnol', share: 15, waitShare: opts.nigoWaitShare, wait: customerDocumentWait }),
        ],
      },
      {
        id: 'triage', servers: 3, service: triangular(5, 10, 20),
        routes: [
          { to: 'handling', share: (toHandlingAfterTriage * auto) / 100 },
          { to: 'assignment', share: (toHandlingAfterTriage * (100 - auto)) / 100 },
          { to: 'siu-referral', share: 5 },
        ].filter((r) => r.share > 0),
      },
      { id: 'assignment', servers: 2, service: triangular(1, 5, 15), routes: [{ to: 'handling', share: 100 }] },
      { id: 'handling', servers: 50, service: triangular(90, 210, 600), routes: [{ to: 'payment', share: 100 }] },
      { id: 'payment', servers: 3, service: triangular(5, 10, 30), routes: [{ to: 'closed', share: 100 }] },
    ],
    exits: ['closed', 'siu-referral'],
    ...(opts.failureDemandBy ? { failureDemand: referenceFailureDemand(opts.failureDemandBy) } : {}),
  }
}
