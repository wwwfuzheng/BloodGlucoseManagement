import { describe, it, expect } from 'vitest'
import { checkDawn, dawnLeft, scaleDawn } from '../../src/engine/dawn'
import {
  DAWN_TEST, dawnLess, dawnOutcome, dawnState, dawnVerdict, mergeDawn, riseWindow, type DawnChange, type DawnFacts,
} from '../../src/engine/dawnTest'
import type { CalibTest } from '../../src/engine/calibrate'
import type { BasalHabit, DawnPoint, DawnRise, EpochMs } from '../../src/engine/types'
import { DAWN, DAWN_HABIT } from '../helpers'

/** 12 月几号的几点；超过 31 就是 1 月 */
const at = (day: number, h: number, m = 0, s = 0): EpochMs => new Date(2026, 11, day, h, m, s).getTime()
const HOUR = 3_600_000
const NOW = at(30, 14)

/** 一次做完的早上测试，读数写成 [起点, …4 个] */
function morning(startedAt: EpochMs, [startBg, ...readings]: number[], over: Partial<CalibTest> = {}): CalibTest {
  return {
    kind: 'dawn', insulinId: 'aspart', startedAt, dueAt: startedAt + 4 * HOUR, finishedAt: startedAt + 4 * HOUR,
    startBg: startBg!, readings, basal: DAWN_HABIT, status: 'done', ...over,
  }
}
/** 中途偏低停了的 */
const lowMorning = (startedAt: EpochMs, over: Partial<CalibTest> = {}) =>
  morning(startedAt, [6], { readings: undefined, status: 'void', voidReason: 'low', ...over })
/** '485:3.0 540:2.7' → 各个时刻 */
const pts = (text: string): DawnPoint[] => text.split(' ').map(x => {
  const [min, left] = x.split(':').map(Number)
  return { min: min!, left: left! }
})

const RISE = [6.1, 6.7, 7.1, 9.4, 9.8]
const STEADY = [6, 6.5, 6.2, 5.5, 6.9]
const FALLING = [8, 6.8, 8, 9, 10]
const UNCLEAR = [6, 7.5, 8, 7, 6.5]
const A = morning(at(27, 8), RISE)
const B = morning(at(29, 8, 5), [5.9, 6.3, 7.2, 8.8, 9.0])
const C = morning(at(30, 8), [6, 6.4, 6.9, 7.6, 8])
const AB_POINTS = pts('485:3.0 540:2.7 545:2.6 600:1.8 605:1.7 660:0.3 665:0.1 720:0')
const AB: DawnRise = { points: AB_POINTS, basal: DAWN_HABIT }
const OTHER: BasalHabit = { ...DAWN_HABIT, unitsPerDose: 8 }

const merge = (tests: CalibTest[], over: Partial<Parameters<typeof mergeDawn>[1]> = {}) =>
  mergeDawn(tests, { now: NOW, habit: DAWN_HABIT, ...over })
/** 8:00 开始的一次，只看它自己 */
const alone = (values: number[]) => merge([morning(at(27, 8), values)], { needed: 1 })

describe('dawnVerdict', () => {
  it('限制值', () => {
    expect(DAWN_TEST).toEqual({ steady: 1.1, needed: 2, used: 3, keepDays: 14, minWindowMin: 180, minSharedMin: 120, same: 0.1 })
  })
  it.each([
    ['都在 ±1.1 以内', STEADY, 'steady'],
    ['最后高了超过 1.1', RISE, 'rise'],
    ['最后恰好高 1.1', [6.1, 6.1, 6.1, 6.1, 7.2], 'steady'],
    ['中间恰好低 1.1', [7.2, 6.1, 7, 7, 7], 'steady'],
    ['中间恰好低 1.1、最后升了', [7.2, 6.1, 7, 8, 9], 'rise'],
    ['降过，最后又升了，按在降', FALLING, 'falling'],
    ['最后才降', [8, 8, 8, 8, 6.8], 'falling'],
    ['中间升过又降，按在降', [6, 7.5, 7, 6, 4.8], 'falling'],
    ['中间升过又回来', UNCLEAR, 'unclear'],
    ['中间升过，最后恰好高 1.1', [6.1, 8, 8, 8, 7.2], 'unclear'],
    ['读数不全，看不准', [6, 7, 8, 9], 'unclear'],
    ['读数不是数，看不准', [6, 7, NaN, 8, 9], 'unclear'],
  ])('%s', (_, [startBg, ...readings], verdict) => {
    expect(dawnVerdict({ startBg: startBg!, readings })).toBe(verdict)
  })
  it('没有读数的不算稳，也不算升', () => { expect(dawnVerdict({ startBg: 6 })).toBe('unclear') })
})

