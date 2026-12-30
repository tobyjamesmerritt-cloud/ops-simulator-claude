import { useWorkflowStore } from '../store/workflowStore'
import Tip from '../tips/Tip'
import { TIPS } from '../tips/tips'
import type { StepTime } from '../types'
import { minutesPerTouch, withStepTime, workTypeName } from '../utils/work-types'
import { typesAt } from '../utils/work-groups'
import type { CurveSpec } from '../simulation/des/curves'
import { curveWithMean, safeCurveMean } from './curve-edit'
import CurveEditor from './CurveEditor'
import { inputClass } from './fields'

const minutes = (n: number): string => (Number.isFinite(n) ? `${Math.round(n * 10) / 10} min` : 'not set')

/** How long each work type takes at a step: as the step says, one touch of the work type, or a time of its own (SIM-54). */
export default function StepTimes({ stepId, stepCurve, times, dayMinutes, onChange }: {
  stepId: string
  stepCurve: CurveSpec | null
  times: Record<string, StepTime> | undefined
  /** Length of a working day here, for a time entered in days. */
  dayMinutes: number
  /** `box` names the box typed in; it is left out for a one-off choice. */
  onChange: (workType: string, times: Record<string, StepTime>, box?: string) => void
}) {
  const types = typesAt(useWorkflowStore((s) => s.workflow), stepId)
  if (types.length === 0) return null
  const stepMean = stepCurve ? safeCurveMean(stepCurve) : NaN

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-gray-400">
        Time by work type <Tip text={TIPS.timeByType} />
      </div>
      {types.map((type) => {
        const time = times?.[type.id]
        const choice = time === undefined ? 'step' : time === 'touch' ? 'touch' : 'own'
        const set = (next: StepTime | undefined, box?: string): void =>
          onChange(workTypeName(type), withStepTime(times, type.id, next), box && `${type.id} ${box}`)
        return (
          <div key={type.id} className="space-y-2">
            <label className="block">
              <span className="block truncate text-[11px] text-gray-400" title={workTypeName(type)}>{workTypeName(type)}</span>
              <select
                className={inputClass}
                value={choice}
                onChange={(e) => {
                  if (e.target.value === 'own') {
                    // Starts from the time it had, so that switching changes nothing yet.
                    set(time === 'touch' ? curveWithMean('lognormal', minutesPerTouch(type)) : stepCurve ?? curveWithMean('lognormal', NaN))
                  } else set(e.target.value === 'touch' ? 'touch' : undefined)
                }}
              >
                <option value="step">Handle time above ({minutes(stepMean)})</option>
                <option value="touch">One touch ({minutes(minutesPerTouch(type))})</option>
                <option value="own">Its own time</option>
              </select>
            </label>
            {typeof time === 'object' && (
              <div className="border-l-2 border-gray-600 pl-2">
                <CurveEditor label={`Time for ${workTypeName(type)}`} unit="min" dayMinutes={dayMinutes} curve={time} onChange={set} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
