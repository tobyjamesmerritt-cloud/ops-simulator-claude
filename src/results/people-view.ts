/**
 * What the People tab shows (SIM-147): for each role, and each step with its own people, how
 * their paid time was used, how many people the work needs, and what they finished and closed.
 * Pure functions, no React. Every figure is a range across runs, as in results-view.ts.
 */
import type { CrewResult, WorkDone } from '../run/people-results'
import type { RunOutcome } from '../run/run-workflow'
import { formatCount, formatPercent, overloadCell, rangeCell, roleRows, type OverloadCell, type RangeCell, type RoleRow } from './results-view'

type Done = Extract<RunOutcome, { status: 'done' }>

interface DoneCells {
  occupancy: RangeCell
  finished: RangeCell
  finishedPerPersonDay: RangeCell
  closed: RangeCell
  closedPerPersonDay: RangeCell
}

export interface PeopleRow extends DoneCells {
  id: string
  name: string
  /** e.g. "120 people". */
  people: string
  /** What stands out, in one sentence. */
  story: string
  /** Paid time: shares from 0 to 1 for the bar, and the same as a number of people. */
  time: { id: 'working' | 'free' | 'away'; label: string; share: number; people: string }[]
  /** People the work needs at the target. */
  needed: RangeCell
  /** The same as hours of a role, e.g. "41 h of work a day, time for 864 h". Empty for a step with its own people. */
  hours: string
  finishedShare: RangeCell
  overload: OverloadCell
  /** Limits on new work, and rules that send work outside, that keep work away from these people. */
  limited: string[]
  /** What was done at each step. Empty when there is only one. */
  steps: ({ id: string; label: string } & DoneCells)[]
}

export interface PeopleView {
  rows: PeopleRow[]
  /** When somebody can't keep up, what that does to the numbers of the others. Empty otherwise. */
  caution: string
  closeRate: RangeCell
  /** Null when no step of the map is done by others. */
  closedOutside: RangeCell | null
}

const oneDp = new Intl.NumberFormat('en', { maximumFractionDigits: 1 })
const twoDp = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
/** Under 1 a day, one decimal hides most of the number. */
const rate = (v: number): string => (v < 1 ? twoDp : oneDp).format(v)
const counted = (n: number): string => `${formatCount(n)} ${n === 1 ? 'person' : 'people'}`

/** Whole people for this much work, when each is busy for the target share of their time. */
export function peopleFor(load: number, people: number, targetPercent: number): number {
  // Rounded first, so that 17.000000001 does not become 18.
  return Math.ceil(+((load * people * 100) / targetPercent).toFixed(6))
}

const doneCells = (w: WorkDone): DoneCells => ({
  occupancy: rangeCell(w.occupancy, formatPercent),
  finished: rangeCell(w.finished, formatCount),
  finishedPerPersonDay: rangeCell(w.finishedPerPersonDay, rate),
  closed: rangeCell(w.closed, formatCount),
  closedPerPersonDay: rangeCell(w.closedPerPersonDay, rate),
})

function storyOf(crew: CrewResult, overload: OverloadCell, targetPercent: number): string {
  if (crew.load.n === 0) return 'Work arrived that nobody was there to do.'
  if (crew.load.p50 === 0) return 'No work reached them.'
  const needed = peopleFor(crew.load.p50, crew.people, targetPercent)
  // Work stuck at one of their steps has not reached the next, so an overloaded crew needs more than this.
  const atTarget = `At ${formatCount(targetPercent)}% occupancy the work needs ${overload.level === 'yes' ? 'at least' : 'about'} ${counted(needed)}`
  if (overload.level === 'yes') {
    return needed > crew.people ? `More work than they can do. ${atTarget}, ${formatCount(needed - crew.people)} more than now.` : 'More work than they can do at some of it.'
  }
  if (needed > crew.people) return `Busier than your target. ${atTarget}, ${formatCount(needed - crew.people)} more than now.`
  if (needed === 1 && crew.people === 1) return 'One person is enough.'
  if (needed === crew.people) return 'About the right number of people for your target.'
  return `${atTarget}, ${formatCount(crew.people - needed)} fewer than now.`
}

