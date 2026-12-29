import { describe, expect, it } from 'vitest'
import type { CalibTest } from '../../src/engine/calibrate'
import { dawnState, type DawnChange, type DawnFacts, type DawnMerge, type DawnNeed, type DawnState, type DawnWhy } from '../../src/engine/dawnTest'
import { dawnLeft } from '../../src/engine/dawn'
import { resolveCatalog } from '../../src/engine/insulinCurve'
import { APP_DEFAULT_TARGETS, effectiveTargets } from '../../src/engine/params'
import type { TrialContext } from '../../src/engine/trial'
import type { DawnPoint, DawnRise, Params } from '../../src/engine/types'
import {
  changeText, confirmLines, dawnAfter, dawnDoseLine, dawnLines, dawnStatus, mergeText, needText,
} from '../../src/ui/dawnText'
import { dawnSpan } from '../../src/ui/paramText'
import { DAWN, DAWN_HABIT } from '../helpers'

const HOUR = 3_600_000
/** 12 月几号的几点；超过 31 就是 1 月 */
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime()
const NOW = at(30, 14)
/** '485:3.0 720:0' → 各个时刻 */
const pts = (text: string): DawnPoint[] => text.split(' ').map(x => {
  const [min, left] = x.split(':').map(Number)
  return { min: min!, left: left! }
})
const rise = (text: string): DawnRise => ({ points: pts(text), basal: DAWN_HABIT })
/** A（12-27 8:00）、B（12-29 8:05）合起来 */
const AB = rise('485:3 540:2.7 545:2.6 600:1.8 605:1.7 660:0.3 665:0.1 720:0')
const LESS = rise('485:1.9 540:1.6 600:1.1 660:0.3 720:0')

const merge = (status: DawnMerge['status'], over: Partial<DawnMerge> = {}): DawnMerge =>
  ({ status, count: status === 'none' ? 0 : status === 'more' ? 1 : 2, capped: false, unclear: false, otherHabit: 0, ...over })
const ok = merge('ok', { points: AB.points })
const state = (m: DawnMerge, over: Partial<DawnState> = {}): DawnState => ({ merge: m, larger: false, needs: [], ...over })
const OK_LINE = '按升得少的算：8:05 到 12:00 约升 3.0'

describe('dawnSpan', () => {
  it('从第一个时刻写到没得升为止', () => {
    expect(dawnSpan(AB)).toBe('8:05–12:00 约 3.0')
    expect(dawnSpan(DAWN)).toBe('8:00–12:00 约 3.7')
    // 10:30 就升完了，后面还有一个 0
    expect(dawnSpan(rise('435:2 540:1.2 630:0 675:0'))).toBe('7:15–10:30 约 2.0')
  })
})

describe('mergeText', () => {
  it.each<[string, DawnMerge, string[]]>([
    ['没有能算的', merge('none'), []],
    ['还要再测', merge('more'), []],
    ['ok', ok, [OK_LINE]],
    ['small', merge('small', { points: pts('485:0.9 720:0') }), ['合起来约升 0.9，升得不多，不用设。']],
    ['都测到的那段时间没升', merge('small', { points: pts('540:0 720:0') }), ['合起来几乎没升，不用设。']],
    ['steady', merge('steady'), ['早上是稳的，不用设。']],
    ['notDaily', merge('notDaily'), ['不是每天都升，先不启用。']],
    ['falling', merge('falling'), ['血糖在降，可能是长效的问题。请带着结果找医生，先不要改系数。']],
    ['short', merge('short'), ['几次测的时间差得太多。请从差不多的时间开始，再测一次。']],
    ['升过又回来', merge('notDaily', { unclear: true }), ['不是每天都升，先不启用。', '有一次中间升过又回来了，看不准，换一天再测。']],
    ['只测了一次就升过又回来', merge('more', { unclear: true }), ['有一次中间升过又回来了，看不准，换一天再测。']],
    ['在降时不催着再测', merge('falling', { unclear: true }), ['血糖在降，可能是长效的问题。请带着结果找医生，先不要改系数。']],
    ['超过 4.0', { ...ok, capped: true }, [OK_LINE, '超过 4.0 的部分没有算。升这么多，请带着曲线找医生。']],
    ['长效改过', merge('none', { otherHabit: 2 }), ['长效改过，之前测的 2 次不算。']],
  ])('%s', (_, m, lines) => { expect(mergeText(state(m))).toEqual(lines) })
})