describe('dawnOutcome', () => {
  const start = at(29, 8, 5)
  const run = (readings: number[], over: Partial<Parameters<typeof dawnOutcome>[2]> = {}, startBg = 6) =>
    dawnOutcome({ startedAt: start, dueAt: start + 4 * HOUR, startBg }, readings, { bg: [], tests: [], hypo: 3.9, interfered: false, now: NOW, ...over })

  it('都正常就做完了，读数留下', () => {
    expect(run([6.3, 7.2, 8.8, 9])).toStrictEqual({ readings: [6.3, 7.2, 8.8, 9], status: 'done', finishedAt: NOW })
    expect(run([6.3, 3.9, 8.8, 9]).status).toBe('done') // 正好在线上不算低
  })
  it('有干扰就作废', () => {
    expect(run([6.3, 7.2, 8.8, 9], { interfered: true }))
      .toStrictEqual({ readings: [6.3, 7.2, 8.8, 9], status: 'void', voidReason: 'interfered', finishedAt: NOW })
  })
  it('有读数偏低：记在第一次低的那一刻，读数留下，有干扰也一样', () => {
    for (const interfered of [false, true]) {
      expect(run([5, 3.8, 3.5, 6], { interfered }))
        .toStrictEqual({ readings: [5, 3.8, 3.5, 6], status: 'void', voidReason: 'low', finishedAt: at(29, 10, 5) })
    }
    expect(run([5, 5, 5, 3.8]).finishedAt).toBe(at(29, 12, 5))
  })
  it('那 4 小时里手记过偏低也算，取最早的；前后的不算', () => {
    const bg = (time: EpochMs, value = 3.8) => ({ time, value })
    expect(run([5, 3.8, 6, 6], { bg: [bg(at(29, 11)), bg(at(29, 9, 40), 3.7), bg(at(29, 9), 4)] })).toMatchObject({ voidReason: 'low', finishedAt: at(29, 9, 40) })
    for (const edge of [start, start + 4 * HOUR]) expect(run([5, 5, 5, 5], { bg: [bg(edge)] }).finishedAt).toBe(edge)
    expect(run([5, 5, 5, 5], { bg: [bg(start - 1), bg(start + 4 * HOUR + 1)] }).status).toBe('done')
  })
  it('开始时就偏低：记在开始那一刻', () => {
    expect(run([5, 3.5, 6, 6], {}, 3.8)).toStrictEqual({ readings: [5, 3.5, 6, 6], status: 'void', voidReason: 'low', finishedAt: start })
    expect(run([5, 5, 6, 6], {}, 3.9).status).toBe('done')
  })
  it('别的测试在那 4 小时里偏低停了，也算', () => {
    const stopped = (finishedAt: EpochMs, over: Partial<CalibTest> = {}): CalibTest =>
      ({ kind: 'basal', insulinId: 'aspart', startedAt: finishedAt - HOUR, dueAt: finishedAt + 3 * HOUR, startBg: 8, status: 'void', voidReason: 'low', finishedAt, ...over })
    expect(run([5, 5, 5, 5], { tests: [stopped(at(29, 11, 30))] })).toMatchObject({ voidReason: 'low', finishedAt: at(29, 11, 30) })
    for (const tests of [[stopped(start - 1)], [stopped(start + 4 * HOUR + 1)], [stopped(at(29, 11), { voidReason: 'cancelled' })]]) {
      expect(run([5, 5, 5, 5], { tests }).status).toBe('done')
    }
  })
})

