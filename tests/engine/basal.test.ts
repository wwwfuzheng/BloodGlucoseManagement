import { describe, it, expect } from 'vitest'
import { INSULINS } from '../../src/engine/insulins'
import { withVirtualBasal, basalDeviationEffect, basalReminderDue } from '../../src/engine/basal'

const at = (d: number, h: number, m = 0) => new Date(2026, 11, 10 + d, h, m).getTime()
const habit = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 } as const
const dose = (t: number) => ({ time: t, insulinId: 'glargineU300' as const, units: 20 })

describe('basal', () => {
  it('virtual history fills the 72h before setup', () => {
    expect(withVirtualBasal([], habit, at(0, 12)).map(d => d.time)).toEqual([at(-2, 8), at(-1, 8), at(0, 8)])
  })
  it('virtual history stops at the earliest recorded dose', () => {
    expect(withVirtualBasal([dose(at(-1, 8))], habit, at(0, 12)).map(d => d.time))
      .toEqual([at(-4, 8), at(-3, 8), at(-2, 8), at(-1, 8)])
  })
  it('on-time daily basal has ~zero effect', () => {
    const doses = [-4, -3, -2, -1, 0].map(d => dose(at(d, 8)))
    const now = at(0, 14)
    expect(Math.abs(basalDeviationEffect(doses, habit, INSULINS, 2.5, now, now + 360 * 60000))).toBeLessThan(0.2)
  })
  it('missed dose today raises glucose by isf × A_ss × minutes', () => {
    const doses = [-4, -3, -2, -1].map(d => dose(at(d, 8)))
    const now = at(0, 14)
    expect(basalDeviationEffect(doses, habit, INSULINS, 2.5, now, now + 360 * 60000)).toBeCloseTo(12.5, 2)
  })
  it('basalReminderDue', () => {
    expect(basalReminderDue(habit, [], at(0, 9, 59))).toBeNull()
    expect(basalReminderDue(habit, [], at(0, 10))).toBe('08:00')
    expect(basalReminderDue(habit, [dose(at(0, 7, 30))], at(0, 10))).toBeNull()
    expect(basalReminderDue(habit, [dose(at(-1, 8))], at(0, 10))).toBe('08:00')
  })
})
