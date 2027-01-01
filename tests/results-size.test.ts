import { describe, expect, it } from 'vitest'
import { MIN_MAP, MIN_RESULTS, readResultsShare, shareFor } from '../src/results/results-size'

describe('the size of the results next to the map (SIM-144)', () => {
  it('follows the divider', () => {
    expect(shareFor(300, 1000)).toBe(0.3)
  })

  it('always leaves some of the map and some of the results', () => {
    expect(shareFor(5000, 1000) * 1000).toBeCloseTo(1000 - MIN_MAP)
    expect(shareFor(-50, 1000) * 1000).toBeCloseTo(MIN_RESULTS)
  })

  it('shares a window too short for both equally', () => {
    expect(shareFor(10, 100)).toBe(0.5)
  })

  it('remembers a size, and falls back to the usual one', () => {
    const from = (saved: string | null) => readResultsShare(() => ({ getItem: () => saved }))
    expect(from('0.7')).toBe(0.7)
    for (const bad of [null, '', 'tall', '0', '1', '-2', 'NaN']) expect(from(bad)).toBeNull()
    expect(readResultsShare(() => { throw new Error('blocked') })).toBeNull()
  })
})