describe('needText', () => {
  it('差什么', () => {
    expect(needText('afternoon')).toBe('还要在下午把第 1 步测通过一次，近 14 天内、长效和现在一样。')
    expect(needText('afternoonFail')).toBe('下午不吃不打也在变，更像是长效的问题。请找医生，先不能启用。')
    expect(needText('recentLow')).toBe('近 14 天有过低血糖，先不启用。')
    expect(needText('basalChanged')).toBe('近 5 天记过的长效和现在设置里的不一样，满 5 天再启用。')
    expect(needText('tooMuch')).toBe('早餐打多过，那之前测的不能用，请重新测。')
  })
  it('已经启用、只是不能改大时，不说「先不启用」', () => {
    expect(needText('recentLow', true)).toBe('近 14 天有过低血糖，先不改大。')
    expect(needText('basalChanged', true)).toBe('近 5 天记过的长效和现在设置里的不一样，满 5 天再改大。')
    for (const n of ['afternoon', 'tooMuch'] as const) expect(needText(n, true)).toBe(needText(n))
  })
})

describe('changeText', () => {
  it('启用、改大、改小', () => {
    expect(changeText({ kind: 'enable', dawn: AB })).toEqual({ line: '', action: '启用「早上会升」' })
    expect(changeText({ kind: 'raise', dawn: AB })).toEqual({ line: '最近测的比现在用的多。', action: '改成约升 3.0' })
    expect(changeText({ kind: 'reduce', dawn: LESS }))
      .toEqual({ line: '最近测的比现在用的少，建议改成 8:05 到 12:00 约升 1.9。', action: '改成约升 1.9' })
  })
  it('改小，但测出来一共升的不比现在用的少：写哪个时刻起升得少，不说「比现在用的少」', () => {
    const reduce = (why: DawnWhy) => changeText({ kind: 'reduce', dawn: LESS, why })
    expect(reduce({ at: 600, measured: 1.2, inUse: 1.8 })).toEqual({
      line: '最近测的升得更早：10:00 以后只会再升约 1.2，现在用的是约 1.8。建议按最近测的改。', action: '按最近测的改小',
    })
    expect(reduce({ at: 560, until: 680, measured: 0.5, inUse: 2.3 }).line)
      .toBe('最近测的升得更早：9:20 到 11:20 只会再升约 0.5，现在用的是约 2.3。建议按最近测的改。')
    expect(reduce({ at: 594, measured: 0, inUse: 1.9 }).line)
      .toBe('最近测的升得更早：9:54 以后没有再升，现在用的还会升约 1.9。建议按最近测的改。')
    expect(reduce('other')).toEqual({ line: '最近测的和现在用的对不上。建议按最近测的改。', action: '按最近测的改小' })
  })
  it('改小后不到 1.1，但测出来的不止 1.1：不说「升得不多了」', () => {
    const stop = (why: DawnWhy) => changeText({ kind: 'stop', reason: 'small', why })
    expect(stop({ at: 630, measured: 0.4, inUse: 0.7 })).toEqual({
      line: '最近测的升得更早：10:30 以后只会再升约 0.4，现在用的是约 0.7。改小后就不到 1.1 了，建议停用。', action: '停用「早上会升」',
    })
    expect(stop('other').line).toBe('最近测的和现在用的对不上。改小后就不到 1.1 了，建议停用。')
  })
  it.each([
    ['steady', '最近有一次早上没升，建议停用。'],
    ['falling', '最近有一次早上在降，建议停用，并找医生。'],
    ['unclear', '最近有一次升了又回来，建议停用。'],
    ['small', '升得不多了，建议停用。'],
    ['afternoon', '下午不吃不打也在变，建议停用，并找医生。'],
    ['low', '早上测的时候偏低过，建议停用，并和医生核对。'],
  ] as const)('停用：%s', (reason, line) => {
    expect(changeText({ kind: 'stop', reason })).toEqual({ line, action: '停用「早上会升」' })
  })
})

