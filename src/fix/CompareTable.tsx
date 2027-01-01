import Cell from '../results/Cell'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { CompareRow } from './compare'

const EFFECT = {
  better: { text: 'Better', colour: 'text-green-400' },
  worse: { text: 'Worse', colour: 'text-red-400' },
  unclear: { text: 'Not clear: the runs disagree', colour: 'text-gray-400' },
  older: { text: 'Older work got finished too', colour: 'text-gray-400' },
  none: { text: '', colour: '' },
} as const

/** The same figures of two runs, next to each other. */
export default function CompareTable({ rows }: { rows: readonly CompareRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full max-w-4xl whitespace-nowrap text-xs">
        <thead className="text-left text-gray-400">
          <tr>
            <th className="pr-4 font-normal" />
            <th className="pr-4 font-normal">As it was</th>
            <th className="pr-4 font-normal">With the change</th>
            <th className="pr-4 font-normal">Difference <Tip text={TIPS.compareDifference} /></th>
            <th className="font-normal" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-t border-gray-700">
              <th scope="row" className="py-1 pr-4 text-left font-normal text-ink">{r.label}</th>
              <td className="pr-4"><Cell c={r.before} /></td>
              <td className="pr-4"><Cell c={r.after} /></td>
              <td className="pr-4"><Cell c={r.difference} /></td>
              <td className={EFFECT[r.effect].colour}>{EFFECT[r.effect].text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
