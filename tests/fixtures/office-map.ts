import type { Connection, Workflow } from '../../src/types'

const at = { x: 0, y: 0 }
const line = (fromNode: string, fromPort: Connection['fromPort'], toNode: string): Connection =>
  ({ id: `${fromNode}.${fromPort}->${toNode}`, fromNode, fromPort, toNode, toPort: 'claims' })
const params = { handleTimeDist: 'bell', igoRate: 1, nigoRate: 0, escalationRate: 0, reworkMultiplier: 1 }

/**
 * A made-up office: 40 items a day, a desk of 6 people with little to do, and a limit of 2 new
 * items a day for each of them that holds most of the work back. Three weeks from a Monday.
 */
export function officeMap(people = 6, perPerson = 2, minutes = 20): Workflow {
  const hours = { days: ['mon', 'tue', 'wed', 'thu', 'fri'] as ('mon' | 'tue' | 'wed' | 'thu' | 'fri')[], start: '09:00', end: '17:00' }
  return {
    nodes: [
      { id: 'in', type: 'input', position: at, label: 'New work', params: { demandRate: 40, demandUnit: 'day', demandProfile: 'flat', startTime: 0 } },
      { id: 'work', type: 'processor', position: { x: 300, y: 0 }, label: 'Work', params: { ...params, staffCount: 1, meanHandleTime: minutes, teamId: 'desk', newWorkLimit: { perPerson, per: 'day', whenFull: 'hold', costPerItem: 50 } } },
      { id: 'check', type: 'processor', position: { x: 600, y: 0 }, label: 'Check', params: { ...params, staffCount: 2, meanHandleTime: 5 } },
      { id: 'done', type: 'endpoint', position: { x: 900, y: 0 }, label: 'Done' },
    ],
    connections: [line('in', 'claims', 'work'), line('work', 'igo', 'check'), line('check', 'igo', 'done')],
    teams: [{ id: 'desk', name: 'Desk', headcount: people, shifts: [{ ...hours, headcount: people }], shrinkagePercent: 10 }],
    settings: { granularity: 'day', speed: 1, runDuration: 21, startDate: '2027-01-04' },
  }
}