describe('mergeDawn', () => {
  it('两次合起来，每个时刻取升得少的，算到都测到的时间为止', () => {
    expect(merge([A, B])).toEqual({
      status: 'ok', count: 2, points: AB_POINTS, capped: false, unclear: false, otherHabit: 0,
    })
    expect(checkDawn(AB)).toBeNull()
  })
  it('先后顺序和开始时的秒数不影响结果', () => {
    expect(merge([{ ...B, startedAt: at(29, 8, 5, 37) }, A]).points).toEqual(AB_POINTS)
  })
  it('只有一次：默认还要再测，needed 1 时直接算', () => {
    expect(merge([A])).toEqual({ status: 'more', count: 1, capped: false, unclear: false, otherHabit: 0 })
    expect(merge([A], { needed: 1 })).toMatchObject({ status: 'ok', points: pts('480:3.7 540:3.1 600:2.7 660:0.4 720:0') })
  })
  it('没有测试', () => {
    expect(merge([])).toEqual({ status: 'none', count: 0, capped: false, unclear: false, otherHabit: 0 })
  })
  it('最多按 4.0 算', () => {
    expect(alone([6, 7, 8.5, 10, 11.2])).toMatchObject({ status: 'ok', capped: true, points: pts('480:4 540:4 600:2.7 660:1.2 720:0') })
    expect(alone([6, 7, 8, 9, 10])).toMatchObject({ capped: false, points: pts('480:4 540:3 600:2 660:1 720:0') })
  })
  it('几次里有一次超过 4.0 就说明，哪怕取小以后没有超过', () => {
    expect(merge([A, morning(at(29, 8), [6, 7, 8.5, 10, 11.2])])).toMatchObject({ status: 'ok', capped: true })
  })
  it('只会越来越少，也不会小于 0', () => {
    expect(alone([6, 5.5, 7, 8, 9]).points).toEqual(pts('480:3 540:3 600:2 660:1 720:0'))
    expect(alone([6, 8, 10, 9, 8]).points).toEqual(pts('480:2 540:0 600:0 660:0 720:0'))
  })
  it('开始得早的那次，在都测到的时间以前降过：总共不能比它整个早上升的多', () => {
    const early = morning(at(27, 8), [6, 5, 7, 8, 9]), late = morning(at(29, 9), [6, 7.4, 8.7, 10, 10])
    expect(merge([early], { needed: 1 }).points![0]).toEqual({ min: 480, left: 3 })
    expect(merge([early, late])).toMatchObject({ status: 'ok', points: pts('540:3 600:2 660:1 720:0') })
  })
  it('升过了头又回落的：升到结束时的血糖那一刻起，就没得升了', () => {
    expect(alone([6, 7.5, 9.5, 9, 8]).points).toEqual(pts('480:2 540:0.5 555:0 600:0 660:0 720:0'))
  })
  it('都测到的时间正好 3 小时可以，少一点就不行', () => {
    const late = (m: number) => morning(at(29, 9, m), [6, 6.5, 7, 7.5, 8])
    expect(merge([A, late(0)])).toMatchObject({ status: 'ok', points: pts('540:1.5 600:1 660:0.4 720:0') })
    const short = merge([A, late(5)])
    expect(short.status).toBe('short')
    expect(short.points).toBeUndefined()
  })
  it('两次都升，合起来不到 1.1', () => {
    const m = merge([
      morning(at(27, 8), [6, 7, 7.1, 7.1, 7.15]), morning(at(29, 8, 5), [6, 6.1, 6.2, 6.3, 7.2]),
    ])
    expect(m).toMatchObject({ status: 'small', count: 2 })
    expect(m.points![0]).toEqual({ min: 485, left: 1 })
  })
  it('稳、不是每天都升、在降', () => {
    const steady = morning(at(29, 8), STEADY)
    expect(merge([morning(at(28, 8), STEADY), steady])).toMatchObject({ status: 'steady', unclear: false })
    expect(merge([A, steady])).toMatchObject({ status: 'notDaily', unclear: false })
    expect(merge([A, morning(at(29, 8), UNCLEAR)])).toMatchObject({ status: 'notDaily', unclear: true })
    expect(merge([morning(at(28, 8), FALLING), B, C])).toMatchObject({ status: 'falling', count: 3 })
    expect(merge([morning(at(28, 8), FALLING)])).toMatchObject({ status: 'falling', count: 1 })
  })
  it('不算进去的：太早的、长效习惯不同的、没做完的、不是早上测试的', () => {
    const others = [
      morning(at(15, 8), FALLING),
      morning(at(28, 8), FALLING, { basal: OTHER }), morning(at(26, 8), FALLING, { basal: undefined }),
      morning(at(28, 8), FALLING, { status: 'running' }), lowMorning(at(28, 8)),
      morning(at(28, 8), FALLING, { kind: 'basal' }),
      morning(at(15, 8), RISE, { basal: OTHER }),
    ]
    expect(merge([A, B, ...others])).toMatchObject({ status: 'ok', count: 2, points: AB_POINTS, otherHabit: 2 })
  })
  it('换了时区导入、4 小时跨过半夜的不算，合起来的时刻都在一天之内', () => {
    const across = [morning(at(27, 20), RISE), morning(at(28, 20), RISE)]
    expect(merge(across)).toMatchObject({ status: 'none', count: 0 })
    expect(merge([A, B, ...across])).toMatchObject({ status: 'ok', count: 2, points: AB_POINTS })
    const late = merge([morning(at(27, 19, 59), RISE), morning(at(28, 19, 59), RISE)])
    expect(late).toMatchObject({ status: 'ok', count: 2 })
    expect(late.points!.at(-1)).toEqual({ min: 1439, left: 0 })
    expect(checkDawn({ points: late.points!, basal: DAWN_HABIT })).toBeNull()
  })
  it('同一天有两次（合并导入带来的）只算一次：有没升的留没升的，都升了留升得少的', () => {
    const twin = (readings: number[], day = 27) => morning(at(day, 8, 10), readings)
    expect(merge([A, twin(RISE)])).toMatchObject({ status: 'more', count: 1 })
    const less = twin([6, 6.4, 6.9, 7.6, 8])
    for (const tests of [[A, less, B], [less, B, A]]) {
      expect(merge(tests)).toEqual(merge([less, B]))
    }
    expect(merge([A, twin(STEADY), B])).toMatchObject({ status: 'notDaily', count: 2 })
    expect(merge([A, twin(FALLING), B])).toMatchObject({ status: 'falling', count: 2 })
    // 都没升时，在降的先留下
    for (const other of [STEADY, UNCLEAR]) {
      expect(merge([morning(at(27, 8), FALLING), twin(other), B]).status).toBe('falling')
      expect(merge([morning(at(27, 8), other), twin(FALLING), B]).status).toBe('falling')
    }
    // 不会挤掉别的日子
    expect(merge([A, twin(RISE), B, C])).toMatchObject({ status: 'ok', count: 3 })
  })
  it('正好 14 天前的还算', () => {
    expect(merge([A], { now: at(41, 8) }).count).toBe(1)
    expect(merge([A], { now: at(41, 8, 1) }).count).toBe(0)
  })
  it('只算 after 之后开始的', () => {
    expect(merge([A, B], { after: at(28, 8) }).count).toBe(1)
    expect(merge([A, B], { after: A.startedAt }).count).toBe(1)
    expect(merge([A, B], { after: A.startedAt - 1 }).count).toBe(2)
  })
  it('有 4 次时只用最近 3 次', () => {
    expect(merge([morning(at(26, 8), FALLING), A, B, C])).toMatchObject({ status: 'ok', count: 3 })
  })
})

it('启用以后，同一天又升又没升的，按没升算', () => {
  const tests = [morning(at(29, 8), STEADY), morning(at(29, 8, 10), RISE)]
  expect(dawnLess({ tests, now: NOW, habit: DAWN_HABIT, current: DAWN, afternoon: 'pass' })).toEqual({ kind: 'stop', reason: 'steady' })
})

