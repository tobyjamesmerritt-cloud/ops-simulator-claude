import type { RangeCell } from './results-view'

/** The median, with the P10–P90 spread in brackets. */
export default function Cell({ c }: { c: RangeCell }) {
  return (
    <span>
      <span className="text-ink font-mono">{c.mid}</span>
      {c.spread && <span className="text-gray-500 font-mono text-[11px] ml-1">({c.spread})</span>}
    </span>
  )
}
