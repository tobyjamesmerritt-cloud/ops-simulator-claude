/**
 * Whether tips show (REQ-015). On until the user turns them off. Like the theme, the choice
 * belongs to the person, so it is remembered in the browser and never in a project file.
 */
import { create } from 'zustand'

export const TIPS_KEY = 'ops-simulator.tips'

/** The remembered choice. Browsers can block storage; tips then start on. */
export function readTipsOn(storage: () => Pick<Storage, 'getItem'> = () => localStorage): boolean {
  try {
    return storage().getItem(TIPS_KEY) !== 'off'
  } catch {
    return true
  }
}

export const useTipsStore = create<{ on: boolean; setOn: (on: boolean) => void }>((set) => ({
  on: readTipsOn(),
  setOn: (on) => {
    try {
      localStorage.setItem(TIPS_KEY, on ? 'on' : 'off')
    } catch {
      // Storage is blocked: the choice lasts until the page closes.
    }
    set({ on })
  },
}))
