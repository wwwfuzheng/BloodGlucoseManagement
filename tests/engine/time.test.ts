import { describe, it, expect } from 'vitest'
import { localTimeOn, formatHHmm, groupByLocalDay } from '../../src/engine/time'

const at = (d: number, h: number, m = 0) => new Date(2026, 11, 1 + d, h, m).getTime()

describe('time utils', () => {
  it('localTimeOn / formatHHmm', () => {
    expect(localTimeOn(at(0, 15, 20), '08:00')).toBe(at(0, 8))
    expect(formatHHmm(at(0, 13, 35))).toBe('13:35')
  })
  it('groupByLocalDay splits at local midnight', () => {
    const g = groupByLocalDay([{ time: at(0, 23, 30) }, { time: at(1, 0, 10) }])
    expect(g.map(x => x.date)).toEqual(['2026-12-02', '2026-12-01'])
  })
})
