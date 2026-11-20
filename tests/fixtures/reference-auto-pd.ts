/**
 * Reference scenario v1 (Auto physical damage), from the Confluence page
 * "Reference Scenario — Claims Assumptions v0.1". Synthetic, illustrative data only.
 *
 * channels -> FNOL (15% NIGO) -> triage (5% SIU) -> [assignment] -> handling -> payment -> closed
 *
 * Staffed 24/7 with fixed headcounts here; rostered variants live in the calendar tests.
 * Handling is touch time only; repair and appraisal waits arrive with the case lifecycle.
 */
import { exponential, triangular } from '../../src/simulation/des/distributions'
import { nigoRoutes, optionalChild, type NetworkModel, type QueueOrder, type Route } from '../../src/simulation/des/network'

export const DAY = 1440
export const AUTO_CLAIMS_PER_YEAR = 80_000
export const AUTO_CLAIMS_PER_MINUTE = AUTO_CLAIMS_PER_YEAR / 365 / DAY

/** Customer document returns: usually 5 days, 1 to 21 (mean 9 days). */
export const customerDocumentWait = triangular(1 * DAY, 5 * DAY, 21 * DAY)
export const CUSTOMER_DOCUMENT_WAIT_MEAN = ((1 + 5 + 21) / 3) * DAY

/** Mean touch time per visit (triangular mean = (easy + usual + hard) / 3). */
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
   * Split each claim into parallel exposures (Reference Scenario v0.2, "Exposures per
   * claim"): vehicle PD 100% (handling), rental 40% (vendor, lasts the repair), AB 12%
   * and BI 4% (own handling steps). The claim goes to payment once all are closed.
   * Default false, so earlier results do not change.
   */
  exposures?: boolean
}

/** Exposure shares per Auto claim (Reference Scenario v0.2). */
export const EXPOSURE_SHARE = { pd: 100, rental: 40, ab: 12, bi: 4 }
/** Repair shop: 14 days (7 to 30). A rental lasts the repair. */
export const repairWait = triangular(7 * DAY, 14 * DAY, 30 * DAY)
export const REPAIR_WAIT_MEAN = ((7 + 14 + 30) / 3) * DAY
/** AB and BI touch time over the life of the exposure (usual 720 / 1,200, easy half, hard 2.5x). */
export const MEAN_EXPOSURE_TOUCH = { ab: (360 + 720 + 1800) / 3, bi: (600 + 1200 + 3000) / 3 }

export function referenceAutoPd(opts: ReferenceAutoPdOptions = {}): NetworkModel {
  const auto = opts.autoAssignShare ?? 60
  const toHandlingAfterTriage = 95
  // Without exposures, claims go to handling. With them, the claim waits at a join for
  // its exposures and then goes to payment.
  const toHandling = (share: number): Route => opts.exposures
    ? {
        to: 'payment', share,
        spawn: {
          children: [
            { to: 'handling', count: 1 },
            optionalChild({ to: 'exposure-closed', wait: repairWait }, EXPOSURE_SHARE.rental),
            optionalChild({ to: 'ab-handling' }, EXPOSURE_SHARE.ab),
            optionalChild({ to: 'bi-handling' }, EXPOSURE_SHARE.bi),
          ],
          join: 'all',
        },
      }
    : { to: 'handling', share }
  const exposureSteps = opts.exposures
    ? [
        { id: 'ab-handling', servers: 22, service: triangular(360, 720, 1800), routes: [{ to: 'exposure-closed', share: 100 }] },
        { id: 'bi-handling', servers: 12, service: triangular(600, 1200, 3000), routes: [{ to: 'exposure-closed', share: 100 }] },
      ]
    : []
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
          toHandling((toHandlingAfterTriage * auto) / 100),
          { to: 'assignment', share: (toHandlingAfterTriage * (100 - auto)) / 100 },
          { to: 'siu-referral', share: 5 },
        ].filter((r) => r.share > 0),
      },
      { id: 'assignment', servers: 2, service: triangular(1, 5, 15), routes: [toHandling(100)] },
      {
        id: 'handling', servers: 50, service: triangular(90, 210, 600),
        routes: [{ to: opts.exposures ? 'exposure-closed' : 'payment', share: 100 }],
      },
      ...exposureSteps,
      { id: 'payment', servers: 3, service: triangular(5, 10, 30), routes: [{ to: 'closed', share: 100 }] },
    ],
    exits: opts.exposures ? ['closed', 'siu-referral', 'exposure-closed'] : ['closed', 'siu-referral'],
  }
}
