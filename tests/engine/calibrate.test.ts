import { describe, expect, it } from 'vitest'
import {
  afternoonBasal, basalStoppedLow, basalVerdict, bgBlock, calibrate, CALIB, cautiousParams, dawnBasalIssue, icrFrom, inDawnHours, interference, isfFrom, recentTests,
  startBlocks, startRange, steadyBasal, summarize, testDurationMin, unitOptions, type CalibTest,
} from '../../src/engine/calibrate'
import { predict, type PredictInput } from '../../src/engine/predict'
import { INSULINS } from '../../src/engine/insulins'
import { APP_DEFAULT_TARGETS } from '../../src/engine/params'
import { DAWN, DAWN_HABIT } from '../helpers'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const NOW = new Date(2026, 0, 5, 12, 0).getTime()
const T = APP_DEFAULT_TARGETS // safeLow 5.0
const params = { icr: 12.5, isf: 2.5 }

function basalTest(over: Partial<CalibTest> = {}): CalibTest {
  return { kind: 'basal', insulinId: 'aspart', startedAt: NOW - 5 * HOUR, dueAt: NOW - HOUR, startBg: 8,
    status: 'done', finishedAt: NOW - HOUR, minBg: 7.4, maxBg: 8.6, ...over }
}
function mealTest(endBg: number, over: Partial<CalibTest> = {}): CalibTest {
  return { kind: 'meal', insulinId: 'aspart', startedAt: NOW - 2 * DAY, dueAt: NOW - 2 * DAY + 5 * HOUR, startBg: 8,
    units: 4, carbs: 50, status: 'done', finishedAt: NOW - 2 * DAY + 5 * HOUR, endBg, ...over }
}
function corrTest(endBg: number, over: Partial<CalibTest> = {}): CalibTest {
  return { kind: 'correction', insulinId: 'aspart', startedAt: NOW - DAY, dueAt: NOW - DAY + 5 * HOUR, startBg: 13,
    units: 2, status: 'done', finishedAt: NOW - DAY + 5 * HOUR, endBg, ...over }
}

/** 1 月几号的几点；0 以下是 12 月 */
const clock = (day: number, h: number, m = 0) => new Date(2026, 0, day, h, m).getTime()
/** 一次做完的第 1 步 */
const step1 = (startedAt: number, ok = true, over: Partial<CalibTest> = {}) => basalTest({
  startedAt, dueAt: startedAt + 4 * HOUR, finishedAt: startedAt + 4 * HOUR, maxBg: ok ? 8.6 : 9.5, basal: DAWN_HABIT, ...over,
})
/** 一次做完的早上测试，读数写成 [起点, …4 个] */
const fasting = (startedAt: number, [startBg, ...readings]: number[], over: Partial<CalibTest> = {}): CalibTest => ({
  kind: 'dawn', insulinId: 'aspart', startedAt, dueAt: startedAt + 4 * HOUR, finishedAt: startedAt + 4 * HOUR,
  startBg: startBg!, readings, basal: DAWN_HABIT, status: 'done', ...over,
})
const RISE = [6.1, 6.7, 7.1, 9.4, 9.8], STEADY = [6, 6.5, 6.2, 5.5, 6.9], FALLING = [8, 6.8, 8, 9, 10], UNCLEAR = [6, 7.5, 8, 7, 6.5]
const LOW = { status: 'void', voidReason: 'low' } as const

describe('testDurationMin', () => {
  it('basal is 4 h; the others last as long as the short insulin acts', () => {
    expect(testDurationMin('basal', INSULINS.aspart.model)).toBe(240)
    expect(testDurationMin('dawn', INSULINS.regular.model)).toBe(240)
    expect(testDurationMin('meal', INSULINS.aspart.model)).toBe(300)
    expect(testDurationMin('correction', INSULINS.regular.model)).toBe(420)
    expect(testDurationMin('meal', { type: 'exponential', tp: 75, td: 360 })).toBe(360)
  })
})

