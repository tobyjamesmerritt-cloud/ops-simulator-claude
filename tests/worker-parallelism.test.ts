/** PO decision 2026-12-13: a run uses cores minus one Web Workers, at least 1 and at most 8. */
import { describe, it, expect } from 'vitest'
import { MAX_WORKERS, parallelismForCores } from '../src/run/worker-executor'

describe('worker count', () => {
  it('leaves one core for the UI', () => {
    expect(parallelismForCores(4)).toBe(3)
    expect(parallelismForCores(8)).toBe(7)
  })
  it('caps at 8', () => {
    expect(MAX_WORKERS).toBe(8)
    expect(parallelismForCores(9)).toBe(8)
    expect(parallelismForCores(32)).toBe(8)
  })
  it('always runs at least one', () => {
    expect(parallelismForCores(1)).toBe(1)
    expect(parallelismForCores(2)).toBe(1)
  })
  it('falls back when the browser does not say', () => {
    expect(parallelismForCores(undefined as unknown as number)).toBe(1)
    expect(parallelismForCores(0)).toBe(1)
  })
})
