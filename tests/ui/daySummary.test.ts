import { describe, expect, it } from 'vitest'
import { daySummary } from '../../src/ui/daySummary'

describe('daySummary', () => {
  it('sums doses, carbs and counts glucose', () => {
    expect(daySummary([{ kind: 'dose', units: 6 }, { kind: 'dose', units: 20 }, { kind: 'meal', carbs: 77.8 }, { kind: 'bg' }]))
      .toBe('打针 26 单位 · 吃 77.8 克 · 血糖 1 次')
    expect(daySummary([{ kind: 'bg' }, { kind: 'bg' }])).toBe('血糖 2 次')
    expect(daySummary([])).toBe('')
  })
  it('limits to one decimal and drops float noise', () => {
    expect(daySummary([{ kind: 'dose', units: 0.1 }, { kind: 'dose', units: 0.2 }])).toBe('打针 0.3 单位')
  })
})