describe('dawnStatus', () => {
  it.each<[string, DawnState, boolean, string, boolean]>([
    ['没测过', state(merge('none')), false, '还没测，要 2 个早上', false],
    ['测了一次', state(merge('more')), false, '测了 1 次，还要 1 次', false],
    ['测完了', state(ok), false, '✓ 测完了', true],
    ['测完了，等他启用', state(ok, { change: { kind: 'enable', dawn: AB } }), false, '✓ 测完了', true],
    ['升得不多', state(merge('small')), false, '✓ 不用设', true],
    ['稳', state(merge('steady')), false, '✓ 不用设', true],
    ['不是每天', state(merge('notDaily')), false, '不是每天都升', false],
    ['在降', state(merge('falling')), false, '血糖在降', false],
    ['时间差太多', state(merge('short')), false, '还要再测一次', false],
    ['测完了，但早餐打多以前的还挡着：和「请重新测」一致', state(ok, { needs: ['tooMuch'] }), false, '还要再测一次', false],
    ['测完了，但近 5 天的长效不一样：和「满 5 天再启用」一致', state(ok, { needs: ['basalChanged'] }), false, '还不能启用', false],
    ['长效不一样，又要重新测', state(ok, { needs: ['basalChanged', 'tooMuch'] }), false, '还要再测一次', false],
    ['还没测完：长效不一样也写还差几次', state(merge('more'), { needs: ['basalChanged'] }), false, '测了 1 次，还要 1 次', false],
    ['启用以后，因为长效不一样不能改大', state(ok, { larger: true, needs: ['basalChanged'] }), true, '✓ 已启用', true],
    ['该改小', state(ok, { change: { kind: 'reduce', dawn: LESS } }), true, '请核对', false],
    ['该停用', state(merge('steady'), { change: { kind: 'stop', reason: 'steady' } }), true, '请核对', false],
    ['可以改大', state(ok, { larger: true, change: { kind: 'raise', dawn: AB } }), true, '请核对', false],
    ['启用以后，测试还在 14 天内', state(ok), true, '✓ 测完了', true],
    ['启用以后又测的没法比：和「请再测一次」一致', state(ok, { apart: true }), true, '✓ 已启用', true],
    ['启用以后，测试过了 14 天：不能写「还没测」', state(merge('none')), true, '✓ 已启用', true],
    ['启用以后又测了一次，不用改', state(merge('more')), true, '✓ 已启用', true],
  ])('%s', (_, s, inUse, text, done) => {
    expect(dawnStatus(s, inUse ? AB : undefined)).toEqual({ text, done })
  })
})

