import { describe, it, expect } from 'vitest'
import { EventLog } from '../src/simulation/eventLog'
import { initialNodeStates, processTick } from '../src/simulation/tick'
import type { Workflow } from '../src/types'

const straightThrough: Workflow = {
  version: '1.0',
  nodes: [
    { id: 'in1', type: 'input', position: { x: 0, y: 0 }, label: 'Intake', params: { demandRate: 10 } },
    { id: 'ep1', type: 'endpoint', position: { x: 400, y: 0 }, label: 'Done' },
  ],
  connections: [{ id: 'c1', fromNode: 'in1', fromPort: 'claims', toNode: 'ep1', toPort: 'claims' }],
  settings: { granularity: 'hour', speed: 1, runDuration: 10 },
}

const withProcessor: Workflow = {
  version: '1.0',
  nodes: [
    { id: 'in1', type: 'input', position: { x: 0, y: 0 }, label: 'Intake', params: { demandRate: 20 } },
    {
      id: 'pr1', type: 'processor', position: { x: 200, y: 0 }, label: 'Handler',
      params: { staffCount: 1, ratePerStaff: 8, igoRate: 0.85, nigoRate: 0.10, escalationRate: 0.05, failThreshold: 10 },
    },
    { id: 'ep1', type: 'endpoint', position: { x: 400, y: 0 }, label: 'Done' },
  ],
  connections: [
    { id: 'c1', fromNode: 'in1', fromPort: 'claims', toNode: 'pr1', toPort: 'claims' },
    { id: 'c2', fromNode: 'pr1', fromPort: 'igo', toNode: 'ep1', toPort: 'claims' },
  ],
  settings: { granularity: 'hour', speed: 1, runDuration: 10 },
}

describe('EventLog', () => {
  it('serialises entries to JSONL', () => {
    const log = new EventLog()
    log.append({ tokenId: 't1', event: 'created', nodeId: 'n1', tick: 1, timestamp: 0, queueDepth: 0 })
    log.append({ tokenId: 't2', event: 'completed', nodeId: 'n2', tick: 1, timestamp: 0, queueDepth: 0 })
    expect(log.length).toBe(2)
    const lines = log.getJsonl().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]).tokenId).toBe('t1')
  })
})

describe('processTick — straight-through', () => {
  it('generates events for input tokens', () => {
    const log = new EventLog()
    const states = initialNodeStates(straightThrough)
    processTick(straightThrough, 1, states, log)
    expect(log.length).toBeGreaterThan(0)
  })

  it('endpoint queue is empty after each tick', () => {
    const log = new EventLog()
    const states = initialNodeStates(straightThrough)
    const result = processTick(straightThrough, 1, states, log)
    expect(result['ep1'].queueDepth).toBe(0)
  })

  it('input node produces 10 created events per tick at 10/hour granularity', () => {
    const log = new EventLog()
    const states = initialNodeStates(straightThrough)
    processTick(straightThrough, 1, states, log)
    const jsonl = log.getJsonl()
    const created = jsonl.split('\n').filter((l) => l && JSON.parse(l).event === 'created')
    expect(created).toHaveLength(10)
  })
})

describe('processTick — with processor', () => {
  it('processor drains at capacity (8/tick) leaving backlog when demand > capacity', () => {
    const log = new EventLog()
    const states = initialNodeStates(withProcessor)
    const result = processTick(withProcessor, 1, states, log)
    // 20 arrive, 8 processed, 12 remain
    expect(result['pr1'].queueDepth).toBe(12)
  })

  it('processor fail state triggers when queue exceeds threshold', () => {
    const log = new EventLog()
    let states = initialNodeStates(withProcessor)
    // Run enough ticks for backlog to reach failThreshold * ratePerStaff = 10 * 8 = 80
    for (let tick = 1; tick <= 10; tick++) {
      states = processTick(withProcessor, tick, states, log)
    }
    expect(states['pr1'].failState).toBe(true)
  })
})
