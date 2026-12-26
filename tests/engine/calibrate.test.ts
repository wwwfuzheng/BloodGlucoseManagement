import { describe, expect, it } from 'vitest'
import {
  basalVerdict, bgBlock, calibrate, CALIB, cautiousParams, icrFrom, interference, isfFrom, startBlocks, summarize, testDurationMin,
  unitOptions, type CalibTest,
} from '../../src/engine/calibrate'
import { predict, type PredictInput } from '../../src/engine/predict'
import { INSULINS } from '../../src/engine/insulins'
import { APP_DEFAULT_TARGETS } from '../../src/engine/params'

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

describe('testDurationMin', () => {
  it('basal is 4 h; the others last as long as the short insulin acts', () => {
    expect(testDurationMin('basal', INSULINS.aspart.model)).toBe(240)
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
    expect(startBlocks({ ...base, now: at(5) })).toEqual([])
  })
  it('basal out of step blocks every step', () => {
    expect(startBlocks({ ...base, basalOff: true })).toEqual([{ code: 'basalOff' }])
  })
  it('meal and correction need a passed basal check from the last 14 days', () => {
    for (const kind of ['meal', 'correction'] as const) {
      expect(startBlocks({ ...base, kind })).toEqual([{ code: 'needBasal' }])
      expect(startBlocks({ ...base, kind, tests: [basalTest()] })).toEqual([])
      expect(startBlocks({ ...base, kind, tests: [basalTest({ maxBg: 9.5 })] })).toEqual([{ code: 'needBasal' }])
      expect(startBlocks({ ...base, kind, tests: [basalTest({ startedAt: NOW - 15 * DAY, finishedAt: NOW - 15 * DAY })] })).toEqual([{ code: 'needBasal' }])
      // the newest check decides
      expect(startBlocks({ ...base, kind, tests: [basalTest(), basalTest({ startedAt: NOW - 3 * HOUR, minBg: 6 })] })).toEqual([{ code: 'needBasal' }])
    }
  })
  it('设了早餐系数后，定量餐不能在早餐时间测', () => {
    const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m).getTime()
    const set = { ...base, kind: 'meal' as const, tests: [basalTest()], breakfastSet: true }
    expect(startBlocks({ ...set, now: at(9) })).toEqual([{ code: 'breakfast', until: at(11) }])
    expect(startBlocks({ ...set, now: at(10, 59) })).toEqual([{ code: 'breakfast', until: at(11) }])
    expect(startBlocks({ ...set, now: at(11) })).toEqual([])
    expect(startBlocks({ ...set, now: at(9), breakfastSet: false })).toEqual([])
    for (const kind of ['basal', 'correction'] as const) expect(startBlocks({ ...set, kind, now: at(9) })).toEqual([])
  })
  it('常规胰岛素打完 30 分钟才吃，按吃饭时间算早餐', () => {
    const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m).getTime()
    const set = { ...base, kind: 'meal' as const, insulinId: 'regular' as const, breakfastSet: true,
      tests: [basalTest()] }
    expect(startBlocks({ ...set, now: at(10, 29) })).toEqual([{ code: 'breakfast', until: at(10, 30) }])
    expect(startBlocks({ ...set, now: at(10, 30) })).toEqual([])
  })
})

describe('bgBlock', () => {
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
  it('requires a passing basal check even if the meal or correction tests remain in date', () => {
    expect(run([corrTest(9), corrTest(9)]).proposal).toBeUndefined()
    expect(run([basalTest({ startedAt: NOW - 15 * DAY }), mealTest(9), mealTest(9)]).proposal).toBeUndefined()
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
})
