/**
 * SIM-45: shrinkage as a run setting, saved in the workflow file (PO decision 2026-12-13).
 *
 * The user enters one total percentage. The engine needs it split into whole-day absence
 * and in-day off-work time; the split keeps the proportions of the engine's built-in
 * office default (12% absence : 9% off-work). Open question for the PO on SIM-45.
 */
import type { Workflow } from '../types'
import { DEFAULT_SHRINKAGE, NO_SHRINKAGE, shrinkageTotals, type Shrinkage } from '../simulation/des/shrinkage'

/** Used when a workflow has no shrinkage setting (new workflows, and files saved before SIM-45). */
export const DEFAULT_SHRINKAGE_PERCENT = 10

const BASE = shrinkageTotals(DEFAULT_SHRINKAGE)
/** Share of the total that is whole-day absence; the rest is off-work time in the day. */
export const ABSENCE_SHARE = BASE.absencePercent / BASE.totalPercent

/**
 * The workflow's shrinkage percentage, or the default when the file has none. A cleared
 * box is saved as null and is passed through, so the run reports it instead of guessing.
 */
export function shrinkagePercentOf(settings: Workflow['settings']): number {
  return settings.shrinkagePercent === undefined ? DEFAULT_SHRINKAGE_PERCENT : settings.shrinkagePercent
}

/** Problems with a shrinkage percentage; empty when it is usable. */
export function shrinkagePercentIssue(percent: unknown): string | null {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'shrinkage must be a number'
  if (percent < 0 || percent >= 100) return `shrinkage must be at least 0% and below 100% (got ${percent}%)`
  return null
}

/** Engine shrinkage for a total percentage. 0 is an explicit "no shrinkage" and is warned about by the engine. */
export function shrinkageFromPercent(percent: number): Shrinkage {
  if (percent === 0) return NO_SHRINKAGE
  const absence = Math.round(percent * ABSENCE_SHARE * 1e6) / 1e6
  return {
    components: [
      { name: 'Absence (whole days)', percent: absence, type: 'absence' },
      { name: 'Off-work time in the day', percent: Math.round((percent - absence) * 1e6) / 1e6, type: 'off-work' },
    ],
  }
}
