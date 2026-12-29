import { describe, it, expect } from 'vitest'
import { INSULINS } from '../../src/engine/insulins'
import {
  basalDeviationEffect, basalFits, basalMissed, basalReminderDue, habitSlot, sameHabit, withAssumedBasal,
} from '../../src/engine/basal'
import { localDateKey } from '../../src/engine/time'

const at = (d: number, h: number, m = 0) => new Date(2026, 11, 10 + d, h, m).getTime()
const habit = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 } as const
const dose = (t: number) => ({ time: t, insulinId: 'glargineU300' as const, units: 20 })

describe('basal', () => {
  it('sameHabit：时间不分先后，种类、单位、次数、时间任一不同都不算一样', () => {
    const a = { insulinId: 'glargineU300' as const, times: ['08:00', '20:00'], unitsPerDose: 7 }
    expect(sameHabit(a, { ...a, times: ['20:00', '08:00'] })).toBe(true)
    expect(a.times).toEqual(['08:00', '20:00'])
    for (const b of [
      { ...a, unitsPerDose: 8 }, { ...a, insulinId: 'glargineU100' as const },
      { ...a, times: ['08:00', '21:00'] }, { ...a, times: ['08:00'] }, { ...a, times: ['08:00', '08:00'] },
    ]) {
      expect(sameHabit(a, b)).toBe(false)
      expect(sameHabit(b, a)).toBe(false)
    }
  })
  it('habitSlot：前后 60 分钟里最近的习惯时间，跨午夜也认，不看秒', () => {
    expect(habitSlot(at(0, 8, 40), ['08:00', '20:00'])).toBe(at(0, 8))
    expect(habitSlot(at(0, 7), ['08:00'])).toBe(at(0, 8))
    expect(habitSlot(at(0, 6, 59), ['08:00'])).toBeUndefined()
    expect(habitSlot(at(0, 9) + 59_000, ['08:00'])).toBe(at(0, 8))
    expect(habitSlot(at(0, 9, 1), ['08:00'])).toBeUndefined()
    expect(habitSlot(at(0, 0, 10), ['23:30'])).toBe(at(-1, 23, 30))
    expect(habitSlot(at(0, 23, 50), ['00:20'])).toBe(at(1, 0, 20))
    expect(habitSlot(at(0, 8, 50), ['08:00', '09:00'])).toBe(at(0, 9))
  })
  it('basalFits：种类、单位都一样，每针对得上一个没用过的习惯时间', () => {
    const twice = { ...habit, times: ['08:00', '20:00'] }
    expect(basalFits([], habit)).toBe(true)
    expect(basalFits([dose(at(0, 8)), dose(at(1, 7)), dose(at(2, 9))], habit)).toBe(true)
    expect(basalFits([dose(at(0, 8)), dose(at(0, 20, 30))], twice)).toBe(true)
    expect(basalFits([dose(at(0, 8)), dose(at(0, 20, 30))], habit)).toBe(false)
    expect(basalFits([dose(at(0, 8)), dose(at(1, 9, 1))], habit)).toBe(false)
    expect(basalFits([dose(at(0, 7, 50)), dose(at(0, 8, 10))], habit)).toBe(false)
    expect(basalFits([{ ...dose(at(0, 8)), units: 19 }], habit)).toBe(false)
    expect(basalFits([{ ...dose(at(0, 8)), insulinId: 'glargineU100' }], habit)).toBe(false)
  })
  it('assumes every habit time in [now − 72h, now + 8h] when nothing is recorded', () => {
    expect(withAssumedBasal([], habit, at(0, 12)).map(d => d.time)).toEqual([at(-2, 8), at(-1, 8), at(0, 8)])
    // 02:00: today's 08:00 is upcoming (within 8 h) and the window reaches back to day −3 08:00
    expect(withAssumedBasal([], habit, at(0, 2)).map(d => d.time)).toEqual([at(-3, 8), at(-2, 8), at(-1, 8), at(0, 8)])
    expect(withAssumedBasal([], habit, at(0, 12))[0]).toEqual({ time: at(-2, 8), insulinId: 'glargineU300', units: 20 })
  })
  it('window edges are inclusive', () => {
    expect(withAssumedBasal([], habit, at(0, 0)).map(d => d.time)).toEqual([at(-3, 8), at(-2, 8), at(-1, 8), at(0, 8)])
    expect(withAssumedBasal([], habit, at(-1, 23, 59)).map(d => d.time)).not.toContain(at(0, 8))
  })
  it('a recorded dose within half the dosing interval (±12 h once daily) replaces the assumption', () => {
    const now = at(0, 14)
    const late = withAssumedBasal([dose(at(0, 9))], habit, now).map(d => d.time)
    expect(late).toEqual([at(-2, 8), at(-1, 8), at(0, 9)])
    // logged 5 h late (13:00): no assumed 08:00 next to it
    expect(withAssumedBasal([dose(at(0, 13))], habit, now).map(d => d.time)).toEqual([at(-2, 8), at(-1, 8), at(0, 13)])
    expect(withAssumedBasal([dose(at(0, 4))], habit, now).map(d => d.time)).toEqual([at(-2, 8), at(-1, 8), at(0, 4)])
    // edges: exactly 12 h covers, 12 h + 1 min does not
    expect(withAssumedBasal([dose(at(0, 20))], habit, at(0, 21)).map(d => d.time)).toEqual([at(-2, 8), at(-1, 8), at(0, 20)])
    expect(withAssumedBasal([dose(at(0, 20, 1))], habit, at(0, 21)).map(d => d.time))
      .toEqual([at(-2, 8), at(-1, 8), at(0, 8), at(0, 20, 1)])
  })
  it('twice daily: the coverage window is ±6 h', () => {
    const twice = { ...habit, times: ['08:00', '20:00'], unitsPerDose: 10 }
    const out = withAssumedBasal([{ ...dose(at(0, 13)), units: 10 }], twice, at(0, 15)).map(d => d.time)
    expect(out).toContain(at(0, 13))
    expect(out).not.toContain(at(0, 8)) // 5 h away: covered
    expect(out).toContain(at(0, 20)) // 7 h away: still assumed
  })
  it('还没打 today: today\'s past habit times count as missed, upcoming and other days are still assumed', () => {
    const today = localDateKey(at(0, 12))
    expect(withAssumedBasal([], habit, at(0, 10, 30), today).map(d => d.time)).toEqual([at(-2, 8), at(-1, 8)])
    expect(withAssumedBasal([], habit, at(0, 7), today).map(d => d.time)).toEqual([at(-3, 8), at(-2, 8), at(-1, 8), at(0, 8)])
    expect(withAssumedBasal([], habit, at(0, 10, 30), localDateKey(at(-5, 12))).map(d => d.time))
      .toEqual([at(-2, 8), at(-1, 8), at(0, 8)])
    // a dismissal only counts on the day it was made: after midnight yesterday's dose is assumed again
    expect(withAssumedBasal([], habit, at(0, 7), localDateKey(at(-1, 12))).map(d => d.time))
      .toEqual([at(-3, 8), at(-2, 8), at(-1, 8), at(0, 8)])
    const twice = { ...habit, times: ['08:00', '20:00'] }
    expect(withAssumedBasal([], twice, at(0, 13), today).map(d => d.time))
      .toEqual([at(-3, 20), at(-2, 8), at(-2, 20), at(-1, 8), at(-1, 20), at(0, 20)])
  })
  it('sorted output, input untouched, junk habit times ignored', () => {
    const rec = [dose(at(-1, 9)), dose(at(-2, 7))]
    const out = withAssumedBasal(rec, { ...habit, times: ['08:00', 'xx'] }, at(0, 12))
    expect(out.map(d => d.time)).toEqual([at(-2, 7), at(-1, 9), at(0, 8)])
    expect(rec.map(d => d.time)).toEqual([at(-1, 9), at(-2, 7)])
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

  describe('basalMissed：点过「还没打」，到点的长效后来也没记', () => {
    const TODAY = localDateKey(at(0, 12)), YESTERDAY = localDateKey(at(-1, 12))
    const evening = { ...habit, times: ['21:00'] }, twice = { ...habit, times: ['08:00', '20:00'] }

    it('没点过、前天或更早点的，看不出漏没漏', () => {
      for (const on of [undefined, localDateKey(at(-2, 12)), localDateKey(at(1, 12))]) {
        expect(basalMissed(habit, [], at(0, 12), on)).toBe(false)
      }
    })
    it('今天点的：和到期提醒一样看', () => {
      expect(basalMissed(habit, [], at(0, 9, 59), TODAY)).toBe(false)
      expect(basalMissed(habit, [], at(0, 10), TODAY)).toBe(true)
      expect(basalMissed(habit, [dose(at(0, 8, 40))], at(0, 10), TODAY)).toBe(false)
      expect(basalMissed(evening, [], at(0, 12), TODAY)).toBe(false) // 今晚的还没到
    })
    it('昨晚点的：昨晚那针后来记了就不算漏', () => {
      expect(basalMissed(evening, [], at(0, 8), YESTERDAY)).toBe(true)
      expect(basalMissed(evening, [dose(at(-1, 23, 30))], at(0, 8), YESTERDAY)).toBe(false)
      expect(basalMissed(evening, [dose(at(-2, 21))], at(0, 8), YESTERDAY)).toBe(true)
    })
    it('昨天早上漏的，今天早上那针不能顶替', () => {
      expect(basalMissed(habit, [dose(at(0, 8))], at(0, 9), YESTERDAY)).toBe(true)
      expect(basalMissed(habit, [dose(at(-1, 11)), dose(at(0, 8))], at(0, 9), YESTERDAY)).toBe(false)
      expect(basalMissed(habit, [dose(at(-1, 4))], at(0, 9), YESTERDAY)).toBe(false) // 早 4 小时以内也认
      expect(basalMissed(habit, [dose(at(-1, 3, 59))], at(0, 9), YESTERDAY)).toBe(true)
    })
    it('一天两次的，每一针都要记了；没过习惯时间 2 小时的先不算', () => {
      expect(basalMissed(twice, [dose(at(-1, 20))], at(0, 8), YESTERDAY)).toBe(true)
      expect(basalMissed(twice, [dose(at(-1, 8)), dose(at(-1, 20))], at(0, 8), YESTERDAY)).toBe(false)
      const late = { ...habit, times: ['23:30'] }
      expect(basalMissed(late, [], at(0, 1, 29), YESTERDAY)).toBe(false)
      expect(basalMissed(late, [], at(0, 1, 30), YESTERDAY)).toBe(true)
    })
  })
})