describe('dawnLines', () => {
  const IN_USE = '现在用的：8:05–12:00 约 3.0'
  it('没启用：测完了，写差什么', () => {
    expect(dawnLines(state(ok, { change: { kind: 'enable', dawn: AB } }), undefined)).toEqual([OK_LINE])
    expect(dawnLines(state(ok, { needs: ['afternoon', 'recentLow'] }), undefined)).toEqual([OK_LINE, needText('afternoon'), needText('recentLow')])
    expect(dawnLines(state(ok, { needs: ['basalChanged'] }), undefined)).toEqual([OK_LINE, '近 5 天记过的长效和现在设置里的不一样，满 5 天再启用。'])
  })
  it('还没测完、不用设时不写差什么；只有早餐打多以前的测试不算了才说明', () => {
    for (const status of ['none', 'steady', 'small', 'notDaily', 'short'] as const) {
      const m = merge(status, { points: pts('485:0.9 720:0') })
      expect(dawnLines(state(m, { needs: ['afternoon', 'basalChanged', 'recentLow'] }), undefined)).toEqual(mergeText(state(m)))
    }
    for (const status of ['none', 'more'] as const) {
      expect(dawnLines(state(merge(status), { needs: ['afternoon', 'tooMuch'] }), undefined)).toEqual([needText('tooMuch')])
    }
  })
  it('启用以后总是写现在用的', () => {
    expect(dawnLines(state(merge('none')), AB)).toEqual([IN_USE])
    expect(dawnLines(state(ok), AB)).toEqual([IN_USE, OK_LINE])
    expect(dawnLines(state(merge('none', { otherHabit: 1 })), AB)).toEqual([IN_USE, '长效改过，之前测的 1 次不算。'])
  })
  it('该改小或停用：只写这一件事，不再写别的数', () => {
    const reduce: DawnChange = { kind: 'reduce', dawn: LESS }
    expect(dawnLines(state(ok, { change: reduce }), AB)).toEqual([IN_USE, changeText(reduce).line])
    expect(dawnLines(state(merge('notDaily', { unclear: true }), { change: { kind: 'stop', reason: 'unclear' } }), AB))
      .toEqual([IN_USE, '最近有一次升了又回来，建议停用。'])
  })
  it('又测的和现在用的没法比：请他从差不多的时间再测；该改小或停用时只写那一件事', () => {
    const APART = '新测的时间和现在用的差得太多，没法比。请从差不多的时间再测一次。'
    expect(dawnLines(state(ok, { apart: true }), AB)).toEqual([IN_USE, OK_LINE, APART])
    expect(dawnLines(state(ok, { apart: true, needs: ['basalChanged', 'recentLow'] }), AB)).toEqual([IN_USE, OK_LINE, APART])
    expect(dawnLines(state(merge('small', { points: pts('300:0.9 540:0') }), { apart: true }), AB)).toEqual([IN_USE, APART])
    const stop: DawnChange = { kind: 'stop', reason: 'afternoon' }
    expect(dawnLines(state(ok, { apart: true, change: stop }), AB)).toEqual([IN_USE, changeText(stop).line])
  })
  it('测出来比现在用的多：条件都够时可以改，不够时写差什么', () => {
    const now = '现在用的：8:05–12:00 约 1.9', more = '最近测的比现在用的多。'
    expect(dawnLines(state(ok, { larger: true, change: { kind: 'raise', dawn: AB } }), LESS)).toEqual([now, OK_LINE, more])
    expect(dawnLines(state(ok, { larger: true, needs: ['recentLow'] }), LESS)).toEqual([now, OK_LINE, more, '近 14 天有过低血糖，先不改大。'])
    expect(dawnLines(state(ok, { larger: true, needs: ['basalChanged'] }), LESS))
      .toEqual([now, OK_LINE, more, '近 5 天记过的长效和现在设置里的不一样，满 5 天再改大。'])
  })
})