describe('riseWindow', () => {
  it('会升的几次合起来，从最早开始到最晚结束', () => {
    expect(riseWindow([A, B], NOW)).toEqual({ from: 480, to: 725 })
  })
  it('没测出会升、也没启用', () => {
    expect(riseWindow([], NOW)).toBeUndefined()
    expect(riseWindow([morning(at(29, 8), STEADY), lowMorning(at(28, 8)), morning(at(15, 8), RISE)], NOW)).toBeUndefined()
  })
  it('启用了的也算进去', () => {
    expect(riseWindow([], NOW, DAWN)).toEqual({ from: 480, to: 720 })
    expect(riseWindow([morning(at(29, 9), RISE)], NOW, DAWN)).toEqual({ from: 480, to: 780 })
  })
  it('长效习惯改过的测试也算：早上会升这件事还在', () => {
    expect(riseWindow([{ ...A, basal: OTHER }], NOW)).toEqual({ from: 480, to: 720 })
  })
})

const facts = (tests: CalibTest[], over: Partial<Parameters<typeof dawnState>[0]> = {}): Parameters<typeof dawnState>[0] =>
  ({ tests, now: NOW, habit: DAWN_HABIT, current: undefined, afternoon: 'pass', recentLow: false, ...over })

describe('dawnState：没启用', () => {
  it('条件都满足就可以启用', () => {
    expect(dawnState(facts([A, B]))).toEqual({
      merge: merge([A, B]), larger: false, needs: [], change: { kind: 'enable', dawn: AB },
    })
  })
  it.each([
    ['下午没测过', { afternoon: 'none' }, ['afternoon']],
    ['下午没通过', { afternoon: 'fail' }, ['afternoonFail']],
    ['有过低血糖', { recentLow: true }, ['recentLow']],
    ['近 5 天记过的长效不一样', { basalChanged: true }, ['basalChanged']],
    ['几样都差', { afternoon: 'none', recentLow: true, basalChanged: true }, ['afternoon', 'basalChanged', 'recentLow']],
  ] as const)('%s', (_, over, needs) => {
    const s = dawnState(facts([A, B], over))
    expect(s.needs).toEqual(needs)
    expect(s.change).toBeUndefined()
  })
  it('早上测试偏低停过，14 天内都不能启用，换过长效习惯也算', () => {
    for (const low of [lowMorning(at(28, 8)), lowMorning(at(20, 8), { basal: OTHER })]) {
      const s = dawnState(facts([low, A, B]))
      expect(s.needs).toEqual(['recentLow'])
      expect(s.change).toBeUndefined()
    }
    expect(dawnState(facts([lowMorning(at(16, 8)), A, B])).needs).toEqual([])
  })
  it('合起来还不行的，没有启用', () => {
    for (const tests of [[], [A], [A, morning(at(29, 8), STEADY)], [A, morning(at(29, 8), FALLING)]]) {
      const s = dawnState(facts(tests))
      expect(s.change).toBeUndefined()
      expect(s.needs).toEqual([])
    }
  })
  it('早餐打多过：之前的测试不能用', () => {
    const s = dawnState(facts([A, B], { tooMuchAt: at(28, 8) }))
    expect(s.needs).toEqual(['tooMuch'])
    expect(s.merge.count).toBe(1)
    expect(s.change).toBeUndefined()
    expect(dawnState(facts([A, B], { tooMuchAt: at(29, 9) }))).toMatchObject({ needs: ['tooMuch'], merge: { status: 'none' } })
  })
  it('打多以后又测了两次，只用后两次', () => {
    const s = dawnState(facts([A, B, C], { tooMuchAt: at(28, 8) }))
    expect(s.needs).toEqual([])
    expect(s.change).toEqual({ kind: 'enable', dawn: { points: merge([B, C]).points, basal: DAWN_HABIT } })
  })
  describe('打多以前的测试不算次数，但还能挡住', () => {
    const fresh = (...days: number[]) => days.map(day => morning(at(day, 8), RISE))
    const ONCE = [6, 6.3, 6.6, 6.9, 7.3]
    const tooMuchAt = at(27, 12)
    it.each([['升得少', ONCE], ['稳', STEADY], ['在降', FALLING], ['看不准', UNCLEAR]])('之前那次%s：先不启用', (_, values) => {
      const tests = [morning(at(26, 8), values), ...fresh(28, 29)]
      const s = dawnState(facts(tests, { tooMuchAt }))
      expect(s).toMatchObject({ merge: { status: 'ok', count: 2 }, needs: ['tooMuch'] })
      expect(s.change).toBeUndefined()
      // 之后再测一次，之前那次就不在最近 3 次里了
      expect(dawnState(facts([...tests, ...fresh(30)], { tooMuchAt }))).toMatchObject({
        needs: [], change: { kind: 'enable', dawn: { points: pts('480:3.7 540:3.1 600:2.7 660:0.4 720:0') } },
      })
    })
    it('已经按之前那次改小了：不会又提示改大', () => {
      const current: DawnRise = { ...AB, points: pts('480:1.3 540:1 600:0.7 660:0.4 720:0') }
      const tests = [morning(at(26, 8), ONCE), ...fresh(28, 29)]
      const s = dawnState(facts(tests, { current, tooMuchAt }))
      expect(s).toMatchObject({ larger: true, needs: ['tooMuch'] })
      expect(s.change).toBeUndefined()
      expect(dawnState(facts([...tests, ...fresh(30)], { current, tooMuchAt }))).toMatchObject({ needs: [], change: { kind: 'raise' } })
    })
    it('还差别的时一起写出来；早上偏低停过的只写有过低血糖', () => {
      const tests = [morning(at(26, 8), ONCE), ...fresh(28, 29)]
      expect(dawnState(facts(tests, { tooMuchAt, afternoon: 'none' })).needs).toEqual(['afternoon', 'tooMuch'])
      const higherOnce = [morning(at(26, 8), RISE), ...fresh(28, 29)]
      expect(dawnState(facts(higherOnce, { tooMuchAt, afternoon: 'fail' })).needs).toEqual(['afternoonFail'])
      expect(dawnState(facts([...higherOnce, lowMorning(at(30, 8))], { tooMuchAt })).needs).toEqual(['recentLow'])
    })
  })
  it('打多过，但没有因此少算测试：不写 tooMuch', () => {
    expect(dawnState(facts([B], { tooMuchAt: at(28, 8) })).needs).toEqual([])
    expect(dawnState(facts([{ ...A, basal: OTHER }], { tooMuchAt: at(28, 8) })).needs).toEqual([])
  })
})

