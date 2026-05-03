import type { Workflow } from '../types'
import { EventLog } from './eventLog'
import { initialNodeStates, processTick, type NodeState } from './tick'

export interface SimulationResult {
  log: EventLog
  nodeStatesByTick: Record<number, Record<string, NodeState>>
  failedAtTick: number | null
}

export async function runSimulation(
  workflow: Workflow,
  onProgress?: (tick: number, total: number) => void,
): Promise<SimulationResult> {
  const log = new EventLog()
  const { runDuration } = workflow.settings
  const nodeStatesByTick: Record<number, Record<string, NodeState>> = {}
  let states = initialNodeStates(workflow)

  for (let tick = 1; tick <= runDuration; tick++) {
    states = processTick(workflow, tick, states, log)
    nodeStatesByTick[tick] = structuredClone(states)
    onProgress?.(tick, runDuration)

    if (Object.values(states).some((s) => s.failState)) {
      return { log, nodeStatesByTick, failedAtTick: tick }
    }
  }

  return { log, nodeStatesByTick, failedAtTick: null }
}
