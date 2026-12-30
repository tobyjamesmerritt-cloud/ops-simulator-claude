/**
 * The soft shape behind the steps of each role (SIM-53), so that it is clear at a glance which
 * steps share the same people. It is drawn from where the boxes are now, so it follows a drag.
 */
import { useId } from 'react'
import { ViewportPortal, type Node } from '@xyflow/react'
import type { Workflow } from '../types'
import { describePeople, roleBehind, roleColour, roleName, rolesOf } from '../utils/roles'
import { joinNearest, neck, pad, type Box } from './role-shape'

/** Room round the shape for the blur. */
const BLEED = 100

export default function RoleShapes({ workflow, nodes }: { workflow: Workflow; nodes: readonly Node[] }) {
  const filterId = useId()
  const roleOfBox = new Map(workflow.nodes.map((n) => [n.id, roleBehind(n)]))
  return (
    <ViewportPortal>
      {rolesOf(workflow).map((role, i) => {
        // A box has no size until React Flow has drawn it once.
        const boxes = nodes.flatMap((n): Box[] => (roleOfBox.get(n.id) === role.id && n.measured?.width && n.measured.height
          ? [{ x: n.position.x, y: n.position.y, width: n.measured.width, height: n.measured.height }] : []))
        if (boxes.length === 0) return null
        const left = Math.min(...boxes.map((b) => b.x)) - BLEED
        const top = Math.min(...boxes.map((b) => b.y)) - BLEED
        const width = Math.max(...boxes.map((b) => b.x + b.width)) + BLEED - left
        const height = Math.max(...boxes.map((b) => b.y + b.height)) + BLEED - top
        const colour = roleColour(workflow, role.id)
        const first = boxes.reduce((a, b) => (b.x < a.x || (b.x === a.x && b.y < a.y) ? b : a))
        const filter = `${filterId}-${i}`
        return (
          <div key={role.id} data-role-shape={role.id} className="pointer-events-none">
            <svg
              aria-hidden="true" className="absolute opacity-60 [[data-theme=dark]_&]:opacity-30"
              style={{ left, top, width, height, zIndex: -2 }} viewBox={`${left} ${top} ${width} ${height}`}
            >
              {/* Blur, then sharpen only the edge: shapes that are close melt into one. */}
              <filter id={filter} filterUnits="userSpaceOnUse" x={left} y={top} width={width} height={height}>
                <feGaussianBlur stdDeviation="16" />
                <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -10" />
              </filter>
              <path
                filter={`url(#${filter})`} fill={colour}
                d={[...joinNearest(boxes).map(([a, b]) => neck(a, b)), ...boxes.map(pad)].join('')}
              />
            </svg>
            <div
              className="absolute whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold text-[#1f2937]"
              style={{ left: first.x, top: first.y + first.height + 8, background: colour, zIndex: -1 }}
            >
              {roleName(role)}: {describePeople(role)}
            </div>
          </div>
        )
      })}
    </ViewportPortal>
  )
}