describe('startBlocks', () => {
  const base = {
    kind: 'basal' as const, now: NOW, catalog: INSULINS, doses: [], meals: [], exercises: [], bg: [], tests: [],
    insulinId: 'aspart' as const, hypo: 3.9, basalOff: false,
  }
  it('nothing recent → no blocks', () => { expect(startBlocks(base)).toEqual([]) })
  it('active short insulin blocks until it has finished; basal doses do not', () => {
    const doses = [
      { time: NOW - 2 * HOUR, insulinId: 'aspart' as const, units: 3 },
      { time: NOW - 6 * HOUR, insulinId: 'regular' as const, units: 3 }, // 7 h of action, ends later than a 5 h rule would say
      { time: NOW - HOUR, insulinId: 'glargineU300' as const, units: 20 },
    ]
    expect(startBlocks({ ...base, doses })).toEqual([{ code: 'bolusActive', until: NOW + 3 * HOUR }])
    expect(startBlocks({ ...base, doses: [doses[1]!] })).toEqual([{ code: 'bolusActive', until: NOW + HOUR }])
    expect(startBlocks({ ...base, doses: [{ time: NOW - 5 * HOUR, insulinId: 'aspart', units: 3 }] })).toEqual([])
  })
  it('a meal blocks for 3 h, or longer when it absorbs slower; planned meals count, empty ones do not', () => {
    expect(startBlocks({ ...base, meals: [{ time: NOW - 2 * HOUR, carbs: 20, absorptionMin: 60 }] }))
      .toEqual([{ code: 'mealRecent', until: NOW + HOUR }])
    expect(startBlocks({ ...base, meals: [{ time: NOW - 4 * HOUR, carbs: 20, absorptionMin: 270 }] }))
      .toEqual([{ code: 'mealRecent', until: NOW + 30 * MIN }])
    expect(startBlocks({ ...base, meals: [{ time: NOW + 15 * MIN, carbs: 20, absorptionMin: 180 }] })[0]!.code).toBe('mealRecent')
    expect(startBlocks({ ...base, meals: [{ time: NOW - HOUR, carbs: 0, absorptionMin: 180 }] })).toEqual([])
  })
  it('exercise blocks for 12 h after it ends', () => {
    expect(startBlocks({ ...base, exercises: [{ time: NOW - 3 * HOUR, kind: 'walk', durationMin: 60 }] }))
      .toEqual([{ code: 'exerciseRecent', until: NOW + 10 * HOUR }])
    expect(startBlocks({ ...base, exercises: [{ time: NOW - 13 * HOUR, kind: 'walk', durationMin: 60 }] })).toEqual([])
  })
  it('a low in the last 24 h blocks, whether recorded or from an aborted test', () => {
    expect(startBlocks({ ...base, bg: [{ time: NOW - 10 * HOUR, value: 3.8 }] }))
      .toEqual([{ code: 'lowRecent', until: NOW + 14 * HOUR }])
    expect(startBlocks({ ...base, bg: [{ time: NOW - 10 * HOUR, value: 3.9 }] })).toEqual([])
    expect(startBlocks({ ...base, tests: [mealTest(0, { status: 'void', voidReason: 'low', finishedAt: NOW - HOUR })] }))
      .toEqual([{ code: 'lowRecent', until: NOW + 23 * HOUR }])
    expect(startBlocks({ ...base, tests: [mealTest(0, { status: 'void', voidReason: 'cancelled', finishedAt: NOW - HOUR })] })).toEqual([])
  })
  it('must end by 23:00 and not start before 05:00, so nobody sleeps through a test', () => {
    const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m).getTime()
    const passed = [basalTest()]
    const corr = (now: number, insulinId: 'aspart' | 'regular' = 'aspart') =>
      startBlocks({ ...base, kind: 'correction', now, insulinId, tests: passed })
    expect(corr(at(18))).toEqual([])
    expect(corr(at(18, 1))).toEqual([{ code: 'overnight', until: at(23, 1) }])
    expect(corr(at(16, 30), 'regular')).toEqual([{ code: 'overnight', until: at(23, 30) }])
    expect(startBlocks({ ...base, now: at(19) })).toEqual([])
    expect(startBlocks({ ...base, now: at(21) })[0]!.code).toBe('overnight')
    expect(startBlocks({ ...base, now: at(4, 59) })[0]!.code).toBe('overnight')
    // 5:00 不算跨夜，但第 1 步要等到 11:00
    expect(startBlocks({ ...base, now: at(5) })).toEqual([{ code: 'notAfternoon', until: at(11) }])
  })
  it('basal out of step blocks every step', () => {
    expect(startBlocks({ ...base, basalOff: true })).toEqual([{ code: 'basalOff' }])
  })
  it('第 3、4 步可以直接测；第 1 步近 14 天测过、没通过的才不行', () => {
    for (const kind of ['meal', 'correction'] as const) {
      expect(startBlocks({ ...base, kind })).toEqual([])
      expect(startBlocks({ ...base, kind, tests: [step1(clock(4, 13))] })).toEqual([])
      expect(startBlocks({ ...base, kind, tests: [step1(clock(4, 13), false)] })).toEqual([{ code: 'basalFailed' }])
      expect(startBlocks({ ...base, kind, tests: [step1(NOW - 15 * DAY, false)] })).toEqual([])
      // 以前上午测的升了，看不出是不是长效的问题，不挡
      expect(startBlocks({ ...base, kind, tests: [basalTest({ maxBg: 9.5 })] })).toEqual([])
      // 看最近一次
      expect(startBlocks({ ...base, kind, tests: [step1(clock(3, 13)), step1(clock(4, 13), false)] })).toEqual([{ code: 'basalFailed' }])
      expect(startBlocks({ ...base, kind, tests: [step1(clock(3, 13), false), step1(clock(4, 13))] })).toEqual([])
    }
  })
  it('设了早餐系数后，定量餐不能在早餐时间测', () => {
    const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m).getTime()
    const set = { ...base, kind: 'meal' as const, tests: [basalTest()], breakfastSet: true }
    expect(startBlocks({ ...set, now: at(9) })).toEqual([{ code: 'breakfast', until: at(11) }])
    expect(startBlocks({ ...set, now: at(10, 59) })).toEqual([{ code: 'breakfast', until: at(11) }])
    expect(startBlocks({ ...set, now: at(11) })).toEqual([])
    expect(startBlocks({ ...set, now: at(9), breakfastSet: false })).toEqual([])
    expect(startBlocks({ ...set, kind: 'correction', now: at(9) })).toEqual([])
    expect(startBlocks({ ...set, kind: 'basal', now: at(9) })).toEqual([{ code: 'notAfternoon', until: at(11) }])
  })
  it('常规胰岛素打完 30 分钟才吃，按吃饭时间算早餐', () => {
    const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m).getTime()
    const set = { ...base, kind: 'meal' as const, insulinId: 'regular' as const, breakfastSet: true,
      tests: [basalTest()] }
    expect(startBlocks({ ...set, now: at(10, 29) })).toEqual([{ code: 'breakfast', until: at(10, 30) }])
    expect(startBlocks({ ...set, now: at(10, 30) })).toEqual([])
  })

  describe('第 1 步放在下午', () => {
    it('11:00 以前不能开始', () => {
      expect(startBlocks({ ...base, now: clock(5, 10, 59) })).toEqual([{ code: 'notAfternoon', until: clock(5, 11) }])
      expect(startBlocks({ ...base, now: clock(5, 11) })).toEqual([])
      expect(startBlocks({ ...base, now: clock(5, 4, 59) }).map(b => b.code)).toEqual(['overnight', 'notAfternoon'])
    })
    it('测出过早上会升，或者已经启用，要等那段时间过了', () => {
      const rose = { ...base, tests: [fasting(clock(3, 8, 5), RISE)] }
      expect(startBlocks({ ...rose, now: clock(5, 10) })).toEqual([{ code: 'notAfternoon', until: clock(5, 12, 5) }])
      expect(startBlocks({ ...rose, now: clock(5, 12, 1) })).toEqual([{ code: 'notAfternoon', until: clock(5, 12, 5) }])
      expect(startBlocks({ ...rose, now: clock(5, 12, 5) })).toEqual([])
      expect(startBlocks({ ...base, dawn: DAWN, now: clock(5, 11, 59) })).toEqual([{ code: 'notAfternoon', until: clock(5, 12) }])
      // 12:00 以前就升完的，仍然是 11:00
      const early = { ...base, tests: [fasting(clock(3, 5), RISE)] }
      expect(startBlocks({ ...early, now: clock(5, 10) })).toEqual([{ code: 'notAfternoon', until: clock(5, 11) }])
      for (const values of [STEADY, UNCLEAR]) {
        expect(startBlocks({ ...base, tests: [fasting(clock(3, 8, 5), values)], now: clock(5, 11) })).toEqual([])
      }
    })
    it('早上测过的当天不能再测，免得空腹太久', () => {
      const today = fasting(clock(5, 6), STEADY)
      const until = clock(6, 11)
      expect(startBlocks({ ...base, tests: [today], now: clock(5, 13) })).toEqual([{ code: 'fastedToday', until }])
      expect(startBlocks({ ...base, tests: [today], now: clock(5, 19) })).toEqual([{ code: 'fastedToday', until }])
      expect(startBlocks({ ...base, tests: [today], now: clock(6, 11) })).toEqual([])
      expect(startBlocks({ ...base, tests: [fasting(clock(4, 6), STEADY)], now: clock(5, 13) })).toEqual([])
      expect(startBlocks({ ...base, tests: [{ ...today, status: 'void', voidReason: 'cancelled' }], now: clock(5, 13) })).toEqual([])
      // 只管第 1 步
      for (const kind of ['meal', 'correction'] as const) {
        expect(startBlocks({ ...base, kind, tests: [today], now: clock(5, 13) })).toEqual([])
      }
    })
  })

  describe('第 2 步在 5:00–9:59 开始', () => {
    const dawn = { ...base, kind: 'dawn' as const }
    it('不在这段时间，下一个 5:00 再来；不写跨夜，也不要求第 1 步通过', () => {
      expect(startBlocks({ ...dawn, now: clock(5, 4, 59) })).toEqual([{ code: 'dawnHours', until: clock(5, 5) }])
      expect(startBlocks({ ...dawn, now: clock(5, 5) })).toEqual([])
      expect(startBlocks({ ...dawn, now: clock(5, 9, 59) })).toEqual([])
      expect(startBlocks({ ...dawn, now: clock(5, 10) })).toEqual([{ code: 'dawnHours', until: clock(6, 5) }])
      expect(startBlocks({ ...dawn, now: clock(5, 23) })).toEqual([{ code: 'dawnHours', until: clock(6, 5) }])
      expect(startBlocks({ ...dawn, now: clock(5, 8), tests: [step1(clock(4, 13), false)] })).toEqual([])
    })
    it('已经启用、测出过会升的，也能再测；别的开始条件和第 1 步一样', () => {
      expect(startBlocks({ ...dawn, now: clock(5, 8), dawn: DAWN, breakfastSet: true, tests: [fasting(clock(4, 8), RISE)] })).toEqual([])
      expect(startBlocks({
        ...dawn, now: clock(5, 8), basalOff: true,
        doses: [{ time: clock(5, 6), insulinId: 'aspart', units: 3 }], meals: [{ time: clock(5, 6), carbs: 20, absorptionMin: 60 }],
        exercises: [{ time: clock(4, 21), kind: 'walk', durationMin: 60 }], bg: [{ time: clock(4, 22), value: 3.5 }],
      }).map(b => b.code)).toEqual(['basalOff', 'bolusActive', 'mealRecent', 'exerciseRecent', 'lowRecent'])
    })
    it('5:00–9:59 都算，秒数不影响', () => {
      const times = [clock(5, 4, 59) + 59_999, clock(5, 5), clock(5, 9, 59) + 59_999, clock(5, 10)]
      expect(times.map(inDawnHours)).toEqual([false, true, true, false])
    })
    it('一天只测一个早上：当天做完、偏低停过、有干扰的都不能再测，取消的可以', () => {
      const first = fasting(clock(5, 5), RISE), now = clock(5, 9, 30)
      const fasted = { code: 'fastedToday', until: clock(6, 5) }
      expect(startBlocks({ ...dawn, now, tests: [first] })).toEqual([fasted])
      expect(startBlocks({ ...dawn, now, tests: [{ ...first, status: 'void', voidReason: 'interfered' }] })).toEqual([fasted])
      expect(startBlocks({ ...dawn, now, tests: [{ ...first, ...LOW, finishedAt: clock(5, 7) }] }))
        .toEqual([fasted, { code: 'lowRecent', until: clock(6, 7) }])
      expect(startBlocks({ ...dawn, now, tests: [{ ...first, status: 'void', voidReason: 'cancelled' }] })).toEqual([])
      expect(startBlocks({ ...dawn, now: clock(6, 5), tests: [first] })).toEqual([])
      expect(startBlocks({ ...dawn, now, tests: [step1(clock(5, 5))] })).toEqual([]) // 以前上午测的第 1 步不是这一种
    })
  })

  describe('这 5 天的长效要和设置里的一样', () => {
    const shot = (time: number, over = {}) => ({ time, insulinId: 'glargineU300' as const, units: 7, ...over })
    const starts = [{ kind: 'basal' as const, now: NOW }, { kind: 'dawn' as const, now: clock(5, 9, 30) }]
    const run = (doses: ReturnType<typeof shot>[], over = {}) =>
      starts.map(s => startBlocks({ ...base, ...s, habit: DAWN_HABIT, doses, ...over }).map(b => b.code))
    const ok = [[], []], changed = [['basalChanged'], ['basalChanged']]

    it('没有记录，或者都对得上，可以开始', () => {
      expect(run([])).toEqual(ok)
      expect(run([0, 1, 2, 3, 4, 5].map(d => shot(clock(d, 8, d * 10))))).toEqual(ok)
    })
    it.each([
      ['单位不一样', [shot(clock(2, 8), { units: 8 })]],
      ['差了 90 分钟', [shot(clock(2, 9, 30))]],
      ['换了种类', [shot(clock(2, 8), { insulinId: 'glargineU100' })]],
      ['同一个时间记了两针', [shot(clock(2, 7, 50)), shot(clock(2, 8, 10))]],
      ['今天刚打的那针不一样', [shot(clock(5, 8), { units: 8 })]],
    ])('%s，不能开始', (_, doses) => { expect(run(doses)).toEqual(changed) })
    it('从 5 天前的 0 点算起，更早的不管；现在以后的也不管', () => {
      expect(run([shot(clock(0, 8), { units: 8 })])).toEqual(changed) // 12-31
      expect(run([shot(clock(-1, 23, 59), { units: 8 })])).toEqual(ok) // 12-30
      expect(run([shot(clock(5, 13), { units: 8 })])).toEqual(ok)
    })
    it('短效不算；没传长效习惯时不检查；第 3、4 步不检查', () => {
      expect(run([shot(clock(2, 9, 30), { insulinId: 'aspart' })])).toEqual(ok)
      expect(run([shot(clock(2, 8), { units: 8 })], { habit: undefined })).toEqual(ok)
      for (const kind of ['meal', 'correction'] as const) {
        expect(startBlocks({ ...base, kind, habit: DAWN_HABIT, doses: [shot(clock(2, 8), { units: 8 })], tests: [step1(clock(4, 13))] })).toEqual([])
      }
    })
  })

  it('补记早上时，长效要一直对到那天结束', () => {
    const shot = (time: number, units = 7) => ({ time, insulinId: 'glargineU300' as const, units })
    const run = (doses: ReturnType<typeof shot>[], until?: number) => steadyBasal(doses, DAWN_HABIT, INSULINS, clock(5, 7, 30), until)
    expect(run([shot(clock(5, 8), 8)])).toBe(true) // 开始时还没打
    expect(run([shot(clock(5, 8), 8)], clock(5, 23, 59))).toBe(false)
    expect(run([shot(clock(5, 8)), shot(clock(6, 8), 8)], clock(5, 23, 59))).toBe(true) // 第二天的不管
    expect(run([shot(clock(0, 8), 8)], clock(5, 23, 59))).toBe(false) // 往前还是从开始那天算 5 天
    expect(run([shot(clock(-1, 8), 8)], clock(5, 23, 59))).toBe(true)
  })

  describe('早上那一步期间的长效', () => {
    const start = clock(5, 7, 30), TODAY = '2026-01-05'
    const shot = (time: number, units = 7) => ({ time, insulinId: 'glargineU300' as const, units })
    const run = (doses: ReturnType<typeof shot>[], dismissedOn?: string, startedAt = start) =>
      dawnBasalIssue({ startedAt, dueAt: startedAt + 4 * HOUR, doses, habit: DAWN_HABIT, catalog: INSULINS, dismissedOn })
    it('没记过、按时打了，都没问题', () => {
      expect(run([])).toBeNull()
      expect(run([shot(clock(5, 8, 20)), shot(clock(4, 8))])).toBeNull()
    })
    it('开始以后打的不一样，也算变过；看到那天结束，第二天的不管', () => {
      expect(run([shot(clock(5, 8), 5)])).toBe('basalChanged')
      expect(run([shot(clock(5, 9, 30))])).toBe('basalChanged')
      expect(run([shot(clock(5, 23, 59), 5)])).toBe('basalChanged')
      expect(run([shot(clock(6, 0), 5)])).toBeNull()
    })
    it('那天点过「还没打」又没记，算漏打；后来记成按时打的不算', () => {
      expect(run([], TODAY)).toBe('basalOff')
      expect(run([], TODAY, clock(5, 5))).toBe('basalOff') // 测完时还不到 10:00
      expect(run([shot(clock(5, 8, 40))], TODAY)).toBeNull()
      expect(run([{ ...shot(clock(5, 8)), insulinId: 'aspart' as never }], TODAY)).toBe('basalOff') // 短效不能顶替
      expect(run([], '2026-01-03')).toBeNull()
    })
    it('前一天点过「还没打」、那针一直没记，也算漏打', () => {
      expect(run([], '2026-01-04')).toBe('basalOff')
      expect(run([shot(clock(5, 8))], '2026-01-04')).toBe('basalOff') // 当天这针不能顶替前一天的
      expect(run([shot(clock(4, 8, 30)), shot(clock(5, 8))], '2026-01-04')).toBeNull()
      const evening = { ...DAWN_HABIT, times: ['21:00'] }
      const issue = (doses: ReturnType<typeof shot>[]) =>
        dawnBasalIssue({ startedAt: start, dueAt: start + 4 * HOUR, doses, habit: evening, catalog: INSULINS, dismissedOn: '2026-01-04' })
      expect(issue([])).toBe('basalOff')
      expect(issue([shot(clock(4, 21, 10))])).toBeNull()
      expect(issue([shot(clock(4, 23, 30))])).toBe('basalChanged') // 打了，但不是平时的时间
    })
    it('测完以后才到时间的长效，不算漏打', () => {
      const habit = { ...DAWN_HABIT, times: ['12:00'] }
      const issue = (startedAt: number) =>
        dawnBasalIssue({ startedAt, dueAt: startedAt + 4 * HOUR, doses: [], habit, catalog: INSULINS, dismissedOn: TODAY })
      expect(issue(clock(5, 7, 59))).toBeNull()
      expect(issue(clock(5, 8))).toBe('basalOff')
    })
  })

  describe('第 3、4 步避开早上会升的时段', () => {
    const passed = step1(clock(4, 13))
    const codes = (now: number, over: Partial<Parameters<typeof startBlocks>[0]>) =>
      (['meal', 'correction'] as const).map(kind => startBlocks({ ...base, kind, now, tests: [passed], ...over }))
    const both = (until: number) => [[{ code: 'dawnWindow', until }], [{ code: 'dawnWindow', until }]]

    it('测出过会升，或者已经启用：从开始到结束碰到那段时间就不行', () => {
      for (const over of [{ dawn: DAWN }, { tests: [passed, fasting(clock(3, 8), RISE)] }]) {
        expect(codes(clock(5, 5), over)).toEqual(both(clock(5, 12))) // 测到一半会进入时段
        expect(codes(clock(5, 9), over)).toEqual(both(clock(5, 12)))
        expect(codes(clock(5, 11, 59), over)).toEqual(both(clock(5, 12)))
        expect(codes(clock(5, 12), over)).toEqual([[], []])
      }
      expect(codes(clock(5, 12), { tests: [passed, fasting(clock(3, 8, 5), RISE)] })).toEqual(both(clock(5, 12, 5)))
    })
    it('测过早上、没有升的，早上能开始', () => {
      for (const values of [STEADY, UNCLEAR]) {
        expect(codes(clock(5, 9), { tests: [passed, fasting(clock(3, 8), values)] })).toEqual([[], []])
      }
      expect(codes(clock(5, 9), { tests: [step1(clock(3, 8))] })).toEqual([[], []]) // 以前上午测的第 1 步通过了，也说明没升
    })
    it('没测过早上会不会升：上午都不行，11:00 起可以', () => {
      const unknown: CalibTest[][] = [
        [], [passed], [passed, fasting(NOW - 15 * DAY, RISE)], [passed, fasting(NOW - 15 * DAY, STEADY)],
        [step1(clock(3, 8), false)], // 以前上午测的升了
        [fasting(clock(3, 8), STEADY, { status: 'void', voidReason: 'interfered' })],
        [fasting(clock(3, 8), STEADY, { status: 'running' })],
      ]
      for (const tests of unknown) {
        expect(codes(clock(5, 5), { tests })).toEqual(both(clock(5, 11)))
        expect(codes(clock(5, 10, 59), { tests })).toEqual(both(clock(5, 11)))
        expect(codes(clock(5, 11), { tests })).toEqual([[], []])
      }
    })
    it('早餐系数还没清掉时，两个原因都写', () => {
      expect(startBlocks({ ...base, kind: 'meal', now: clock(5, 9), tests: [passed, fasting(clock(3, 8), RISE)], breakfastSet: true }))
        .toEqual([{ code: 'breakfast', until: clock(5, 11) }, { code: 'dawnWindow', until: clock(5, 12) }])
    })
  })
})

