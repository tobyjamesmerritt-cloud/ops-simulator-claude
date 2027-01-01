/**
 * How much of the height the results take, next to the map. Null is the usual size: as tall
 * as the results need, up to just over half. Like the theme, the choice belongs to the
 * person, so it is remembered in the browser and never in a project file.
 */
import { create } from 'zustand'

export const RESULTS_SIZE_KEY = 'ops-simulator.results-size'

/** The least height, in pixels, that dragging leaves of each. */
export const MIN_MAP = 120
export const MIN_RESULTS = 80

/** The share of the area, 0 to 1, for results of this height. Always leaves some of both. */
export function shareFor(resultsHeight: number, areaHeight: number): number {
  if (areaHeight < MIN_MAP + MIN_RESULTS) return 0.5
  return Math.min(areaHeight - MIN_MAP, Math.max(MIN_RESULTS, resultsHeight)) / areaHeight
}

/** The remembered share. Anything unusable, or blocked storage, gives the usual size. */
export function readResultsShare(storage: () => Pick<Storage, 'getItem'> = () => localStorage): number | null {
  try {
    const saved = Number(storage().getItem(RESULTS_SIZE_KEY))
    return saved > 0 && saved < 1 ? saved : null
  } catch {
    return null
  }
}

export const useResultsSize = create<{ share: number | null; setShare: (share: number | null) => void }>((set) => ({
  share: readResultsShare(),
  setShare: (share) => {
    try {
      if (share === null) localStorage.removeItem(RESULTS_SIZE_KEY)
      else localStorage.setItem(RESULTS_SIZE_KEY, String(share))
    } catch {
      // Storage is blocked: the choice lasts until the page closes.
    }
    set({ share })
  },
}))
