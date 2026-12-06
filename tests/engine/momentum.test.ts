import { describe, it, expect } from 'vitest'
import { TREND_RATE, momentumEffect } from '../../src/engine/momentum'

describe('momentum', () => {
  it('TREND_RATE has the fixed rates', () => {
    expect(TREND_RATE).toEqual({ upFast: 0.15, up: 0.08, flat: 0, down: -0.08, downFast: -0.15 })
  })
  it('momentumEffect decays over 30 minutes', () => {
    expect(momentumEffect('downFast', 10)).toBeCloseTo(-1.25, 9)
    expect(momentumEffect('downFast', 30)).toBeCloseTo(-2.25, 9)
    expect(momentumEffect('downFast', 120)).toBeCloseTo(-2.25, 9)
    expect(momentumEffect('up', 30)).toBeCloseTo(1.2, 9)
    expect(momentumEffect('flat', 60)).toBe(0)
  })
  it('momentumEffect is 0 at or before t=0', () => {
    expect(momentumEffect('upFast', 0)).toBe(0)
    expect(momentumEffect('downFast', -10)).toBe(0)
  })
})