describe('第 1 步过没过', () => {
  const NOON = clock(5, 21)
  const status = (tests: CalibTest[]) => calibrate({ tests, now: NOON, insulinId: 'aspart', current: params, versions: [] }).basal
  const pm = (day: number, ok = true) => step1(clock(day, 12), ok), am = (day: number, ok = true) => step1(clock(day, 8), ok)

  it.each<[string, CalibTest[], ReturnType<typeof status>]>([
    ['什么都没测', [], 'none'],
    ['下午通过', [pm(1)], 'pass'],
    ['下午没过', [pm(1, false)], 'fail'],
    ['11:00 开始算下午', [step1(clock(1, 11), false)], 'fail'],
    ['下午没过，之后早上测出稳', [pm(1, false), fasting(clock(2, 8), STEADY)], 'fail'],
    ['下午没过，之后下午通过', [pm(1, false), pm(2)], 'pass'],
    ['下午通过，之后下午没过', [pm(1), pm(2, false)], 'fail'],
    ['下午中途偏低停了，算没过', [pm(1), step1(clock(2, 12), true, LOW)], 'fail'],
    ['下午取消的不算', [pm(1), step1(clock(2, 12), false, { status: 'void', voidReason: 'cancelled' })], 'pass'],
    ['早上在降，没有下午的', [fasting(clock(2, 8), FALLING)], 'fail'],
    ['早上在降，之前下午通过过', [pm(1), fasting(clock(2, 8), FALLING)], 'fail'],
    ['早上在降，之后下午通过', [fasting(clock(2, 8), FALLING), pm(3)], 'pass'],
    ['早上在降，之后下午没过', [fasting(clock(2, 8), FALLING), pm(3, false)], 'fail'],
    ['早上在降，之后早上又测出稳', [fasting(clock(2, 8), FALLING), fasting(clock(3, 8), STEADY)], 'fail'],
    ['早上在降，下午通过，之后早上又在降', [fasting(clock(1, 8), FALLING), pm(2), fasting(clock(3, 8), FALLING)], 'fail'],
    ['早上中途偏低停了，和在降一样', [pm(1), fasting(clock(2, 8), [6], LOW)], 'fail'],
    ['早上偏低停过，之后下午通过', [fasting(clock(2, 8), [6], LOW), pm(3)], 'pass'],
    ['早上取消的不算', [pm(1), fasting(clock(2, 8), FALLING, { status: 'void', voidReason: 'cancelled' })], 'pass'],
    ['只有早上稳', [fasting(clock(2, 8), STEADY)], 'pass'],
    ['只有早上会升', [fasting(clock(2, 8), RISE)], 'none'],
    ['早上先稳，后来会升', [fasting(clock(2, 8), STEADY), fasting(clock(3, 8), RISE)], 'none'],
    ['早上会升不影响下午通过', [pm(1), fasting(clock(2, 8), RISE)], 'pass'],
    ['以前上午测的通过', [am(1)], 'pass'],
    ['以前上午测的通过，后来早上会升', [am(1), fasting(clock(2, 8), RISE)], 'pass'],
    ['以前上午测的没过', [am(1, false)], 'retest'],
    ['以前上午测的，看最近一次', [am(1), am(2, false)], 'retest'],
    ['以前上午测的只升不降，正好降 1.1 也不算在降', [step1(clock(1, 8), false, { minBg: 6.9 })], 'retest'],
    ['以前上午测的在降，和早上在降一样', [am(1), step1(clock(2, 8), true, { minBg: 6.8 })], 'fail'],
    ['以前上午测的又降又升，也算在降', [step1(clock(1, 8), false, { minBg: 6.8 })], 'fail'],
    ['以前上午测的在降，后来早上稳', [step1(clock(1, 8), true, { minBg: 6.8 }), fasting(clock(2, 8), STEADY)], 'fail'],
    ['以前上午测的在降，之前下午通过过', [pm(1), step1(clock(2, 8), true, { minBg: 6.8 })], 'fail'],
    ['以前上午测的在降，之后下午通过', [step1(clock(1, 8), true, { minBg: 6.8 }), pm(2)], 'pass'],
    ['以前上午测的偏低停了', [am(1), step1(clock(2, 8), true, LOW)], 'fail'],
    ['以前上午测的偏低停过，之后下午通过', [step1(clock(1, 8), true, LOW), pm(2)], 'pass'],
    ['以前上午取消的，降过也不算', [am(1), step1(clock(2, 8), true, { minBg: 6, status: 'void', voidReason: 'cancelled' })], 'pass'],
    ['以前上午测的没过，后来早上稳', [am(1, false), fasting(clock(2, 8), STEADY)], 'pass'],
    ['以前上午测的没过，后来下午通过', [am(1, false), pm(2)], 'pass'],
    ['14 天以前的不算', [step1(clock(-10, 12)), fasting(clock(-10, 8), FALLING)], 'none'],
  ])('%s', (_, tests, want) => {
    expect(status(tests)).toBe(want)
    expect(status([...tests].reverse())).toBe(want)
    // 没通过才挡住第 3、4 步，也不给建议；没测过的不挡
    const now = clock(5, 14), rest = [corrTest(9, { startedAt: clock(4, 13), dueAt: clock(4, 18) }), corrTest(9, { startedAt: clock(3, 14), dueAt: clock(3, 19) })]
    const blocks = startBlocks({
      kind: 'correction', now, insulinId: 'aspart', catalog: INSULINS, doses: [], meals: [], exercises: [], bg: [], tests, hypo: 3.9, basalOff: false,
    })
    expect(blocks.some(b => b.code === 'basalFailed')).toBe(want === 'fail')
    expect(calibrate({ tests: [...tests, ...rest], now: NOON, insulinId: 'aspart', current: params, versions: [] }).proposal !== undefined)
      .toBe(want !== 'fail')
  })
  it('长效和早上的测试不看短效种类', () => {
    const tests = [step1(clock(1, 12), true, { insulinId: 'regular' }), fasting(clock(2, 8), FALLING, { insulinId: 'regular' })]
    expect(recentTests(tests, NOON, 'aspart')).toEqual(tests)
    expect(status(tests)).toBe('fail')
  })
  it.each<[string, CalibTest[], boolean]>([
    ['什么都没测', [], false],
    ['下午偏低停了', [pm(1), step1(clock(2, 12), true, LOW)], true],
    ['下午偏低停了，早上又测过', [step1(clock(1, 12), true, LOW), fasting(clock(2, 8), STEADY), am(3)], true],
    ['下午偏低停过，之后下午又测过', [step1(clock(1, 12), true, LOW), pm(2, false)], false],
    ['下午偏低停过，之后的取消了', [step1(clock(1, 12), true, LOW), step1(clock(2, 12), true, { status: 'void', voidReason: 'cancelled' })], true],
    ['以前上午测的偏低停了', [pm(1), step1(clock(2, 8), true, LOW)], true],
    ['第 2 步偏低停的不算', [fasting(clock(2, 8), [6], LOW)], false],
    ['只是没通过、取消了', [pm(1, false), step1(clock(2, 12), true, { status: 'void', voidReason: 'cancelled' })], false],
  ])('是不是因为在这一步偏低停过：%s', (_, tests, want) => {
    expect(basalStoppedLow(tests)).toBe(want)
    if (want) expect(status(tests)).toBe('fail')
  })
})

