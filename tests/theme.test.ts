/** SIM-100: light mode by default, dark as a remembered choice. */
import { describe, it, expect } from 'vitest'
import { readTheme } from '../src/theme/theme'

const holding = (value: string | null) => () => ({ getItem: () => value })

describe('light and dark mode', () => {
  it('is light until the user chooses', () => expect(readTheme(holding(null))).toBe('light'))
  it('remembers either choice', () => {
    expect(readTheme(holding('dark'))).toBe('dark')
    expect(readTheme(holding('light'))).toBe('light')
  })
  it('ignores a value it does not know', () => expect(readTheme(holding('blue'))).toBe('light'))
  it('is light when the browser blocks storage', () => {
    expect(readTheme(() => { throw new Error('blocked') })).toBe('light')
  })
})