describe('dawnState：已启用', () => {
  const on = (tests: CalibTest[], over: Partial<Parameters<typeof dawnState>[0]> = {}) =>
    dawnState(facts(tests, { current: AB, ...over }))
  /** 改小以后的第一个时刻 */
  const firstPoint = (change?: DawnChange) => (change?.kind === 'reduce' ? change.dawn.points[0] : undefined)

  it('还是那两次，不用改', () => {
    expect(on([A, B])).toEqual({ merge: merge([A, B]), larger: false, needs: [], change: undefined })
  })
  it('又测了一次升得少：改小', () => {
    expect(on([A, B, C]).change).toEqual({
      kind: 'reduce', dawn: { points: pts('485:1.9 540:1.6 545:1.5 600:1.1 605:1 660:0.3 665:0.1 720:0'), basal: DAWN_HABIT },
    })
  })
  it('改小只要一次新的测试', () => {
    const change = on([A, B, morning(at(42, 8), [6, 6.4, 6.9, 7.6, 8])], { now: at(43, 12) }).change
    expect(firstPoint(change)).toEqual({ min: 480, left: 2 })
  })
  it('旧测试过期了，只是少了一次，不算变大', () => {
    const s = on([A, B], { now: at(41, 12) })
    expect(s.merge).toMatchObject({ status: 'more', count: 1 })
    expect(s.change).toBeUndefined()
    expect(s.larger).toBe(false)
    expect(on([], { now: at(50, 12) }).change).toBeUndefined()
  })
  it('只差 0.1 不算，差 0.2 才算', () => {
    const less = (d: number): DawnRise => ({ ...AB, points: AB.points.map(p => ({ min: p.min, left: Math.max(0, p.left - d) })) })
    const more = (d: number): DawnRise => ({ ...AB, points: AB.points.map(p => ({ min: p.min, left: p.left && p.left + d })) })
    expect(on([A, B], { current: more(0.1) }).change).toBeUndefined()
    expect(on([A, B], { current: more(0.2) }).change).toEqual({ kind: 'reduce', dawn: AB })
    expect(on([A, B], { current: less(0.1) })).toMatchObject({ larger: false, change: undefined })
    expect(on([A, B], { current: less(0.2) })).toMatchObject({ larger: true, change: { kind: 'raise', dawn: AB } })
  })
  it.each([
    ['steady', morning(at(30, 8), STEADY)],
    ['falling', morning(at(30, 8), FALLING)],
    ['unclear', morning(at(30, 8), UNCLEAR)],
    ['low', lowMorning(at(30, 8))],
  ])('最近一次早上的结果是 %s：停用', (reason, test) => {
    expect(on([A, B, test]).change).toEqual({ kind: 'stop', reason })
  })
  it('近 3 次里有在降的先说在降；都不是时看最近的一次', () => {
    expect(on([morning(at(28, 8), FALLING), B, morning(at(30, 8), STEADY)]).change).toEqual({ kind: 'stop', reason: 'falling' })
    expect(on([morning(at(28, 8), STEADY), morning(at(29, 8), UNCLEAR), C]).change).toEqual({ kind: 'stop', reason: 'unclear' })
  })
  it('在降的已经是第 4 近的一次：不再管它', () => {
    expect(on([morning(at(26, 8), FALLING), A, B, C]).change?.kind).toBe('reduce')
  })
  it('偏低停过以后又做完了一次：不再按偏低停用', () => {
    expect(on([lowMorning(at(28, 8)), A, B])).toMatchObject({ needs: ['recentLow'], change: undefined })
  })
  it('偏低停了的那次是另一种长效习惯、或者过了 14 天：不停用', () => {
    expect(on([A, B, lowMorning(at(30, 8), { basal: OTHER })]).change).toBeUndefined()
    expect(on([lowMorning(at(15, 8))]).change).toBeUndefined()
  })
  it('取消的、有干扰的不算偏低', () => {
    expect(on([A, B, lowMorning(at(30, 8), { voidReason: 'interfered' })])).toMatchObject({ needs: [], change: undefined })
  })
  it('下午没通过：停用，先于别的原因', () => {
    expect(on([A, B, lowMorning(at(30, 8))], { afternoon: 'fail' }).change).toEqual({ kind: 'stop', reason: 'afternoon' })
  })
  it('合起来刚到 1.1 就改小，不到 1.1 就停用', () => {
    expect(firstPoint(on([A, B, morning(at(30, 8), [6, 6.3, 6.6, 6.9, 7.15])]).change)).toEqual({ min: 485, left: 1.1 })
    expect(on([A, B, morning(at(30, 8), [6, 7, 7.1, 7.1, 7.15])]).change).toEqual({ kind: 'stop', reason: 'small' })
  })
  it('打多以前的测试也能用来改小', () => {
    expect(on([A, B, C], { tooMuchAt: at(31, 8) }).change).toMatchObject({ kind: 'reduce' })
  })
  it('测出来更多：条件都满足才能改大', () => {
    const current = scaleDawn(AB, 0.6)
    expect(on([A, B], { current })).toMatchObject({ larger: true, needs: [], change: { kind: 'raise', dawn: AB } })
    const blocked = on([A, B], { current, afternoon: 'none' })
    expect(blocked).toMatchObject({ larger: true, needs: ['afternoon'] })
    expect(blocked.change).toBeUndefined()
    const unsteady = on([A, B], { current, basalChanged: true })
    expect(unsteady).toMatchObject({ larger: true, needs: ['basalChanged'] })
    expect(unsteady.change).toBeUndefined()
    // 只测了一次、或者打多以前的，都不能改大
    expect(on([B], { current })).toMatchObject({ larger: false, change: undefined })
    expect(on([A, B], { current, tooMuchAt: at(28, 8) })).toMatchObject({ needs: ['tooMuch'], change: undefined })
  })
  it('近 5 天记过的长效不一样：改小、停用照样给', () => {
    for (const test of [C, morning(at(30, 8), STEADY), lowMorning(at(30, 8))]) {
      const { change } = on([A, B, test])
      expect(change?.kind).toMatch(/reduce|stop/)
      expect(on([A, B, test], { basalChanged: true }).change).toEqual(change)
    }
    expect(on([A, B], { afternoon: 'fail', basalChanged: true }).change).toEqual({ kind: 'stop', reason: 'afternoon' })
  })
  it('升得一样、只是开始得晚或结束得早：不用改', () => {
    const same = { larger: false, change: undefined }
    expect(on([A, B, morning(at(30, 9), [6.7, 7.1, 9.4, 9.8, 9.8])])).toMatchObject(same)
    // 现在用的是 9:00 到 13:00 的，12:00 以后还升 0.4；新的一次只测到 12:00
    const current: DawnRise = { ...AB, points: pts('540:3.5 600:3.1 660:0.8 720:0.4 780:0') }
    expect(on([A], { current })).toMatchObject(same)
    expect(on([A, morning(at(29, 8), RISE)], { current })).toMatchObject({ merge: { status: 'ok' }, ...same })
  })
  it('和之前的凑不满 3 小时：单看最近这次，升得少也能改小', () => {
    const s = on([A, B, morning(at(30, 9, 30), [6, 6.3, 6.6, 6.9, 7.3])])
    expect(s.merge.status).toBe('short')
    expect(s.change).toEqual({ kind: 'reduce', dawn: {
      points: pts('570:1.3 600:1.1 605:1.1 630:1 660:0.3 665:0.1 690:0 720:0 750:0 810:0'), basal: DAWN_HABIT,
    } })
  })
  it('凑不满时逐次看，从最近的看起：之后平常的一次不会让还没处理的改小消失', () => {
    const small = morning(at(30, 9, 30), [6, 6.3, 6.6, 6.9, 7.3])
    const before = on([B, small]).change
    expect(before).toMatchObject({ kind: 'reduce' })
    expect(firstPoint(before)).toEqual({ min: 570, left: 1.3 })
    const later = { now: at(31, 14) }
    expect(on([B, small, morning(at(31, 8), RISE)], later).change).toEqual(before)
    // 最近的一次自己就更少时，用最近的
    expect(firstPoint(on([B, small, morning(at(31, 8), [6, 6.4, 6.9, 7.6, 8])], later).change)).toEqual({ min: 480, left: 2 })
  })
  /** 和 A 同一条曲线，从 9:30 开始测 */
  const lateSame = (day: number) => morning(at(day, 9, 30), [6.9, 8.25, 9.6, 9.8, 9.8])
  it('和之前的凑不满 3 小时，最近这次升得一样：不用改', () => {
    expect(on([A, B, lateSame(30)])).toMatchObject({ merge: { status: 'short' }, larger: false, change: undefined })
  })
  it('都有的时间里升得更多，但总共没有现在用的多：不改大', () => {
    expect(on([lateSame(29), lateSame(30)])).toMatchObject({
      merge: { status: 'ok', points: [{ min: 570, left: 2.9 }, {}, {}, {}, {}] }, larger: false, needs: [], change: undefined,
    })
  })
  it('总共更多，但都有的时间里没有更多：不改大；取小以后和现在用的一样，也不改小', () => {
    const current: DawnRise = { ...AB, points: pts('540:1.5 600:1 660:0.5 720:0') }
    const test = (day: number) => morning(at(day, 9), [6, 6.4, 6.8, 7.2, 8])
    expect(on([test(29), test(30)], { current })).toMatchObject({
      merge: { status: 'ok', points: [{ min: 540, left: 2 }, {}, {}, {}, {}] }, larger: false, change: undefined,
    })
  })
  it('总共一样，但升得早：后面剩的少，也要改小', () => {
    expect(on([morning(at(29, 8), [6.1, 8, 9, 9.6, 9.8])], { current: DAWN }).change).toEqual({
      kind: 'reduce', dawn: { points: pts('480:3.7 540:1.8 600:0.8 660:0.2 720:0'), basal: DAWN_HABIT },
      why: { at: 600, measured: expect.closeTo(0.8, 5), inUse: 2.7 },
    })
  })
  describe('为什么改小：从读数里算，不看取小以后的', () => {
    const why = (tests: CalibTest[], current: DawnRise = AB) => {
      const { change } = on(tests, { current })
      return change?.kind === 'reduce' || change?.kind === 'stop' ? change.why : 'no change'
    }
    /** 一小时升 1.6，后来慢慢停 */
    const EARLY = [6, 7.6, 8.8, 9.5, 9.9]
    /** 数取到 0.01，免得浮点误差 */
    const near = (o: { at: number; until?: number; measured: number; inUse: number }) =>
      ({ ...o, measured: expect.closeTo(o.measured, 2), inUse: expect.closeTo(o.inUse, 2) })

    it('一共升的比现在用的少：不用另外说', () => {
      expect(why([A, B, C])).toBeUndefined()
      expect(on([A, B, C]).change).not.toHaveProperty('why')
    })
    it('升了 3.9、现在用的是 3.0：升得更早，写差得最多的时刻；差得一样多时写最早的', () => {
      expect(why([morning(at(29, 8, 5), EARLY)])).toEqual(near({ at: 600, measured: 1.2, inUse: 1.8 }))
      expect(why([morning(at(29, 8, 20), EARLY)])).toEqual(near({ at: 600, measured: 1.5, inUse: 1.8 }))
    })
    it('超过 4.0 的按读数算，不按取到 4.0 以后的', () => {
      const tests = [morning(at(28, 8, 15), [6, 8.9, 10.4, 11.2, 11.7]), morning(at(29, 8, 10), [6, 7.9, 9.4, 10, 10.3])]
      // 8:10 开始的那次，10:00 是 9.15，到 12:10 还升 1.15
      expect(why(tests, DAWN)).toEqual(near({ at: 600, measured: 1.15, inUse: 2.7 }))
      // 每一刻往后都不比现在用的少；从 4.0 连到 9:20 的 3.2，会以为 9:00 少 0.4
      const high = morning(at(29, 8, 20), [6, 8, 9, 9.6, 11.2])
      expect(why([high], { ...AB, points: pts('480:4 540:3.9 560:3 720:0') })).toBe('other')
    })
    it('中间落过一点：写那个时刻真的还升了多少', () => {
      // 9:00 是 7.6，10:00 落到 7.0；10:30 是 7.75，之后又升 2.15。取小以后 10:30 只算 1.85
      const dip = morning(at(29, 8), [6, 7.6, 7, 8.5, 9.9])
      expect(why([dip], { ...AB, points: pts('480:3.9 540:2.4 630:2.3 660:1.4 720:0') })).toEqual(near({ at: 630, measured: 2.15, inUse: 2.3 }))
    })
    it('测得早、结束得早：只比到测完为止', () => {
      const current: DawnRise = { ...AB, points: pts('485:3 600:2 660:1.2 720:0') }
      expect(why([morning(at(29, 7), [6, 8, 9, 9.3, 9.5])], current)).toEqual({ ...near({ at: 540, measured: 0.5, inUse: 1.32 }), until: 660 })
    })
    it('之后又落了一点：还会升的写 0，不写负数', () => {
      // 9:54 就到了 9.4
      expect(why([morning(at(29, 8), [6, 7.6, 9.6, 9.5, 9.4])])).toEqual(near({ at: 594, measured: 0, inUse: 1.89 }))
    })
    it('找不出升得更早的时刻：只说对不上', () => {
      // 9:00 开始测，每一刻往后都不比现在用的少，只是 12:00 以后才升一部分
      const late = morning(at(29, 9), [6, 6.8, 7.6, 8.2, 9.2])
      expect(on([late]).change).toMatchObject({ kind: 'reduce', why: 'other' })
    })
    it('测出来的本来就不到 1.1：停用不用另外说', () => {
      const current: DawnRise = { ...AB, points: pts('480:1.1 510:0.7 600:0.7 720:0') }
      const tests = [morning(at(28, 8), [6, 7, 7.1, 7.1, 7.15]), morning(at(29, 8, 30), [6, 7.2, 7.5, 7.6, 7.7])]
      const { change } = on(tests, { current })
      expect(change).toEqual({ kind: 'stop', reason: 'small' })
      expect(change).not.toHaveProperty('why')
    })
    it('停用也一样：测出来升了 3.9，只是改小后不到 1.1', () => {
      const current: DawnRise = { ...AB, points: pts('485:1.4 600:0.9 720:0') }
      expect(on([morning(at(29, 9, 30), [6, 9.5, 9.9, 9.9, 9.9])], { current }).change)
        .toEqual({ kind: 'stop', reason: 'small', why: near({ at: 630, measured: 0.4, inUse: 0.675 }) })
    })
  })
  it('新旧都有的时间满 2 小时才比', () => {
    const until = (end: number): DawnRise => ({ ...DAWN, points: [{ min: 360, left: 3.9 }, { min: end - 60, left: 3.9 }, { min: end, left: 0 }] })
    expect(on([C], { current: until(600) }).change).toMatchObject({ kind: 'reduce' })
    expect(on([C], { current: until(599) }).change).toBeUndefined()
    const flat = (end: number): DawnRise => ({ ...DAWN, points: [{ min: 360, left: 1.1 }, { min: 480, left: 0 }, { min: end, left: 0 }] })
    const twice = [morning(at(29, 8), [6, 6.4, 6.9, 7.6, 8]), C]
    expect(on(twice, { current: flat(600) })).toMatchObject({ larger: true, change: { kind: 'raise' } })
    expect(on(twice, { current: flat(599) })).toMatchObject({ larger: false, change: undefined })
  })
  it('测完了，但和现在用的都有的时间不满 2 小时：说没法比；能比、只是一样的不说', () => {
    /** 5:00 到 end 分钟，现在用的升 3 */
    const until = (end: number): DawnRise => ({ ...DAWN, points: [{ min: 300, left: 3 }, { min: end, left: 0 }] })
    expect(on([A, B], { current: until(604) })).toMatchObject({ merge: { status: 'ok' }, larger: false, apart: true, change: undefined })
    expect(on([A, B], { current: until(605) })).not.toHaveProperty('apart') // 8:05 到 10:05 正好 2 小时
    expect(on([A, B])).not.toHaveProperty('apart')
    // 合起来不到 1.1 的也一样：没法比，不能不声不响
    const small = [28, 29].map(day => morning(at(day, 9), [6, 6.4, 6.8, 7, 7.15])).concat(morning(at(30, 9, 30), [6, 7, 7.1, 7.1, 7.15]))
    expect(on(small, { current: until(600) })).toMatchObject({ merge: { status: 'small' }, apart: true, change: undefined })
    // 没启用、还没测完的没有可比的
    expect(dawnState(facts([A, B]))).not.toHaveProperty('apart')
    expect(on([A], { current: until(500) })).not.toHaveProperty('apart')
  })
})

