/**
 * Light or dark mode. Light is the default (PO, 2026-12-28). The choice belongs to the
 * person, not the project, so it is remembered in the browser and never in a project file.
 */
import { create } from 'zustand'

export type Theme = 'light' | 'dark'

export const DEFAULT_THEME: Theme = 'light'
export const THEME_KEY = 'ops-simulator.theme'

/** The remembered choice. Browsers can block storage; the app then uses the default. */
export function readTheme(storage: () => Pick<Storage, 'getItem'> = () => localStorage): Theme {
  try {
    const saved = storage().getItem(THEME_KEY)
    return saved === 'light' || saved === 'dark' ? saved : DEFAULT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
}

export const useThemeStore = create<{ theme: Theme; setTheme: (theme: Theme) => void }>((set) => ({
  theme: readTheme(),
  setTheme: (theme) => {
    applyTheme(theme)
    try {
      localStorage.setItem(THEME_KEY, theme)
    } catch {
      // Storage is blocked: the choice lasts until the page closes.
    }
    set({ theme })
  },
}))

/** Call before the first draw, so a dark-mode user does not see a white flash. */
export function startTheme(): void {
  applyTheme(useThemeStore.getState().theme)
}
