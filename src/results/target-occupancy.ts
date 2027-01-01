/**
 * How busy people should be at most, in percent. The People tab uses it to say how many people
 * the work needs. It never changes a run, so it is remembered in the browser like the theme
 * and not in a project file.
 */
import { create } from 'zustand'

export const TARGET_OCCUPANCY_KEY = 'ops-simulator.target-occupancy'

/** A guess, meant to be changed: some free time keeps waits short when work comes in bursts. */
export const DEFAULT_TARGET_OCCUPANCY = 85

export const isOccupancy = (percent: number): boolean => percent >= 1 && percent <= 100

/** Anything unusable, or blocked storage, gives the default. */
export function readTargetOccupancy(storage: () => Pick<Storage, 'getItem'> = () => localStorage): number {
  try {
    const saved = Number(storage().getItem(TARGET_OCCUPANCY_KEY))
    return isOccupancy(saved) ? saved : DEFAULT_TARGET_OCCUPANCY
  } catch {
    return DEFAULT_TARGET_OCCUPANCY
  }
}

export const useTargetOccupancy = create<{ percent: number; setPercent: (percent: number) => void }>((set) => ({
  percent: readTargetOccupancy(),
  setPercent: (percent) => {
    if (!isOccupancy(percent)) return
    try {
      localStorage.setItem(TARGET_OCCUPANCY_KEY, String(percent))
    } catch {
      // Storage is blocked: the choice lasts until the page closes.
    }
    set({ percent })
  },
}))
