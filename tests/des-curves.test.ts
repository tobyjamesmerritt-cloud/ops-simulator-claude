import { describe, it, expect } from 'vitest'
import { createRng } from '../src/simulation/des/rng'
import {
  CURVE_LIBRARY, CURVE_TYPES, curveFromSpec, curveMean, validateCurve, type CurveSpec,
} from '../src/simulation/des/curves'

const N = 200_000

function draws(spec: CurveSpec, seed = 1, n = N): number[] {
  const sample = curveFromSpec(spec)
  const rng = createRng(seed)
  return Array.from({ length: n }, () => sample(rng))
}
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length

// A made-up "most arrive early, long tail" curve (generic: the numbers mean nothing in particular).
const TAIL: CurveSpec = {
  type: 'histogram',
  bins: [
    { from: 0, to: 1, share: 40 },
    { from: 1, to: 3, share: 45 },
    { from: 3, to: 14, share: 12 },
    { from: 14, to: 60, share: 3 },
  ],
}

const READY_MADE: CurveSpec[] = [
  { type: 'constant', value: 7 },
  { type: 'uniform', min: 2, max: 10 },
  { type: 'exponential', mean: 5 },
  { type: 'triangular', min: 1, mode: 4, max: 13 },
  { type: 'lognormal', mean: 30, cv: 0.8 },
  TAIL,
]

describe('curve library', () => {
  it('lists every curve type with a description and its settings', () => {
    expect(CURVE_LIBRARY.map((c) => c.type)).toEqual(CURVE_TYPES)
    expect(READY_MADE.map((c) => c.type).sort()).toEqual([...CURVE_TYPES].sort())
    for (const c of CURVE_LIBRARY) {
      expect(c.label.length).toBeGreaterThan(0)
      expect(c.description.length).toBeGreaterThan(0)
      expect(c.params.length).toBeGreaterThan(0)
    }
  })

  it('accepts every ready-made curve and survives a JSON round trip', () => {
    for (const spec of READY_MADE) {
      expect(validateCurve(spec, 'c')).toEqual([])
      const copy = JSON.parse(JSON.stringify(spec)) as CurveSpec
      expect(draws(copy, 3, 50)).toEqual(draws(spec, 3, 50))
    }
  })

  it('is repeatable: same seed gives the same draws, a different seed does not', () => {
    for (const spec of READY_MADE.filter((s) => s.type !== 'constant')) {
      expect(draws(spec, 5, 100)).toEqual(draws(spec, 5, 100))
      expect(draws(spec, 5, 100)).not.toEqual(draws(spec, 6, 100))
    }
  })

  it('draws match each curve\'s long-run average', () => {
    for (const spec of READY_MADE) {
      const expected = curveMean(spec)
      const got = mean(draws(spec))
      const sd = Math.sqrt(draws(spec).reduce((a, x) => a + (x - got) ** 2, 0) / N)
      expect(Math.abs(got - expected)).toBeLessThanOrEqual(Math.max(4 * sd / Math.sqrt(N), 1e-9))
    }
  })

  it('keeps every draw inside its limits', () => {
    expect(new Set(draws({ type: 'constant', value: 7 }, 1, 20))).toEqual(new Set([7]))
    for (const x of draws({ type: 'uniform', min: 2, max: 10 })) {
      expect(x).toBeGreaterThanOrEqual(2)
      expect(x).toBeLessThan(10)
    }
    for (const x of draws({ type: 'triangular', min: 1, mode: 4, max: 13 })) {
      expect(x).toBeGreaterThanOrEqual(1)
      expect(x).toBeLessThanOrEqual(13)
    }
    for (const x of draws(TAIL)) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThan(60)
    }
  })
})

