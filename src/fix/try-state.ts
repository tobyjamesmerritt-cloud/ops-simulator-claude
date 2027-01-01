/** What is filled in on the "Try a fix" tab. It stays when another tab is opened or the map runs again. */
import { create } from 'zustand'
import { leversOf, valueIssue, type Lever, type LeverChange } from './levers'

export interface TryState {
  /** 1 is the first day of the run. */
  fromDay: number
  /** Null until the user changes something, so that the first suggestion follows the results. */
  rows: LeverChange[] | null
  setFromDay: (day: number) => void
  setRows: (rows: LeverChange[]) => void
}

export const useTryState = create<TryState>((set) => ({
  fromDay: 1,
  rows: null,
  setFromDay: (fromDay) => set({ fromDay }),
  setRows: (rows) => set({ rows }),
}))

/** The rows that still fit the map, with what each one changes. */
export function fittingRows(levers: readonly Lever[], rows: readonly LeverChange[]): (LeverChange & { lever: Lever })[] {
  return rows.flatMap((r) => {
    const lever = levers.find((l) => l.id === r.leverId)
    return lever ? [{ ...r, lever }] : []
  })
}

/** Why the rows can't be run yet, or null. */
export function rowsIssue(rows: readonly (LeverChange & { lever: Lever })[]): string | null {
  const wrong = rows.map((r) => valueIssue(r.lever, r.value)).find((i) => i !== null)
  if (wrong) return wrong
  return rows.every((r) => r.value === r.lever.value) ? 'Change a number first.' : null
}

/** The next thing to change that no row has yet. */
export const unusedLever = (levers: ReturnType<typeof leversOf>, rows: readonly LeverChange[], kind?: Lever['kind']): Lever | undefined =>
  levers.find((l) => (kind === undefined || l.kind === kind) && !rows.some((r) => r.leverId === l.id))
