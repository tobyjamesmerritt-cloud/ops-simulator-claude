/**
 * Single work step with c identical workers and a FIFO queue.
 * Time unit: minutes. This is the validated building block for the full model.
 */
import { EventQueue } from './event-queue'
import { createRng } from './rng'
import type { Sampler } from './distributions'

export interface StationConfig {
  /** Samples time between arrivals (minutes). */
  interarrival: Sampler
  /** Samples handle time (minutes). */
  service: Sampler
  /** Number of workers. */
  servers: number
  /** Simulated length in minutes. */
  duration: number
  /** Minutes to ignore at the start for statistics (warm-up). */
  warmup?: number
  seed: number
}

export interface StationResult {
  arrived: number
  completed: number
  waitingAtEnd: number
  inServiceAtEnd: number
  /** Mean wait in queue (minutes), items that started service after warm-up. */
  meanWait: number
  /** Mean time in system (minutes), items completed after warm-up. */
  meanTimeInSystem: number
  /** Busy worker-minutes / available worker-minutes after warm-up. */
  utilisation: number
  /** Time-average number in system after warm-up. */
  meanNumberInSystem: number
  /** Completions per minute after warm-up. */
  throughput: number
}

type Ev = { kind: 'arrival' } | { kind: 'departure'; itemId: number }

export function runStation(cfg: StationConfig): StationResult {
  if (!Number.isInteger(cfg.servers) || cfg.servers < 1) throw new Error('servers must be a positive integer')
  if (!(cfg.duration > 0)) throw new Error('duration must be > 0')
  const warmup = cfg.warmup ?? 0
  if (warmup < 0 || warmup >= cfg.duration) throw new Error('warmup must be in [0, duration)')

  const rng = createRng(cfg.seed)
  const events = new EventQueue<Ev>()
  const queue: number[] = [] // item ids, FIFO
  const arrivalTime = new Map<number, number>()

  let now = 0
  let busy = 0
  let nextId = 0
  let arrived = 0
  let completed = 0

  // Post-warm-up accumulators
  let waitSum = 0
  let waitCount = 0
  let sysSum = 0
  let sysCount = 0
  let busyArea = 0
  let numberArea = 0
  let completedAfterWarmup = 0
  let lastT = 0

  const advance = (t: number): void => {
    const from = Math.max(lastT, warmup)
    const to = Math.max(t, warmup)
    if (to > from) {
      busyArea += busy * (to - from)
      numberArea += (busy + queue.length) * (to - from)
    }
    lastT = t
  }

  const startService = (id: number): void => {
    busy++
    const wait = now - (arrivalTime.get(id) as number)
    if (now >= warmup) {
      waitSum += wait
      waitCount++
    }
    events.schedule(now + cfg.service(rng), { kind: 'departure', itemId: id })
  }

  events.schedule(cfg.interarrival(rng), { kind: 'arrival' })

  while (events.size > 0) {
    const t = events.peekTime() as number
    if (t > cfg.duration) break
    const ev = events.pop()!
    advance(ev.time)
    now = ev.time

    if (ev.payload.kind === 'arrival') {
      const id = nextId++
      arrived++
      arrivalTime.set(id, now)
      if (busy < cfg.servers) startService(id)
      else queue.push(id)
      events.schedule(now + cfg.interarrival(rng), { kind: 'arrival' })
    } else {
      const id = ev.payload.itemId
      busy--
      completed++
      if (now >= warmup) {
        sysSum += now - (arrivalTime.get(id) as number)
        sysCount++
        completedAfterWarmup++
      }
      arrivalTime.delete(id)
      const next = queue.shift()
      if (next !== undefined) startService(next)
    }
  }
  advance(cfg.duration)

  const observed = cfg.duration - warmup
  return {
    arrived,
    completed,
    waitingAtEnd: queue.length,
    inServiceAtEnd: busy,
    meanWait: waitCount ? waitSum / waitCount : 0,
    meanTimeInSystem: sysCount ? sysSum / sysCount : 0,
    utilisation: busyArea / (cfg.servers * observed),
    meanNumberInSystem: numberArea / observed,
    throughput: completedAfterWarmup / observed,
  }
}
