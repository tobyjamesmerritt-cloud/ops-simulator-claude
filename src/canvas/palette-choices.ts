/** What the palette offers on the map on screen: boxes for the main map, or for the inside of a sub-process. */
import type { Workflow } from '../types'
import type { WayOutPort } from '../utils/sub-process'
import { addSubProcess, addWayOut, missingWaysOut } from './sub-process-edit'
import { addNode, PALETTE_ITEMS, type PaletteNodeType } from './workflow-edit'

export type PaletteChoice = PaletteNodeType | 'subprocess' | `out-${WayOutPort}`

export interface PaletteItem {
  type: PaletteChoice
  label: string
  hint: string
}

export function choicesFor(map: Workflow): PaletteItem[] {
  if (map.within === undefined) {
    return PALETTE_ITEMS.flatMap((item): PaletteItem[] =>
      (item.type === 'processor' ? [item, { type: 'subprocess', label: 'Sub-process', hint: 'A step with its own map' }] : [item]))
  }
  // Work comes in and leaves by the box, so there are no inputs or end points here.
  return [
    ...PALETTE_ITEMS.filter((item) => item.type === 'processor' || item.type === 'outside'),
    ...missingWaysOut(map).map((o): PaletteItem => ({ type: `out-${o.id}`, label: 'Way out', hint: o.name })),
  ]
}

export function addFromPalette(map: Workflow, choice: PaletteChoice, position: { x: number; y: number }): { workflow: Workflow; id: string } {
  if (choice === 'subprocess') return addSubProcess(map, position)
  if (choice.startsWith('out-')) return addWayOut(map, choice.slice('out-'.length) as WayOutPort, position)
  return addNode(map, choice as PaletteNodeType, position)
}