describe('dawnDoseLine 和确认框', () => {
  const base: Params = { icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: undefined }
  const on: Params = { ...base, dawn: AB }
  const ctx: Omit<TrialContext, 'now' | 'params' | 'history'> = {
    catalog: resolveCatalog(undefined), targets: effectiveTargets(APP_DEFAULT_TARGETS, true),
    basalHabit: { ...DAWN_HABIT, unitsPerDose: 20 }, penStep: 1, maxBolus: 15,
  }
  const dose = (from: Params, to: Params, over: Partial<typeof ctx> = {}, day = NOW) => dawnDoseLine(from, to, { ...ctx, ...over }, day, 'aspart')

  it('启用前后，同样一顿早餐的参考剂量', () => {
    expect(dose(base, on)).toBe('同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量从约 2–3 单位变成约 3–4 单位。')
    expect(dose(on, base)).toBe('同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量从约 3–4 单位变成约 2–3 单位。')
    expect(dose(base, on, {}, at(30, 0, 5))).toBe(dose(base, on)) // 只看是哪一天
  })
  it('现在的一边算上早餐系数；两边一样时写不变', () => {
    expect(dose({ ...base, icrBreakfast: 9 }, on)).toBe('同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量不变，约 3–4 单位。')
  })
  it('只有一档时不写范围', () => {
    expect(dose(base, on, { targets: { ...ctx.targets, bandLow: 8.6, bandHigh: 8.9 } }))
      .toBe('同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量从约 2 单位变成约 4 单位。')
  })
  it('有一边没有范围：不写', () => {
    // 安全下限很高时，不打也会低
    expect(dose(base, on, { targets: { ...ctx.targets, hypo: 9 } })).toBe('')
  })

  const lines = (from: Params, to: Params, observing = false) => confirmLines({ from, to, ctx, day: NOW, insulinId: 'aspart', observing })
  it('启用', () => {
    expect(lines(base, dawnAfter(base, { kind: 'enable', dawn: AB }))).toEqual([
      '8:05 到 12:00 约升 3.0，之后都这样算进预测。',
      '同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量从约 2–3 单位变成约 3–4 单位。',
      '保存后马上生效。请先和医生核对。',
    ])
    const breakfast = { ...base, icrBreakfast: 9 }, to = dawnAfter(breakfast, { kind: 'enable', dawn: AB })
    expect(to).toEqual(on)
    expect(lines(breakfast, to, true)).toEqual([
      '8:05 到 12:00 约升 3.0，之后都这样算进预测。',
      '早餐碳水系数 9 → 12.5（和全天一样）',
      '同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量不变，约 3–4 单位。',
      '保存后马上生效。请先和医生核对。',
      '保存后会结束候选观察。',
    ])
  })
  it('改小、改大：写现在的和改完的', () => {
    const less = dawnAfter(on, { kind: 'reduce', dawn: rise('485:1.1 720:0') })
    expect(lines(on, less)).toEqual([
      '早上会升 8:05–12:00 约 3.0 → 8:05–12:00 约 1.1，之后都这样算进预测。',
      '同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量从约 3–4 单位变成约 2–3 单位。',
      '保存后马上生效。请先和医生核对。',
    ])
    expect(lines(less, on)[0]).toBe('早上会升 8:05–12:00 约 1.1 → 8:05–12:00 约 3.0，之后都这样算进预测。')
  })
  it('一共升的一样、只是升得更早：写哪个时刻变了', () => {
    const early = dawnAfter(on, { kind: 'reduce', dawn: rise('485:3 540:2 600:0.9 660:0.2 720:0') })
    expect(lines(on, early)[0]).toBe('早上会升一共还是约 3.0，但 10:00 以后还会升的从约 1.8 变成约 0.9，之后都这样算进预测。')
  })
  it('停用', () => {
    expect(dawnAfter(on, { kind: 'stop' })).toEqual(base)
    expect(lines(on, base, true)).toEqual([
      '停用后，预测不再算早上会升的部分。',
      '早餐和全天用同一个碳水系数 12.5。',
      '同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量从约 3–4 单位变成约 2–3 单位。',
      '保存后马上生效。请先和医生核对。',
      '保存后会结束候选观察。',
    ])
  })
})

const fasting = (day: number, startMin: number, [startBg, ...readings]: number[], over: Partial<CalibTest> = {}): CalibTest => ({
  kind: 'dawn', insulinId: 'aspart', startedAt: at(day, 0, startMin), dueAt: at(day, 0, startMin) + 4 * HOUR,
  finishedAt: at(day, 0, startMin) + 4 * HOUR, startBg: startBg!, readings, basal: DAWN_HABIT, status: 'done', ...over,
})

