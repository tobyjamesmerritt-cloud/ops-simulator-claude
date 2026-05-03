import type { EventLogEntry } from '../types'

export class EventLog {
  private readonly buffer: string[] = []

  append(entry: EventLogEntry): void {
    this.buffer.push(JSON.stringify(entry))
  }

  getJsonl(): string {
    return this.buffer.join('\n')
  }

  get length(): number {
    return this.buffer.length
  }
}
