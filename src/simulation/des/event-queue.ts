/**
 * Future-event list: a binary min-heap ordered by time, then insertion order.
 * Ties resolve first-scheduled-first, so runs are deterministic.
 */
export interface ScheduledEvent<T> {
  time: number
  seq: number
  payload: T
}

export class EventQueue<T> {
  private heap: ScheduledEvent<T>[] = []
  private nextSeq = 0

  get size(): number {
    return this.heap.length
  }

  schedule(time: number, payload: T): void {
    if (!Number.isFinite(time)) throw new Error(`EventQueue: non-finite time ${time}`)
    const ev = { time, seq: this.nextSeq++, payload }
    this.heap.push(ev)
    this.siftUp(this.heap.length - 1)
  }

  peekTime(): number | undefined {
    return this.heap[0]?.time
  }

  pop(): ScheduledEvent<T> | undefined {
    const h = this.heap
    if (h.length === 0) return undefined
    const top = h[0]
    const last = h.pop() as ScheduledEvent<T>
    if (h.length > 0) {
      h[0] = last
      this.siftDown(0)
    }
    return top
  }

  private less(i: number, j: number): boolean {
    const a = this.heap[i]
    const b = this.heap[j]
    return a.time < b.time || (a.time === b.time && a.seq < b.seq)
  }

  private swap(i: number, j: number): void {
    const t = this.heap[i]
    this.heap[i] = this.heap[j]
    this.heap[j] = t
  }

  private siftUp(i: number): void {
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!this.less(i, p)) break
      this.swap(i, p)
      i = p
    }
  }

  private siftDown(i: number): void {
    const n = this.heap.length
    for (;;) {
      const l = 2 * i + 1
      const r = l + 1
      let m = i
      if (l < n && this.less(l, m)) m = l
      if (r < n && this.less(r, m)) m = r
      if (m === i) return
      this.swap(i, m)
      i = m
    }
  }
}
