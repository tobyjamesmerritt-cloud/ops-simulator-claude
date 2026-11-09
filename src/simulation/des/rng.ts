/**
 * Seeded pseudo-random number generator (sfc32).
 * Same seed => same sequence, on every platform. Pure; no globals.
 */
export interface Rng {
  /** Uniform in [0, 1). */
  next(): number
}

function splitmix32(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x9e3779b9) >>> 0
    let z = s
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0
    return (z ^ (z >>> 16)) >>> 0
  }
}

export function createRng(seed: number): Rng {
  const init = splitmix32(seed)
  let a = init()
  let b = init()
  let c = init()
  let d = init()
  const rng: Rng = {
    next() {
      a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0
      const t = (a + b) | 0
      a = b ^ (b >>> 9)
      b = (c + (c << 3)) | 0
      c = (c << 21) | (c >>> 11)
      d = (d + 1) | 0
      const r = (t + d) | 0
      c = (c + r) | 0
      return (r >>> 0) / 4294967296
    },
  }
  // Discard a few outputs to decorrelate nearby seeds.
  for (let i = 0; i < 12; i++) rng.next()
  return rng
}