describe('dawnLess', () => {
  it('没启用时没有结果', () => {
    expect(dawnLess(facts([morning(at(29, 8), FALLING)], { afternoon: 'fail' }))).toBeUndefined()
  })
  it('任何改小：数据合格，而且没有一分钟比现在用的多', () => {
    const shapes = [RISE, [6, 6.4, 6.9, 7.6, 8], [6, 8, 10, 9, 8], [6, 5.5, 7, 8, 9], [6, 6, 6, 6.2, 9], [6, 7, 8.5, 10, 11.2]]
    const starts: [number, number][] = [[5, 0], [6, 13], [7, 59], [8, 0], [8, 5], [9, 0], [9, 59]]
    const mornings = (day: number) => starts.flatMap(([h, m]) => shapes.map(v => morning(at(day, h, m), v)))
    const reduced: DawnChange[] = []
    for (const old of mornings(27)) {
      const points = merge([old], { needed: 1 }).points!
      for (const test of mornings(29)) {
        const a: DawnFacts = { ...facts([test]), current: { points, basal: DAWN_HABIT } }
        const change = dawnLess(a)
        if (change?.kind !== 'reduce') continue
        reduced.push(change)
        const over = Array.from({ length: 1440 }, (_, min) => dawnLeft(change.dawn.points, min) - dawnLeft(points, min))
        expect(Math.max(...over)).toBeLessThan(1e-9)
        expect(checkDawn(change.dawn)).toBeNull()
      }
    }
    expect(reduced.length).toBeGreaterThan(100)
  })
})