describe('afternoonBasal', () => {
  const run = (tests: CalibTest[]) => afternoonBasal(tests, clock(5, 21), DAWN_HABIT)
  const other = { basal: { ...DAWN_HABIT, unitsPerDose: 8 } }
  it('只认 11:00 以后开始、长效习惯和现在一样的，看最近一次', () => {
    expect(run([])).toBe('none')
    expect(run([step1(clock(1, 11))])).toBe('pass')
    expect(run([step1(clock(1, 10, 59))])).toBe('none')
    expect(run([step1(clock(1, 12)), step1(clock(2, 12), false)])).toBe('fail')
    expect(run([step1(clock(2, 12)), step1(clock(1, 12), false)])).toBe('pass')
    expect(run([step1(clock(1, 12)), step1(clock(2, 12), false, other)])).toBe('pass')
    expect(run([step1(clock(1, 12), true, other)])).toBe('none')
    expect(run([step1(clock(1, 12), true, { basal: undefined })])).toBe('none')
    expect(run([step1(clock(-10, 12))])).toBe('none')
  })
  it('中途偏低停的算没过；取消、有干扰、早上测的都不算', () => {
    expect(run([step1(clock(1, 12)), step1(clock(2, 12), true, LOW)])).toBe('fail')
    for (const voidReason of ['cancelled', 'interfered'] as const) {
      expect(run([step1(clock(1, 12)), step1(clock(2, 12), false, { status: 'void', voidReason })])).toBe('pass')
    }
    expect(run([fasting(clock(2, 8), STEADY)])).toBe('none')
    expect(run([step1(clock(1, 12)), fasting(clock(2, 8), FALLING)])).toBe('pass')
  })
})