describe('又测的升得更多、只是升得更早：不说「比现在用的少」', () => {
  const EARLY = [6, 7.6, 8.8, 9.5, 9.9]
  it.each<[string, DawnRise, CalibTest[], string[], string]>([
    ['8:05 起升 3.9', AB, [fasting(29, 485, EARLY)],
      ['现在用的：8:05–12:00 约 3.0', '最近测的升得更早：10:00 以后只会再升约 1.2，现在用的是约 1.8。建议按最近测的改。'],
      '早上会升一共还是约 3.0，但 10:00 以后还会升的从约 1.8 变成约 1.2，之后都这样算进预测。'],
    ['8:20 起升 3.9', AB, [fasting(29, 500, EARLY)],
      ['现在用的：8:05–12:00 约 3.0', '最近测的升得更早：10:00 以后只会再升约 1.5，现在用的是约 1.8。建议按最近测的改。'],
      '早上会升 8:05–12:00 约 3.0 → 8:20–11:20 约 2.9，之后都这样算进预测。'],
    ['两次都超过 4.0', DAWN, [fasting(28, 495, [6, 8.9, 10.4, 11.2, 11.7]), fasting(29, 490, [6, 7.8, 9.3, 9.9, 10.3])],
      ['现在用的：8:00–12:00 约 3.7', '最近测的升得更早：10:00 以后只会再升约 1.3，现在用的是约 2.7。建议按最近测的改。',
        '超过 4.0 的部分没有算。升这么多，请带着曲线找医生。'],
      '早上会升 8:00–12:00 约 3.7 → 8:15–12:00 约 3.5，之后都这样算进预测。'],
  ])('%s', (_, inUse, tests, lines, dialog) => {
    const s = dawnState({ tests, now: NOW, habit: DAWN_HABIT, current: inUse, afternoon: 'pass', recentLow: false })
    expect(dawnLines(s, inUse)).toEqual(lines)
    if (s.change?.kind !== 'reduce') throw new Error('应该建议改小')
    expect(changeText(s.change).action).toBe('按最近测的改小')
    const from: Params = { icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: inUse }, to = dawnAfter(from, s.change)
    expect(to.dawn).toEqual({ points: s.change.dawn.points, basal: DAWN_HABIT }) // 原因不带进系数
    const ctx = { catalog: resolveCatalog(undefined), targets: APP_DEFAULT_TARGETS, basalHabit: DAWN_HABIT, penStep: 1, maxBolus: 15 }
    expect(confirmLines({ from, to, ctx, day: NOW, insulinId: 'aspart', observing: false })[0]).toBe(dialog)
  })
})

