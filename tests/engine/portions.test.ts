import { describe, it, expect } from 'vitest'
import { portionText } from '../../src/engine/portions'

const staples = [{ name: '米饭', unit: '碗', carbsPerPortion: 50 }, { name: '馒头', unit: '个', carbsPerPortion: 50 }]
describe('portionText', () => {
  it('formats portions', () => {
    expect(portionText(75, staples)).toBe('≈ 1.5 碗米饭 / 1.5 个馒头')
    expect(portionText(50, staples)).toBe('≈ 1 碗米饭 / 1 个馒头')
    expect(portionText(10, staples)).toBe('')
  })
})
