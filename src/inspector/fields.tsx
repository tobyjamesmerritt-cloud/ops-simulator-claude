import type { ReactNode } from 'react'
import Tip from '../tips/Tip'

export const inputClass =
  'w-full rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm text-ink focus:border-blue-500 focus:outline-none'

export function Field({ label, hint, tip, children }: { label: string; hint?: string; tip?: string; children: ReactNode }) {
  return (
    <div className="relative">
      <label className="block">
        <span className="block pr-5 text-xs text-gray-400">{label}</span>
        {children}
        {hint && <span className="block text-[11px] text-gray-500 mt-0.5">{hint}</span>}
      </label>
      {tip && <Tip text={tip} className="absolute right-0 top-0" />}
    </div>
  )
}

/** What is wrong and why, and a button that puts it right. */
export function FixBox({ text, fix = 'Fix it', onFix }: { text: string; fix?: string; onFix: () => void }) {
  return (
    <div role="status" className="space-y-1 rounded bg-yellow-900/50 p-2 text-xs text-yellow-100">
      <p>{text}</p>
      <button type="button" className="rounded bg-blue-600 px-2 py-1 font-medium text-white hover:bg-blue-700" onClick={onFix}>{fix}</button>
    </div>
  )
}

/** A number box that stores NaN when empty, so the run reports the missing value instead of guessing. */
export function NumberField(props: {
  label: string
  hint?: string
  tip?: string
  value: unknown
  step?: number
  min?: number
  onChange: (v: number) => void
}) {
  const v = typeof props.value === 'number' && Number.isFinite(props.value) ? props.value : ''
  return (
    <Field label={props.label} hint={props.hint} tip={props.tip}>
      <input
        type="number"
        className={inputClass}
        value={v}
        step={props.step ?? 'any'}
        min={props.min}
        onChange={(e) => props.onChange(e.target.value === '' ? NaN : Number(e.target.value))}
      />
    </Field>
  )
}