/** Free people next to work that is held or sent away look idle, but the limit is the reason. */
function limitedBy({ summary, limits, sendOut, labels }: Done, crew: CrewResult): string[] {
  const sent = crew.steps.flatMap(({ id }) => {
    if (!sendOut[id]) return []
    const { sentWhenClosed, leftAfterWait } = summary.steps[id]
    const parts = [[sentWhenClosed?.p50 ?? 0, 'after hours'], [leftAfterWait?.p50 ?? 0, 'after waiting too long']] as const
    const went = parts.filter(([n]) => Math.round(n) > 0).map(([n, why]) => `${formatCount(n)} ${why}`)
    return went.length === 0 ? [] : [`${labels[id] || id} sent work outside: ${went.join(' and ')}. The people needed do not include that work.`]
  })
  const limited = crew.steps.flatMap(({ id }) => {
    const limit = limits[id]
    const kept = limit?.whenFull === 'hold' ? summary.steps[id].heldAtEnd.p50 : limit?.whenFull === 'sendOutside' ? summary.steps[id].diverted.p50 : 0
    if (Math.round(kept) === 0) return []
    const what = limit.whenFull === 'hold' ? 'were still held at the end' : 'were sent outside'
    return [`The limit on new work at ${labels[id] || id} keeps work from them: ${formatCount(kept)} ${what}. That work is not in these numbers, and fewer people would also lower the limit.`]
  })
  return [...limited, ...sent]
}

export function buildPeopleView(outcome: Done, targetPercent: number): PeopleView {
  const { people, summary, labels } = outcome
  const roles = new Map(roleRows(outcome).map((r) => [r.id, r]))
  const roleRow = (crew: CrewResult): RoleRow | undefined => (crew.isRole ? roles.get(crew.id) : undefined)
  const overloadOf = (crew: CrewResult): OverloadCell => roleRow(crew)?.overload ?? overloadCell(summary, crew.id)
  const behind = people.crews.filter((c) => overloadOf(c).level === 'yes').map((c) => c.name)
  return {
    caution: behind.length === 0 ? '' : `${behind.join(', ')} can’t keep up, so the steps after that get less work than they should and their people look less busy. Fix that first, then run again.`,
    closeRate: rangeCell(people.closeRate, formatPercent),
    closedOutside: outcome.outside.length > 0 ? rangeCell(people.closedOutside, formatCount) : null,
    rows: people.crews.map((crew): PeopleRow => {
      const role = roleRow(crew)
      const overload = overloadOf(crew)
      // Means add up to all of the paid time, which medians need not.
      const time = (id: 'working' | 'free' | 'away', label: string): PeopleRow['time'][number] => {
        const share = crew[id].n > 0 ? crew[id].mean : 0
        return { id, label, share, people: oneDp.format(share * crew.people) }
      }
      return {
        id: crew.id,
        name: crew.name,
        people: counted(crew.people),
        story: storyOf(crew, overload, targetPercent),
        time: [time('working', 'Working'), time('free', 'Free'), time('away', 'Away')],
        needed: rangeCell(crew.load, (load) => formatCount(peopleFor(load, crew.people, targetPercent))),
        hours: role ? `${role.needed.mid} of work a day, time for ${role.available.mid}` : '',
        finishedShare: rangeCell(crew.finishedShare, formatPercent),
        overload,
        limited: limitedBy(outcome, crew),
        ...doneCells(crew),
        steps: crew.steps.length > 1 ? crew.steps.map((s) => ({ id: s.id, label: labels[s.id] || s.id, ...doneCells(s) })) : [],
      }
    }),
  }
}
