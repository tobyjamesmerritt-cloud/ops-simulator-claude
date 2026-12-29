import { CURVE_LIBRARY, type CurveSpec, type CurveType, type HistogramBin } from '../simulation/des/curves'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import { curveProblems, curveWithMean, safeCurveMean } from './curve-edit'

const inputClass =
  'w-full rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm text-ink focus:border-blue-500 focus:outline-none'

const PARAM_LABELS: Record<string, string> = {
  value: 'Value',
  min: 'Smallest',
  max: 'Largest',
  mode: 'Most likely',
  mean: 'Average',
  cv: 'Spread (cv)',
}

const num = (v: string): number => (v === '' ? NaN : Number(v))
const shown = (v: unknown): number | '' => (typeof v === 'number' && Number.isFinite(v) ? v : '')
const fmt = (n: number): string => (Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '—')

/**
 * Pick a ready-made curve or draw your own (SIM-41). Generic: the caller says what the
 * curve measures (`unit`) and stores the result wherever the setting lives.
 */
export default function CurveEditor(props: {
  label: string
  tip?: string
  unit: string
  curve: CurveSpec | null
  /** `box` names the box typed in; it is left out for a one-off choice. */
  onChange: (curve: CurveSpec, box?: string) => void
}) {
  const { curve, unit, onChange } = props
  const info = CURVE_LIBRARY.find((c) => c.type === curve?.type)
  const problems = curve ? curveProblems(curve) : ['pick a curve']
  const mean = curve ? safeCurveMean(curve) : NaN

  return (
    <div className="space-y-2">
      <div className="relative">
        <label className="block">
        <span className="block pr-5 text-xs text-gray-400">{props.label}</span>
        <select
          className={inputClass}
          value={curve?.type ?? ''}
          onChange={(e) => onChange(curveWithMean(e.target.value as CurveType, Number.isFinite(mean) ? mean : NaN))}
        >
          {!curve && <option value="">Choose…</option>}
          {CURVE_LIBRARY.map((c) => (
            <option key={c.type} value={c.type}>{c.label}</option>
          ))}
        </select>
        {info && <span className="block text-[11px] text-gray-500 mt-0.5">{info.description}</span>}
      </label>
      {props.tip && <Tip text={props.tip} className="absolute right-0 top-0" />}
      </div>

      {curve && curve.type !== 'histogram' && (
        <div className="grid grid-cols-2 gap-2">
          {(info?.params ?? []).map((key) => (
            <div key={key} className="relative">
            {key === 'cv' && <Tip text={TIPS.spread} className="absolute right-0 top-0" />}
            <label className="block">
              <span className="text-[11px] text-gray-400">
                {PARAM_LABELS[key] ?? key}
                {key !== 'cv' ? ` (${unit})` : ''}
              </span>
              <input
                type="number"
                step="any"
                min={0}
                className={inputClass}
                value={shown((curve as unknown as Record<string, unknown>)[key])}
                onChange={(e) => onChange({ ...curve, [key]: num(e.target.value) } as CurveSpec, key)}
              />
            </label>
            </div>
          ))}
        </div>
      )}

      {curve?.type === 'histogram' && <HistogramTable unit={unit} bins={curve.bins} onChange={(bins, box) => onChange({ type: 'histogram', bins }, box)} />}

      <div className="text-xs text-gray-400">Average: {fmt(mean)} {unit}</div>
      {curve && problems.length > 0 && (
        <ul className="text-xs text-red-400 list-disc ml-4">
          {problems.map((p, i) => <li key={i}>{p}</li>)}
        </ul>
      )}
    </div>
  )
}

function HistogramTable({ unit, bins, onChange }: { unit: string; bins: HistogramBin[]; onChange: (b: HistogramBin[], box?: string) => void }) {
  const set = (i: number, key: keyof HistogramBin, v: number): void =>
    onChange(bins.map((b, j) => (j === i ? { ...b, [key]: v } : b)), `range ${i} ${key}`)
  const total = bins.reduce((s, b) => s + (Number.isFinite(b.share) ? b.share : 0), 0)
  const cell = 'w-full rounded bg-gray-900 border border-gray-600 px-1 py-0.5 text-xs text-ink'
  return (
    <div className="space-y-1">
      <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-1 text-[11px] text-gray-400">
        <span>From ({unit})</span>
        <span>To ({unit})</span>
        <span>Share %</span>
        <span />
      </div>
      {bins.map((b, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-1">
          <input aria-label={`range ${i + 1} from`} type="number" step="any" className={cell} value={shown(b.from)} onChange={(e) => set(i, 'from', num(e.target.value))} />
          <input aria-label={`range ${i + 1} to`} type="number" step="any" className={cell} value={shown(b.to)} onChange={(e) => set(i, 'to', num(e.target.value))} />
          <input aria-label={`range ${i + 1} share`} type="number" step="any" className={cell} value={shown(b.share)} onChange={(e) => set(i, 'share', num(e.target.value))} />
          <button
            type="button"
            aria-label={`remove range ${i + 1}`}
            disabled={bins.length === 1}
            className="px-1 text-xs text-gray-400 hover:text-red-300 disabled:opacity-30"
            onClick={() => onChange(bins.filter((_, j) => j !== i))}
          >
            ✕
          </button>
        </div>
      ))}
      <div className="flex items-center justify-between">
        <button
          type="button"
          className="text-xs text-blue-300 hover:text-blue-200"
          onClick={() => {
            const last = bins[bins.length - 1]
            const from = last && Number.isFinite(last.to) ? last.to : 0
            const width = last && Number.isFinite(last.to - last.from) ? last.to - last.from : 1
            onChange([...bins, { from, to: from + width, share: 0 }])
          }}
        >
          + Add range
        </button>
        <span className={`text-xs ${Math.abs(total - 100) < 1e-9 ? 'text-gray-400' : 'text-red-400 font-semibold'}`}>
          Total {Math.round(total * 100) / 100}%
        </span>
      </div>
    </div>
  )
}