describe('bgBlock', () => {
  it('早上从安全下限 + 0.5 到 10.0；平稳、缓慢向上都可以', () => {
    expect(startRange('dawn', T)).toEqual({ min: 5.5, max: 10 })
    expect(bgBlock('dawn', 5.4, 'flat', T)).toBe('tooLow')
    expect(bgBlock('dawn', 5.5, 'flat', T)).toBeNull()
    expect(bgBlock('dawn', 5.5, 'up', T)).toBeNull()
    expect(bgBlock('dawn', 10, 'up', T)).toBeNull()
    expect(bgBlock('dawn', 10.1, 'flat', T)).toBe('tooHigh')
    for (const t of ['upFast', 'down', 'downFast'] as const) expect(bgBlock('dawn', 8, t, T)).toBe('notFlat')
  })
  it('basal and meal start between safeLow + 1.5 and 10.0', () => {
    for (const kind of ['basal', 'meal'] as const) {
      expect(bgBlock(kind, 6.4, 'flat', T)).toBe('tooLow')
      expect(bgBlock(kind, 6.5, 'flat', T)).toBeNull()
      expect(bgBlock(kind, 10, 'flat', T)).toBeNull()
      expect(bgBlock(kind, 10.1, 'flat', T)).toBe('tooHigh')
    }
    expect(bgBlock('basal', 7, 'flat', { ...T, safeLow: 6 })).toBe('tooLow')
  })
  it('correction starts between 11.0 and 16.0', () => {
    expect(bgBlock('correction', 10.9, 'flat', T)).toBe('tooLow')
    expect(bgBlock('correction', 11, 'flat', T)).toBeNull()
    expect(bgBlock('correction', 16, 'flat', T)).toBeNull()
    expect(bgBlock('correction', 16.1, 'flat', T)).toBe('tooHigh')
  })
  it('only a flat trend is accepted', () => {
    for (const t of ['up', 'upFast', 'down', 'downFast'] as const) expect(bgBlock('basal', 8, t, T)).toBe('notFlat')
  })
})

describe('unitOptions', () => {
  const base = (bg: number, p = params): PredictInput =>
    ({ now: NOW, bg, trend: 'flat', params: p, catalog: INSULINS, doses: [], meals: [] })
  const common = { insulinId: 'aspart' as const, penStep: 1 as const, maxBolus: 15, safeLow: 5 }
  const meal = { time: NOW, carbs: 50, absorptionMin: 180 }

  it('correction: 1–2 units, never one that could go under the safe low if the real ISF were 1.5× as big', () => {
    expect(unitOptions({ ...common, kind: 'correction', base: base(13) })).toEqual([1, 2])
    expect(unitOptions({ ...common, kind: 'correction', base: base(12.4) })).toEqual([1]) // 12.4 − 2 × 3.75 = 4.9
    expect(unitOptions({ ...common, kind: 'correction', base: base(13), penStep: 0.5 })).toEqual([1, 1.5, 2])
    expect(unitOptions({ ...common, kind: 'correction', base: base(13), maxBolus: 1 })).toEqual([1])
  })
  it('correction: very sensitive users get 0.5 with a half-unit pen, otherwise nothing', () => {
    const p = { icr: 20, isf: 6 } // 1 unit could drop 9
    expect(unitOptions({ ...common, kind: 'correction', base: base(12, p), penStep: 0.5 })).toEqual([0.5])
    expect(unitOptions({ ...common, kind: 'correction', base: base(12, p) })).toEqual([])
  })
  it('meal: around carbs ÷ ICR, never more, and lower when the start leaves little room', () => {
    expect(unitOptions({ ...common, kind: 'meal', base: base(10), meal })).toEqual([3, 4])
    expect(unitOptions({ ...common, kind: 'meal', base: base(9), meal })).toEqual([3]) // 4 could end at 4.0
    expect(unitOptions({ ...common, kind: 'meal', base: base(10), meal, maxBolus: 3 })).toEqual([3])
    expect(unitOptions({ ...common, kind: 'meal', base: base(10, { icr: 5, isf: 1 }), meal })).toEqual([8, 9, 10])
  })
  it('meal: nothing when only far too small a dose would be safe', () => {
    expect(unitOptions({ ...common, kind: 'meal', base: base(6.5, { icr: 12.5, isf: 5 }), meal: { ...meal, carbs: 45 } })).toEqual([])
  })
  it('meal: a big ICR still offers the one whole step below carbs ÷ ICR', () => {
    expect(unitOptions({ ...common, kind: 'meal', base: base(9, { icr: 28, isf: 5 }), meal })).toEqual([1])
    expect(unitOptions({ ...common, kind: 'meal', base: base(9, { icr: 50, isf: 5 }), meal: { ...meal, carbs: 30 } })).toEqual([])
  })
  it('meal: the breakfast ratio gets the same margin as the other two', () => {
    const at = new Date(2026, 0, 5, 8, 0).getTime()
    const options = (p: PredictInput['params']) => [6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10].map(bg =>
      unitOptions({ ...common, kind: 'meal', base: { ...base(bg, p), now: at }, meal: { ...meal, time: at } }))
    const without = options(params)
    expect(options({ ...params, icrBreakfast: params.icr })).toEqual(without)
    // 早餐系数更小：同样的碳水升得更多，偏低的起点也能给更多档
    expect(options({ ...params, icrBreakfast: 6 })).not.toEqual(without)
  })
  it('every offered dose stays at or above the safe low under the pessimistic parameters', () => {
    for (let bg = 6.5; bg <= 10; bg += 0.5) for (const icr of [6, 10, 15, 25]) for (const isf of [1.5, 2.5, 4]) {
      for (const u of unitOptions({ ...common, kind: 'meal', base: base(bg, { icr, isf }), meal, penStep: 0.5 })) {
        const worst = predict({ ...base(bg, { icr: icr * CALIB.margin, isf: isf * CALIB.margin }), doses: [{ time: NOW, insulinId: 'aspart', units: u }], meals: [meal] })
        expect(worst.min.bg).toBeGreaterThanOrEqual(5)
      }
    }
    for (let bg = 11; bg <= 16; bg += 0.5) for (const isf of [1.5, 2.5, 4, 6]) {
      for (const u of unitOptions({ ...common, kind: 'correction', base: base(bg, { icr: 10, isf }), penStep: 0.5 })) {
        expect(bg - u * isf * CALIB.margin).toBeGreaterThanOrEqual(5 - 1e-9)
      }
    }
  })
})

describe('interference', () => {
  const none = { doses: [], meals: [], exercises: [] }
  const t = { startedAt: NOW, dueAt: NOW + 5 * HOUR }
  it('another short dose, meal or exercise during the test', () => {
    expect(interference(t, none, INSULINS)).toBeNull()
    expect(interference(t, { ...none, doses: [{ time: NOW + HOUR, insulinId: 'aspart', units: 1 }] }, INSULINS)).toBe('dose')
    expect(interference(t, { ...none, meals: [{ time: NOW + HOUR, carbs: 15, absorptionMin: 60 }] }, INSULINS)).toBe('meal')
    expect(interference(t, { ...none, exercises: [{ time: NOW + HOUR, kind: 'walk', durationMin: 30 }] }, INSULINS)).toBe('exercise')
    expect(interference(t, { ...none, exercises: [{ time: NOW - 20 * MIN, kind: 'walk', durationMin: 30 }] }, INSULINS)).toBe('exercise')
  })
  it('basal doses, zero-carb rows and anything in the last 15 minutes do not matter', () => {
    expect(interference(t, { ...none, doses: [{ time: NOW + HOUR, insulinId: 'glargineU300', units: 20 }] }, INSULINS)).toBeNull()
    expect(interference(t, { ...none, meals: [{ time: NOW + HOUR, carbs: 0, absorptionMin: 60 }] }, INSULINS)).toBeNull()
    expect(interference(t, { ...none, meals: [{ time: t.dueAt - 15 * MIN, carbs: 40, absorptionMin: 180 }] }, INSULINS)).toBeNull()
  })
})

describe('basalVerdict', () => {
  it('passes when neither extreme is more than 1.1 from the start', () => {
    expect(basalVerdict(basalTest({ minBg: 6.9, maxBg: 9.1 }))).toBe('pass')
    expect(basalVerdict(basalTest({ minBg: 6.8, maxBg: 8 }))).toBe('fail')
    expect(basalVerdict(basalTest({ minBg: 8, maxBg: 9.2 }))).toBe('fail')
  })
})