describe('draw-your-own curve (histogram)', () => {
  it('puts the stated share of draws in each range', () => {
    const xs = draws(TAIL)
    for (const bin of (TAIL as Extract<CurveSpec, { type: 'histogram' }>).bins) {
      const share = (xs.filter((x) => x >= bin.from && x < bin.to).length / N) * 100
      expect(Math.abs(share - bin.share)).toBeLessThan(0.5)
    }
  })

  it('gives the long tail its small share: a few draws land late', () => {
    const late = draws(TAIL).filter((x) => x >= 14).length / N
    expect(late).toBeGreaterThan(0.02)
    expect(late).toBeLessThan(0.04)
  })

  it('never draws from a range with a zero share, and allows gaps between ranges', () => {
    const spec: CurveSpec = {
      type: 'histogram',
      bins: [
        { from: 0, to: 1, share: 50 },
        { from: 1, to: 2, share: 0 },
        { from: 5, to: 6, share: 50 },
      ],
    }
    expect(validateCurve(spec, 'c')).toEqual([])
    for (const x of draws(spec)) expect(x < 1 || (x >= 5 && x < 6)).toBe(true)
  })

  it('works with a single range', () => {
    const xs = draws({ type: 'histogram', bins: [{ from: 3, to: 4, share: 100 }] }, 1, 1000)
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(3)
    expect(Math.max(...xs)).toBeLessThan(4)
  })
})

describe('curve validation', () => {
  const messages = (spec: unknown): string => validateCurve(spec, 'c').map((i) => `${i.path}: ${i.message}`).join(' | ')

  it('rejects things that are not curves', () => {
    expect(messages(null)).toMatch(/must be an object/)
    expect(messages({})).toMatch(/unknown curve type/)
    expect(messages({ type: 'bell' })).toMatch(/unknown curve type "bell"/)
  })

  it('rejects bad settings, with the setting named', () => {
    expect(messages({ type: 'constant', value: -1 })).toMatch(/c\.value/)
    expect(messages({ type: 'constant', value: NaN })).toMatch(/c\.value/)
    expect(messages({ type: 'uniform', min: 5, max: 5 })).toMatch(/c\.max/)
    expect(messages({ type: 'exponential', mean: 0 })).toMatch(/c\.mean/)
    expect(messages({ type: 'triangular', min: 1, mode: 0, max: 3 })).toMatch(/min <= mode <= max/)
    expect(messages({ type: 'lognormal', mean: 5, cv: 0 })).toMatch(/c\.cv/)
  })

  it('requires histogram shares to total exactly 100%', () => {
    expect(messages({ type: 'histogram', bins: [{ from: 0, to: 1, share: 60 }, { from: 1, to: 2, share: 30 }] })).toMatch(/total exactly 100% \(they total 90\)/)
    expect(messages({ type: 'histogram', bins: [{ from: 0, to: 1, share: 60 }, { from: 1, to: 2, share: 41 }] })).toMatch(/total exactly 100%/)
    expect(messages({ type: 'histogram', bins: [{ from: 0, to: 1, share: 33.3 }, { from: 1, to: 2, share: 33.3 }, { from: 2, to: 3, share: 33.4 }] })).toBe('')
  })

  it('rejects empty, backwards, overlapping and negative histogram ranges', () => {
    expect(messages({ type: 'histogram', bins: [] })).toMatch(/at least one range/)
    expect(messages({ type: 'histogram', bins: [{ from: 2, to: 1, share: 100 }] })).toMatch(/bins\[0\]\.to/)
    expect(messages({ type: 'histogram', bins: [{ from: 0, to: 5, share: 50 }, { from: 3, to: 6, share: 50 }] })).toMatch(/in order and must not overlap/)
    expect(messages({ type: 'histogram', bins: [{ from: -1, to: 1, share: 100 }] })).toMatch(/from must be 0 or more/)
    expect(messages({ type: 'histogram', bins: [{ from: 0, to: 1, share: -10 }, { from: 1, to: 2, share: 110 }] })).toMatch(/share must be 0 or more/)
  })

  it('refuses to build a sampler from an invalid curve', () => {
    expect(() => curveFromSpec({ type: 'exponential', mean: -2 })).toThrow(/invalid curve/)
    expect(() => curveFromSpec({ type: 'histogram', bins: [{ from: 0, to: 1, share: 99 }] })).toThrow(/total exactly 100%/)
  })
})
