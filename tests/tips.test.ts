/** REQ-015: tips are on until the user turns them off, and the choice is remembered. */
import { describe, it, expect } from 'vitest'
import { readTipsOn } from '../src/tips/tips-setting'

const holding = (value: string | null) => () => ({ getItem: () => value })

describe('tips setting', () => {
  it('is on until the user chooses', () => expect(readTipsOn(holding(null))).toBe(true))
  it('remembers either choice', () => {
    expect(readTipsOn(holding('off'))).toBe(false)
    expect(readTipsOn(holding('on'))).toBe(true)
  })
  it('is on when the browser blocks storage', () => {
    expect(readTipsOn(() => { throw new Error('blocked') })).toBe(true)
  })
})