describe('per-test values', () => {
  it('ISF = drop ÷ units; ICR = carbs ÷ (units + change ÷ ISF)', () => {
    expect(isfFrom(corrTest(8))).toBeCloseTo(2.5)
    expect(icrFrom(mealTest(8), 2.5)).toBeCloseTo(12.5)
    expect(icrFrom(mealTest(10.5), 2.5)).toBeCloseTo(10)
    expect(icrFrom(mealTest(5.5), 2.5)).toBeCloseTo(50 / 3)
  })
  it('results that make no sense give no value', () => {
    expect(isfFrom(corrTest(13))).toBeUndefined()      // did not drop
    expect(isfFrom(corrTest(12.5))).toBeUndefined()    // 0.25, under the 0.5 bound
    expect(icrFrom(mealTest(1.5), 1.5)).toBeUndefined() // more drop than the dose explains
  })
  it('the formulas invert predict(): the model run with the computed values ends at the measured glucose', () => {
    const isf = isfFrom(corrTest(7.4))!
    const icr = icrFrom(mealTest(9.7), isf)!
    const base = { now: NOW, trend: 'flat' as const, params: { icr, isf }, catalog: INSULINS }
    const dose = (units: number) => [{ time: NOW, insulinId: 'aspart' as const, units }]
    expect(predict({ ...base, bg: 13, doses: dose(2), meals: [] }).eventual).toBeCloseTo(7.4)
    expect(predict({ ...base, bg: 8, doses: dose(4), meals: [{ time: NOW, carbs: 50, absorptionMin: 180 }] }).eventual).toBeCloseTo(9.7)
  })
})

describe('cautiousParams', () => {
  const run = (tests: CalibTest[]) => cautiousParams({ tests, now: NOW, insulinId: 'aspart', current: params, safeLow: 5 })
  it('keeps the breakfast ratio as it is', () => {
    const current = { ...params, icrBreakfast: 9 }
    expect(cautiousParams({ tests: [mealTest(5.5)], now: NOW, insulinId: 'aspart', current, safeLow: 5 }).icrBreakfast).toBe(9)
  })
  it('starts from the current values and only ever moves towards less insulin', () => {
    expect(run([])).toEqual(params)
    expect(run([corrTest(9.8), mealTest(10.5)])).toEqual(params) // measured 1.6 and 10: smaller, ignored
    expect(run([corrTest(6)]).isf).toBeCloseTo(3.5)
    expect(run([mealTest(5.5)]).icr).toBeCloseTo(50 / 3)
  })
  it('a low abort counts as having dropped to the safe low', () => {
    const low = { status: 'void' as const, voidReason: 'low' as const, endBg: undefined }
    expect(run([corrTest(0, low)]).isf).toBeCloseTo(4) // (13 − 5) ÷ 2
    expect(run([mealTest(0, low)]).icr).toBeCloseTo(50 / 2.8)
    expect(run([corrTest(0, { ...low, voidReason: 'cancelled' })])).toEqual(params)
  })
})

describe('summarize', () => {
  it('needs two results', () => {
    expect(summarize([])).toMatchObject({ status: 'more', count: 0 })
    expect(summarize([10])).toMatchObject({ status: 'more', count: 1 })
  })
  it('two within 20% are averaged, and the range is at least ±10%', () => {
    const s = summarize([10, 12])
    expect(s).toMatchObject({ status: 'ok', count: 2 })
    expect(s.value).toBeCloseTo(11)
    expect(s.low).toBeCloseTo(9.9)
    expect(s.high).toBeCloseTo(12.1)
  })
  it('two further apart need another; the third settles it or not', () => {
    expect(summarize([10, 13])).toMatchObject({ status: 'more', count: 2 })
    const s = summarize([10, 13, 12.6]) // 10 is more than 20% from the median 12.6
    expect(s.status).toBe('ok')
    expect(s.value).toBeCloseTo(12.8)
    expect(summarize([5, 10, 20])).toMatchObject({ status: 'more', count: 3 })
  })
  it('five that never agree give no number', () => {
    const s = summarize([4, 7, 10, 15, 22])
    expect(s).toEqual({ status: 'scattered', count: 5 })
  })
  it('two that happen to match among four are not enough', () => {
    expect(summarize([5, 10, 10.2, 20]).status).toBe('more')
  })
})