describe('随便组合的早上', () => {
  /** 固定种子的随机数，每次跑都一样 */
  function random(seed: number) {
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296
    }
    const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
    return { next, int }
  }
  /** 一次测试在 min 那一刻的血糖，和实现分开另写 */
  function bg(t: CalibTest, min: number): number {
    const values = [t.startBg, ...t.readings!], d = new Date(t.startedAt)
    const x = min - d.getHours() * 60 - d.getMinutes(), i = Math.min(3, Math.floor(x / 60))
    return values[i]! * (1 - (x / 60 - i)) + values[i + 1]! * (x / 60 - i)
  }
  /** 2–5 个早上，开始时间差不多，多数会升，有的中间会降或者冲过头 */
  function scenarios(count: number) {
    const { next, int } = random(20261227)
    return Array.from({ length: count }, () => {
      const base = int(300, 530)
      const values = () => {
        const out = [int(55, 90)]
        for (let i = 0; i < 4; i++) out.push(out[i]! + int(-10, 25))
        return out.map(x => x / 10)
      }
      const days = [17, 20, 23, 26, 29].slice(-int(2, 5))
      const tests = days.map(day => morning(at(day, 0, base + int(0, 65)), values()))
      const tooMuchAt = next() < 0.5 ? at(int(17, 27), 12) : undefined
      const old = merge([morning(at(29, 0, base + int(0, 65)), values())], { needed: 1 })
      const current: DawnRise | undefined = next() < 0.5 && old.points ? scaleDawn({ points: old.points, basal: DAWN_HABIT }, 0.5) : undefined
      return facts(tests, { current, tooMuchAt })
    })
  }
  const offers = scenarios(4000).flatMap(a => {
    const change = dawnState(a).change
    return change?.kind === 'enable' || change?.kind === 'raise' ? [{ a, change }] : []
  })
  it('样本里启用和改大都有不少', () => {
    expect(offers.filter(o => o.change.kind === 'enable').length).toBeGreaterThan(100)
    expect(offers.filter(o => o.change.kind === 'raise').length).toBeGreaterThan(100)
  })
  it('启用或改大的数，任何一分钟都不比用到的任何一次多，总共也不多', () => {
    for (const { a, change: { dawn: { points } } } of offers) {
      const used = a.tests.filter(t => t.startedAt > (a.tooMuchAt ?? 0)).slice(-3)
      const from = points[0]!.min, to = points[points.length - 1]!.min
      for (const t of used) {
        const over = Array.from({ length: to - from + 1 }, (_, i) =>
          dawnLeft(points, from + i) - Math.max(0, bg(t, to) - bg(t, from + i)))
        expect(Math.max(...over)).toBeLessThan(1e-9)
        expect(points[0]!.left).toBeLessThan(Math.max(0, bg(t, to) - t.startBg) + 1e-9)
      }
      expect(checkDawn({ points, basal: DAWN_HABIT })).toBeNull()
    }
  })
  it('刚启用或改大以后，不会马上又提示改', () => {
    for (const { a, change } of offers) expect(dawnState({ ...a, current: change.dawn }).change).toBeUndefined()
  })
})
