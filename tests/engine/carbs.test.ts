import { describe, it, expect } from 'vitest'
import { ABSORPTION, absorbedFraction, mealAbsorptionMin } from '../../src/engine/carbs'

describe('carbs', () => {
  it('ABSORPTION has the fixed presets', () => {
    expect(ABSORPTION).toEqual({ veryFast: 60, fast: 120, medium: 180, slow: 270 })
  })
  it('absorbedFraction is the triangle-rate S curve', () => {
    expect(absorbedFraction(-5, 180)).toBe(0)
    expect(absorbedFraction(45, 180)).toBeCloseTo(0.125, 9)
    expect(absorbedFraction(90, 180)).toBeCloseTo(0.5, 9)
    expect(absorbedFraction(135, 180)).toBeCloseTo(0.875, 9)
    expect(absorbedFraction(200, 180)).toBe(1)
  })
  it('mealAbsorptionMin weights by carbs', () => {
    expect(mealAbsorptionMin([{ carbs: 40, absorptionMin: 180 }, { carbs: 20, absorptionMin: 120 }])).toBe(160)
    expect(mealAbsorptionMin([])).toBe(180)
  })
  it('mealAbsorptionMin falls back to 180 when total carbs is zero', () => {
    expect(mealAbsorptionMin([{ carbs: 0, absorptionMin: 120 }])).toBe(180)
  })
})