describe('calibrate', () => {
  const versions = [{ createdAt: NOW - 30 * DAY, icr: 12.5, isf: 2.5 }]
  const run = (tests: CalibTest[], over: Partial<Parameters<typeof calibrate>[0]> = {}) =>
    calibrate({ tests, now: NOW, insulinId: 'aspart', current: params, versions, ...over })

  it('nothing done yet', () => {
    const r = run([])
    expect(r.basal).toBe('none')
    expect(r.isf.count).toBe(0)
    expect(r.proposal).toBeUndefined()
  })
  it('both settled → proposal from the averages; ICR uses the measured ISF', () => {
    const r = run([basalTest(), corrTest(8.6), corrTest(8.6), mealTest(9.1), mealTest(9.1)])
    expect(r.isf.value).toBeCloseTo(2.2)
    expect(r.icr.value).toBeCloseTo(50 / 4.5)
    expect(r.proposal).toEqual({ icr: 11.1, isf: 2.2, limited: [], changed: true })
  })
  it('only the meal settled → ISF stays as it is', () => {
    const r = run([basalTest(), mealTest(9), mealTest(9)])
    expect(r.proposal).toEqual({ icr: 11.4, isf: 2.5, limited: [], changed: true })
  })
  it('towards more insulin at most 25%; towards less insulin the full measured value', () => {
    const more = run([basalTest(), corrTest(10.5), corrTest(10.5)]) // ISF 1.25
    expect(more.proposal).toEqual({ icr: 12.5, isf: 1.9, limited: ['isf'], changed: true })
    const less = run([basalTest(), corrTest(5.4), corrTest(5.4)]) // ISF 3.8
    expect(less.proposal).toEqual({ icr: 12.5, isf: 3.8, limited: [], changed: true })
  })
  it('小数取整后也不能突破本批原始系数的 25% 下限', () => {
    const before = { ...versions[0]!, isf: 2.7 }
    const r = run([basalTest(), corrTest(9), corrTest(8.9)], { current: before, versions: [before] })
    expect(r.isf.value).toBeCloseTo(2.025)
    expect(r.proposal).toMatchObject({ isf: 2.1, limited: ['isf'] })
  })
  it('saving and coming back with the same tests does not tighten again', () => {
    const tests = [basalTest(), corrTest(10.5), corrTest(10.5)]
    const saved = [{ createdAt: NOW - HOUR, icr: 12.5, isf: 1.9 }, ...versions]
    expect(run(tests, { current: { icr: 12.5, isf: 1.9 }, versions: saved }).proposal)
      .toEqual({ icr: 12.5, isf: 1.9, limited: ['isf'], changed: false })
  })
  describe('测试中途把系数调大过', () => {
    // 4 天前先做一次测试，3 天前调大，之后接着测
    const before = (t: CalibTest): CalibTest => ({ ...t, startedAt: NOW - 4 * DAY, dueAt: NOW - 4 * DAY + 5 * HOUR })
    const raised = (icr: number, isf: number) => ({ createdAt: NOW - 3 * DAY, icr, isf })
    const first = (icr: number, isf: number) => ({ createdAt: NOW - 30 * DAY, icr, isf })

    it('碳水系数：先做的是单独纠正，也不能一次改小超过 25%', () => {
      const r = run([basalTest(), before(corrTest(8)), mealTest(13.6), mealTest(13.6)],
        { current: { icr: 13, isf: 2.5 }, versions: [raised(13, 2.5), first(10, 2.5)] })
      expect(r.icr.value).toBeCloseTo(8, 1)
      expect(r.proposal).toEqual({ icr: 9.8, isf: 2.5, limited: ['icr'], changed: true })
    })
    it('敏感系数也一样', () => {
      const r = run([basalTest(), before(corrTest(10.5)), corrTest(10.5)],
        { current: { icr: 12.5, isf: 3 }, versions: [raised(12.5, 3), first(12.5, 2)] })
      expect(r.isf.value).toBeCloseTo(1.25)
      expect(r.proposal).toEqual({ icr: 12.5, isf: 2.3, limited: ['isf'], changed: true })
    })
    it('改小过一次后，同一批测试不能再改小', () => {
      const r = run([basalTest(), before(mealTest(13.6)), mealTest(13.6)], {
        current: { icr: 9.8, isf: 2.5 },
        versions: [{ createdAt: NOW - HOUR, icr: 9.8, isf: 2.5 }, raised(13, 2.5), first(10, 2.5)],
      })
      expect(r.proposal).toEqual({ icr: 9.8, isf: 2.5, limited: ['icr'], changed: false })
    })
    it('偏低中止后调大的，不能往回改小', () => {
      const low = before(mealTest(0, { status: 'void', voidReason: 'low', endBg: undefined }))
      const r = run([basalTest(), low, mealTest(10), mealTest(10)],
        { current: { icr: 13, isf: 2.5 }, versions: [raised(13, 2.5), first(10, 2.5)] })
      expect(r.icr.value).toBeLessThan(13)
      expect(r.proposal).toEqual({ icr: 13, isf: 2.5, limited: ['icr'], changed: false })
    })
    it('调大后又改回来的，只是不再改小，不会建议比现在还大的数', () => {
      const r = run([basalTest(), before(mealTest(9)), mealTest(9)], {
        current: params, versions: [{ createdAt: NOW - 2.5 * DAY, ...params }, raised(20, 2.5), first(12.5, 2.5)],
      })
      expect(r.icr.value).toBeCloseTo(11.4, 1)
      expect(r.proposal).toEqual({ icr: 12.5, isf: 2.5, limited: ['icr'], changed: false })
    })
    it('测试开始前就调大的不算', () => {
      const r = run([basalTest(), mealTest(13.6), mealTest(13.6)],
        { current: { icr: 10, isf: 2.5 }, versions: [{ createdAt: NOW - 3 * DAY, icr: 10, isf: 2.5 }, first(13, 2.5)] })
      expect(r.proposal).toMatchObject({ icr: 8, limited: [] })
    })
  })
  it('a test aborted for a low never leads to a smaller coefficient for that step', () => {
    const low = (kind: 'meal' | 'correction') => mealTest(0, { kind, status: 'void', voidReason: 'low', endBg: undefined })
    expect(run([basalTest(), low('meal'), mealTest(9.5), mealTest(9.5)]).proposal).toMatchObject({ icr: 12.5, limited: ['icr'], changed: false })
    expect(run([basalTest(), low('correction'), corrTest(9), corrTest(9)]).proposal).toMatchObject({ isf: 2.5, limited: ['isf'], changed: false })
    // the other step is untouched by it
    expect(run([basalTest(), low('correction'), mealTest(9), mealTest(9)]).proposal).toMatchObject({ icr: 11.4, limited: [] })
    // and a cautious result still goes through
    expect(run([basalTest(), low('meal'), mealTest(6), mealTest(6)]).proposal!.icr).toBeGreaterThan(12.5)
  })
  it('void, old, running and other-insulin tests do not count', () => {
    const r = run([
      basalTest(), corrTest(8), corrTest(8, { status: 'void', voidReason: 'interfered' }),
      corrTest(8, { startedAt: NOW - 15 * DAY }), corrTest(8, { insulinId: 'regular' }),
      corrTest(8, { status: 'running', endBg: undefined }),
    ])
    expect(r.isf.count).toBe(1)
  })
  it('a result that makes no sense is reported apart and does not count', () => {
    const r = run([basalTest(), corrTest(13.5), corrTest(8)])
    expect(r.isf.count).toBe(1)
    expect(r.unusable).toEqual({ meal: 0, correction: 1 })
  })
  it('没测过第 1 步，或者过了 14 天，照样给建议', () => {
    const r = run([corrTest(8.6), corrTest(8.6)])
    expect(r.basal).toBe('none')
    expect(r.proposal).toEqual({ icr: 12.5, isf: 2.2, limited: [], changed: true })
    expect(run([step1(NOW - 15 * DAY, false), mealTest(9), mealTest(9)]).proposal).toMatchObject({ icr: 11.4 })
  })
  it('no proposal while the newest basal check failed', () => {
    const r = run([basalTest(), mealTest(9), mealTest(9), basalTest({ startedAt: NOW - HOUR, maxBg: 11 })])
    expect(r.basal).toBe('fail')
    expect(r.proposal).toBeUndefined()
  })
  it('scattered results give no proposal', () => {
    const r = run([basalTest(), ...[12, 11, 9, 7, 3].map(e => corrTest(e))])
    expect(r.isf.status).toBe('scattered')
    expect(r.proposal).toBeUndefined()
  })

  describe('早餐时间的定量餐', () => {
    const eight = (daysAgo: number) => new Date(2026, 0, 5 - daysAgo, 8, 0).getTime()
    const morning = (endBg: number, daysAgo: number, over: Partial<CalibTest> = {}) =>
      mealTest(endBg, { startedAt: eight(daysAgo), dueAt: eight(daysAgo) + 5 * HOUR, finishedAt: eight(daysAgo) + 5 * HOUR, ...over })
    const set = { ...params, icrBreakfast: 9 }

    it('设了早餐系数时不算进全天系数，并报告跳过了几次', () => {
      const tests = [basalTest(), morning(9, 2), morning(9, 1), morning(9, 3, { status: 'void', voidReason: 'cancelled' })]
      const r = run(tests, { current: set })
      expect(r.skippedBreakfast).toBe(2)
      expect(r.icr.count).toBe(0)
      expect(r.unusable.meal).toBe(0)
      expect(r.proposal).toBeUndefined()
      const before = run(tests)
      expect(before.skippedBreakfast).toBe(0)
      expect(before.icr.count).toBe(2)
      expect(before.proposal).toMatchObject({ icr: 11.4 })
    })
    it('午饭的定量餐照常计入', () => {
      const r = run([basalTest(), morning(9, 3), mealTest(9), mealTest(9)], { current: set })
      expect(r.skippedBreakfast).toBe(1)
      expect(r.icr.count).toBe(2)
    })
    it('常规胰岛素 10:30 开始的那次，11:00 才吃，照常计入', () => {
      const start = (h: number, m: number) => {
        const startedAt = new Date(2026, 0, 3, h, m).getTime()
        return mealTest(9, { insulinId: 'regular', startedAt, dueAt: startedAt + 7 * HOUR })
      }
      expect(run([start(10, 29)], { current: set, insulinId: 'regular' }).skippedBreakfast).toBe(1)
      expect(run([start(10, 30)], { current: set, insulinId: 'regular' }).skippedBreakfast).toBe(0)
    })
    describe('改小 25% 的下限', () => {
      // 1 月 1 日 08:00 做了早餐那次；2 日存了新版本；3、4 日 12:00 测午饭
      const lunch = (endBg: number, daysAgo: number) =>
        mealTest(endBg, { startedAt: NOW - daysAgo * DAY, dueAt: NOW - daysAgo * DAY + 5 * HOUR })
      const version = (createdAt: number, icr: number, icrBreakfast?: number) => ({ createdAt, icr, isf: 2.5, icrBreakfast })
      const changedAt = NOW - 3 * DAY

      it('跳过的早餐测试不能放宽下限', () => {
        const current = { icr: 13, isf: 2.5, icrBreakfast: 10 }
        const r = run([basalTest(), morning(13.6, 4), lunch(13.6, 2), lunch(13.6, 1)],
          { current, versions: [version(changedAt, 13, 10), version(NOW - 30 * DAY, 10)] })
        expect(r.skippedBreakfast).toBe(1)
        expect(r.icr.value).toBeCloseTo(8, 1)
        expect(r.proposal).toMatchObject({ icr: 9.8, limited: ['icr'] })
      })
      it('取消了的早餐测试也不能放宽下限', () => {
        const current = { icr: 13, isf: 2.5, icrBreakfast: 10 }
        const cancelled = morning(13.6, 4, { status: 'void', voidReason: 'cancelled' })
        const r = run([basalTest(), cancelled, lunch(13.6, 2), lunch(13.6, 1)],
          { current, versions: [version(changedAt, 13, 10), version(NOW - 30 * DAY, 10)] })
        expect(r.skippedBreakfast).toBe(0)
        expect(r.proposal).toMatchObject({ icr: 9.8, limited: ['icr'] })
      })
      it('已经按早餐测试改小过的，不能再改小 25%', () => {
        const current = { icr: 10, isf: 2.5, icrBreakfast: 10 }
        const r = run([basalTest(), morning(14.45, 4), lunch(14.45, 2), lunch(14.45, 1)],
          { current, versions: [version(changedAt, 10, 10), version(NOW - 30 * DAY, 13)] })
        expect(r.icr.value).toBeCloseTo(7.6, 1)
        expect(r.proposal).toMatchObject({ icr: 9.8, limited: ['icr'] })
      })
      it('没设早餐系数时，早餐测试后调大过的，按调大后的算', () => {
        const r = run([basalTest(), morning(13.6, 4), lunch(13.6, 2), lunch(13.6, 1)],
          { current: { icr: 13, isf: 2.5 }, versions: [version(changedAt, 13), version(NOW - 30 * DAY, 10)] })
        expect(r.icr.value).toBeCloseTo(8, 1)
        expect(r.proposal).toMatchObject({ icr: 9.8, limited: ['icr'] })
      })
    })
    it('早餐时偏低中止的定量餐仍算警告', () => {
      const low = morning(0, 1, { status: 'void', voidReason: 'low', endBg: undefined })
      expect(cautiousParams({ tests: [low], now: NOW, insulinId: 'aspart', current: set, safeLow: 5 }).icr)
        .toBeCloseTo(50 / 2.8)
      const r = run([basalTest(), low, mealTest(9.5), mealTest(9.5)], { current: set })
      expect(r.skippedBreakfast).toBe(0)
      expect(r.proposal).toMatchObject({ icr: 12.5, limited: ['icr'], changed: false })
    })
  })

  describe('早上会升的时段', () => {
    const from = (startedAt: number) => ({ startedAt, dueAt: startedAt + 5 * HOUR, finishedAt: startedAt + 5 * HOUR })
    const rose = fasting(clock(1, 8), RISE)
    const set = { ...params, dawn: DAWN }

    it('在时段里测的不算进系数，并报告跳过了几次', () => {
      const tests = [basalTest(), mealTest(9, from(clock(2, 8))), mealTest(9, from(clock(3, 11))), corrTest(9, from(clock(4, 9)))]
      const before = run(tests)
      expect(before.skippedDawn).toEqual({ meal: 0, correction: 0 })
      expect([before.icr.count, before.isf.count]).toEqual([2, 1])
      for (const r of [run([...tests, rose]), run(tests, { current: set })]) {
        expect(r.skippedDawn).toEqual({ meal: 2, correction: 1 })
        expect([r.icr.count, r.isf.count]).toEqual([0, 0])
        expect(r.unusable).toEqual({ meal: 0, correction: 0 })
        expect(r.proposal).toBeUndefined()
      }
    })
    it('和开始条件用同一条线：测到一半进入时段的也跳过，时段一结束就开始的算', () => {
      const skipped = (startedAt: number) => {
        const { meal, correction } = run([mealTest(9, from(startedAt)), corrTest(9, from(startedAt))], { current: set }).skippedDawn
        expect(correction).toBe(meal)
        return meal
      }
      expect([clock(3, 3), clock(3, 3, 1), clock(3, 11, 59), clock(3, 12)].map(skipped)).toEqual([0, 1, 1, 0])
    })
    it('午饭的照常计入；取消的不报', () => {
      const r = run([basalTest(), rose, mealTest(9, from(clock(2, 8))), mealTest(9), mealTest(9),
        mealTest(9, { ...from(clock(3, 8)), status: 'void', voidReason: 'cancelled' })])
      expect(r.skippedDawn).toEqual({ meal: 1, correction: 0 })
      expect(r.icr.count).toBe(2)
      expect(r.proposal).toMatchObject({ icr: 11.4 })
    })
    it('测出会升的那次过了 14 天，之前跳过的不会又算进来', () => {
      // 1 日测出会升，3、4 日 8:00 各测一顿，9 日下午第 1 步通过
      const tests = [rose, mealTest(8, { ...from(clock(3, 8)), units: 5.3 }), mealTest(8, { ...from(clock(4, 8)), units: 5.3 }), step1(clock(9, 13))]
      for (const day of [14, 15, 16]) {
        const r = run(tests, { now: clock(day, 12) })
        expect(r.basal).toBe('pass')
        expect(r.skippedDawn.meal).toBe(2)
        expect(r.proposal).toBeUndefined()
      }
      // 开始条件也一样往前看，免得开始时说可以、算的时候又跳过
      const start = (now: number, list = tests) => startBlocks({
        kind: 'meal', now, insulinId: 'aspart', catalog: INSULINS, doses: [], meals: [], exercises: [], bg: [], tests: list, hypo: 3.9, basalOff: false,
      })
      expect(start(clock(16, 8))).toEqual([{ code: 'dawnWindow', until: clock(16, 12) }])
      expect(start(clock(16, 12))).toEqual([])
      // 过期以后就当没测过
      expect(start(clock(16, 8), [rose, step1(clock(15, 13))])).toEqual([{ code: 'dawnWindow', until: clock(16, 11) }])
    })
    it('没测过早上会不会升时，上午测的不算进系数：升了会把系数算小，变成建议多打', () => {
      const tests = [step1(clock(1, 13)), corrTest(10.5, from(clock(2, 8))), corrTest(10.5, from(clock(3, 10, 59))), corrTest(8.6, from(clock(4, 11)))]
      const r = run(tests)
      expect(r.skippedDawn).toEqual({ meal: 0, correction: 2 })
      expect(r.isf.count).toBe(1)
      expect(r.proposal).toBeUndefined()
      expect(run([...tests, fasting(clock(2, 8), STEADY)]).skippedDawn.correction).toBe(0)
    })
    it('早餐时间跳过的只算在早餐那边', () => {
      const r = run([rose, mealTest(9, from(clock(2, 8))), mealTest(9, from(clock(3, 11))), corrTest(9, from(clock(4, 9)))],
        { current: { ...params, icrBreakfast: 9 } })
      expect(r.skippedBreakfast).toBe(1)
      expect(r.skippedDawn).toEqual({ meal: 1, correction: 1 })
    })
    it('时段里中途偏低停的，照样不能改小', () => {
      const low = { ...LOW, ...from(clock(3, 8)), endBg: undefined }
      const meals = run([basalTest(), rose, mealTest(0, low), mealTest(9.5), mealTest(9.5)])
      expect(meals.skippedDawn.meal).toBe(0)
      expect(meals.proposal).toMatchObject({ icr: 12.5, limited: ['icr'], changed: false })
      expect(run([basalTest(), rose, corrTest(0, low), corrTest(9), corrTest(9)]).proposal)
        .toMatchObject({ isf: 2.5, limited: ['isf'], changed: false })
    })

    describe('25% 的限制', () => {
      // 1 日 08:00 先测一次，2 日 12:00 改过系数，3、4 日 12:00 测两次
      const version = (createdAt: number, icr: number, isf: number) => ({ createdAt, icr, isf })
      const MEASURED = { icr: 8, isf: 1.25 } // 午后两次测出来的
      const later = {
        icr: [mealTest(13.6, from(clock(3, 12))), mealTest(13.6, from(clock(4, 12)))],
        isf: [corrTest(10.5, from(clock(3, 12))), corrTest(10.5, from(clock(4, 12)))],
      }
      const early = { icr: mealTest(13.6, from(clock(1, 8))), isf: corrTest(10.5, from(clock(1, 8))) }
      /** history：最早的系数，2 日 12:00 的，2 日 20:00 的，4 日 20:00 的 */
      const calc = (key: 'icr' | 'isf', history: (number | undefined)[], extra: CalibTest[]) => {
        const times = [NOW - 30 * DAY, clock(2, 12), clock(2, 20), clock(4, 20)]
        const versions = history.flatMap((x, i) =>
          x === undefined ? [] : [key === 'icr' ? version(times[i]!, x, 2.5) : version(times[i]!, 12.5, x)]).reverse()
        const r = run([basalTest(), ...extra, ...later[key]], { current: { ...versions[0]!, icrBreakfast: undefined, dawn: DAWN }, versions })
        expect(r[key].value).toBeCloseTo(MEASURED[key], 1)
        return r
      }

      it.each<['icr' | 'isf', (number | undefined)[], number]>([
        ['icr', [10, 13], 9.8], // 调大过
        ['icr', [12.5, 20, 12.5], 9.4], // 调大后又改回来，都在午后的测试以前
        ['isf', [2, 3], 2.3],
        ['isf', [2.5, 5, 2.5], 1.9],
      ])('早上不吃不打的测试不算这批的第一次：%s %j', (key, history, want) => {
        const without = calc(key, history, [])
        expect(without.proposal).toMatchObject({ [key]: want, limited: [key] })
        for (const test of [rose, fasting(clock(1, 8), STEADY), fasting(clock(1, 8), [6], LOW)]) {
          const tests = test.status === 'void' ? [test, step1(clock(4, 12))] : [test]
          expect(calc(key, history, tests)).toEqual(without)
        }
      })
      it.each<['icr' | 'isf', (number | undefined)[], number]>([
        ['icr', [10, 13], 9.8], // 之后调大过，按调大后的算
        ['icr', [13, 10], 9.8], // 已经改小过一次，不能再改小 25%
        ['icr', [12.5, 20, undefined, 12.5], 15], // 午后开始测时用的是 20，和没有早上那次一样
        ['isf', [2, 3], 2.3],
        ['isf', [3, 2.3], 2.3],
        ['isf', [2.5, 5, undefined, 2.5], 3.8],
      ])('时段里跳过的测试不能把下限放宽：%s %j', (key, history, want) => {
        for (const extra of [early[key], { ...early[key], status: 'void', voidReason: 'cancelled' } as CalibTest]) {
          const r = calc(key, history, [extra])
          expect(r.skippedDawn[key === 'icr' ? 'meal' : 'correction']).toBe(extra.status === 'done' ? 1 : 0)
          expect(r.proposal).toMatchObject({ [key]: want, limited: [key] })
          expect(r.proposal![key]).toBeGreaterThanOrEqual(calc(key, history, []).proposal![key])
        }
      })
    })
  })
})