/** 把各种测试、条件都组合一遍：不管哪种情况，状态字、说明和按钮都不能互相矛盾 */
describe('所有情况下说法一致', () => {
  const KINDS: [name: string, values: number[], over?: Partial<CalibTest>][] = [
    ['升 3.7', [6.1, 6.7, 7.1, 9.4, 9.8]], ['升得早', [6, 7.9, 8.8, 9.1, 9.7]], ['升得晚', [6, 6.1, 6.2, 6.6, 9.6]], ['升 1.4', [6, 6.7, 7, 7.2, 7.4]], ['一小时升完', [6, 7.6, 7.6, 7.6, 7.6]],
    ['升 4.6', [6, 7, 8.5, 10, 10.6]], ['稳', [6, 6.5, 6.2, 5.5, 6.9]], ['降', [8, 7, 6.5, 6.4, 6.3]], ['升过又回来', [6, 7.5, 8, 7, 6.5]],
    ['偏低', [6, 5, 3.6, 6, 6], { status: 'void', voidReason: 'low' }], ['长效不同', [6, 7, 8, 9, 9.5], { basal: { ...DAWN_HABIT, unitsPerDose: 8 } }],
  ]
  const STARTS = [[480, 485, 480], [480, 570, 450], [480, 540, 540], [500, 440, 495]]
  // 最后一条 9:30 就升完：和 7:30 以后开始的，都有的时间不满 2 小时，没法比
  const IN_USE = [undefined, AB, rise('485:1.4 600:0.9 720:0'), rise('480:3.7 540:3.1 600:2.7 660:0.4 720:0'), rise('330:2.5 450:1 570:0')]
  const FACTS: [afternoon: DawnFacts['afternoon'], recentLow: boolean, tooMuchAt?: number, basalChanged?: boolean][] = [
    ['pass', false], ['pass', true], ['none', false], ['fail', false], ['none', true], ['pass', false, at(27, 13)],
    ['pass', false, undefined, true], ['none', true, at(27, 13), true],
  ]
  const cases: { name: string; tests: CalibTest[]; s: DawnState; inUse: DawnRise | undefined; basalChanged: boolean }[] = []
  for (const starts of STARTS) for (let i = -1; i < KINDS.length; i++) for (let j = -1; j < KINDS.length; j++) for (let k = -1; k < KINDS.length; k++) {
    if ((i < 0 && j >= 0) || (j < 0 && k >= 0)) continue
    const picked = [i, j, k].filter(x => x >= 0).map(x => KINDS[x]!)
    const tests = picked.map(([, values, over], n) => fasting(26 + n, starts[n]!, values, over))
    for (const inUse of IN_USE) for (const [afternoon, recentLow, tooMuchAt, basalChanged = false] of FACTS) {
      cases.push({
        name: [...picked.map(p => p[0]), starts, inUse && dawnSpan(inUse), afternoon, recentLow, tooMuchAt, basalChanged].join(' | '),
        tests, s: dawnState({ tests, now: NOW, habit: DAWN_HABIT, current: inUse, afternoon, recentLow, tooMuchAt, basalChanged }), inUse, basalChanged,
      })
    }
  }
  /** 改小、停用的几种说法 */
  const reason = ({ change }: DawnState): string | undefined => {
    if (change?.kind !== 'reduce' && change?.kind !== 'stop') return undefined
    const { why } = change
    return [change.kind, change.kind === 'stop' ? change.reason : '', !why ? '' : why === 'other' ? '对不上' : why.until ? '更早，有结束' : '更早'].filter(Boolean).join(' ')
  }
  it('组合里每种结果、每种改法、每种差的条件都出现过', () => {
    const seen = new Set(cases.flatMap(({ s }) => [s.merge.status, s.change?.kind, s.larger && !s.change ? 'larger' : undefined, s.apart && `apart ${s.merge.status}`, ...s.needs, reason(s)]))
    const expected: string[] = ['none', 'more', 'steady', 'notDaily', 'falling', 'short', 'small', 'ok', 'enable', 'raise', 'larger', 'apart ok', 'apart small',
      ...(['afternoon', 'afternoonFail', 'basalChanged', 'recentLow', 'tooMuch'] satisfies DawnNeed[]),
      'reduce', 'reduce 更早', 'reduce 更早，有结束', 'reduce 对不上',
      ...['steady', 'falling', 'unclear', 'small', 'small 更早', 'afternoon', 'low'].map(r => 'stop ' + r)]
    expect(expected.filter(x => !seen.has(x))).toEqual([])
  })

  // 下面按读数另外算一遍，不用引擎合起来的结果
  const first = (t: CalibTest) => (t.startedAt - at(new Date(t.startedAt).getDate(), 0)) / 60_000
  const read = (t: CalibTest, min: number): number => {
    const v = [t.startBg, ...t.readings!], h = (min - first(t)) / 60, i = Math.min(3, Math.floor(h))
    return v[i]! + (v[i + 1]! - v[i]!) * (h - i)
  }
  /** 改小看的那几次：都测到的时间满 3 小时就一起看，不然一次一次看 */
  function groups(tests: CalibTest[]) {
    const used = tests.filter(t => t.status === 'done' && t.basal === DAWN_HABIT).slice(-3)
    const make = (g: CalibTest[]) => {
      const from = Math.max(...g.map(first)), to = Math.min(...g.map(first)) + 240
      /** 升得最少的那次，从 min 到测完升了多少 */
      const after = (min: number) => Math.min(...g.map(t => read(t, to) - read(t, min)))
      // 开始得早的那次，之前的读数也算
      const total = Math.min(after(from), ...g.flatMap(t => [0, 1, 2, 3].map(i => first(t) + i * 60).filter(m => m < from).map(m => read(t, to) - read(t, m))))
      return { from, to, tests: g, after, total }
    }
    const all = make(used)
    return all.to - all.from >= 180 ? [all] : used.map(t => make([t]))
  }
  /** 改小、停用的那句话，和读数对得上 */
  function trueToReadings(line: string, tests: CalibTest[], inUse: DawnRise): boolean {
    const left = (min: number) => dawnLeft(inUse.points, min)
    const minute = (clock: string) => { const [h, m] = clock.split(':').map(Number); return h! * 60 + m! }
    const close = (shown: number, real: number) => Math.abs(shown - real) < 0.051
    const early = /升得更早：(\S+) (?:以后|到 (\S+) )(?:只会再升约 (\S+)，现在用的是约|没有再升，现在用的还会升约) (\d\.\d)。/.exec(line)
    return groups(tests).some(g => {
      const current = left(g.from) - left(g.to)
      const less = g.total < current - 1e-9
      if (line.startsWith('最近测的比现在用的少')) return less
      if (line.startsWith('升得不多了')) return g.total < 1.2
      // 不说「少」的，真的不少（相差 0.1 以内算一样，往小取又差不到 0.1）
      if (g.total < current - 0.2) return false
      if (line.startsWith('最近测的和现在用的对不上')) return true
      if (!early) return false
      const from = minute(early[1]!), to = early[2] ? minute(early[2]) : g.to
      return to === g.to && close(Number(early[3] ?? 0), Math.max(0, g.after(from))) && close(Number(early[4]), left(from) - left(to))
        && Number(early[3] ?? 0) < Number(early[4])
        // 没写到几点的，现在用的到那时也升完了
        && (early[2] !== undefined || left(g.to) < 0.05)
        // 在那以前升得比现在用的多，才是升得更早
        && g.tests.some(t => read(t, from) - read(t, g.from) > left(g.from) - left(from))
    })
  }
  it('没有矛盾的说法', () => {
    const wrong: string[] = []
    const check = (name: string, rule: string, holds: boolean) => { if (!holds) wrong.push(`${rule}：${name}`) }
    for (const { name, tests, s, inUse, basalChanged } of cases) {
      const { text, done } = dawnStatus(s, inUse), lines = dawnLines(s, inUse), all = [text, ...lines].join('\n')
      check(name, '没有坏掉的数', !/undefined|NaN|约升 0\.0/.test(all))
      check(name, '每句只写一次', new Set(lines).size === lines.length)
      check(name, '说测完了就不再要他测，也不用再等', !(text === '✓ 测完了' && /再测|重新测|满 5 天/.test(all)))
      check(name, '说还不能启用，就写着要等，也没有按钮', text !== '还不能启用' || (!inUse && !done && !s.change && all.includes('满 5 天再启用')))
      check(name, '近 5 天的长效不一样，不能启用和改大', !basalChanged || (s.change?.kind !== 'enable' && s.change?.kind !== 'raise'))
      check(name, '说不用设就没有按钮', !(text === '✓ 不用设' && s.change))
      check(name, '该核对时不打勾，也写明原因', !(s.change && s.change.kind !== 'enable') || (text === '请核对' && !done && lines.length > 1))
      check(name, '测完了又不能启用，要说差什么', !(!inUse && s.merge.status === 'ok' && !s.change) || lines.length > 1)
      // 都测到的时间，和现在用的有多少是重叠的：按读数的钟点另外算
      const used = s.merge.points, shared = inUse && used
        ? Math.min(used.at(-1)!.min, inUse.points.at(-1)!.min) - Math.max(used[0]!.min, inUse.points[0]!.min) : NaN
      check(name, '没法比就说没法比，能比的不说', all.includes('没法比') === (shared < 120 && !s.change))
      check(name, '写了两个数，又没有按钮：要么一样，要么说为什么',
        !(inUse && s.merge.status === 'ok' && !s.change) || shared >= 120 || lines.length > 2)
      if (inUse) {
        check(name, '先写现在用的', lines[0] === `现在用的：${dawnSpan(inUse)}`)
        check(name, '已经启用了，不说不用设、不启用、还没测', !/不用设|不启用|不能启用|还没测/.test(all))
      } else check(name, '没启用，不说现在用的、停用', !/现在用的|停用|改大/.test(all))
      // 写出来的数要对得上说法
      const now = inUse?.points[0]!.left ?? NaN
      const [, less] = /比现在用的少，建议改成 .+ 约升 (.+)。/.exec(all) ?? []
      if (less) check(name, '说改小就真的变小', Number(less) < now)
      const { change } = s
      if (inUse && (change?.kind === 'reduce' || (change?.kind === 'stop' && change.reason === 'small'))) {
        check(name, '改小的原因和读数对得上', trueToReadings(changeText(change).line, tests, inUse))
      }
      if (all.includes('比现在用的多')) check(name, '说比现在多就真的多', s.merge.points![0]!.left > now)
    }
    expect(wrong.slice(0, 5)).toEqual([])
  })
})
