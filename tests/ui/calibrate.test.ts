import { describe, expect, it } from 'vitest'
import {
  basalNotes, bgHint, blockText, causeText, durationText, guide, KIND_NAME, KIND_PURPOSE, lowJustNow, paramLine, readingClocks, saveLabel,
  skippedDawnText, stepStatus, testLine, untilText,
} from '../../src/ui/calibrate'
import type { CalibKind, CalibResult, CalibTest } from '../../src/engine/calibrate'
import { APP_DEFAULT_TARGETS } from '../../src/engine/params'

const NOW = new Date(2026, 0, 5, 12, 0).getTime(), MIN = 60_000, HOUR = 60 * MIN
const T = APP_DEFAULT_TARGETS
const more = (count: number) => ({ status: 'more' as const, count })
const result = (over: Partial<CalibResult> = {}): CalibResult =>
  ({ basal: 'pass', icr: more(0), isf: more(0), unusable: { meal: 0, correction: 0 }, skippedBreakfast: 0,
    skippedDawn: { meal: 0, correction: 0 }, ...over })

describe('calibrate copy', () => {
  it('untilText names the day when it is not today', () => {
    expect(untilText(NOW + HOUR, NOW)).toBe('13:00')
    expect(untilText(NOW + 20 * HOUR, NOW)).toBe('明天 08:00')
    expect(untilText(NOW + 48 * HOUR, NOW)).toBe('01-07 12:00')
  })
  it('durationText', () => {
    expect(durationText(200 * MIN)).toBe('3 小时 20 分')
    expect(durationText(120 * MIN)).toBe('2 小时')
    expect(durationText(20.2 * MIN)).toBe('21 分')
  })
  it('blockText says why and when', () => {
    expect(blockText({ code: 'bolusActive', until: NOW + HOUR }, NOW)).toBe('还有短效没起完作用，13:00 以后再测')
    expect(blockText({ code: 'lowRecent', until: NOW + 20 * HOUR }, NOW)).toBe('24 小时内有过低血糖，这时测不准也不安全，明天 08:00 以后再测')
    expect(blockText({ code: 'overnight', until: NOW + 13 * HOUR }, NOW)).toBe('现在开始要到明天 01:00 才结束，睡着后没法看血糖，换白天测')
    expect(blockText({ code: 'basalFailed' }, NOW)).toBe('第 1 步「看长效稳不稳」没通过，这时测不准。下午再测一次第 1 步，通过了再来')
    expect(blockText({ code: 'basalOff' }, NOW)).toBe('长效漏打了或没有记，或者最近打的时间、剂量和平时不一样，等恢复正常再测')
    expect(blockText({ code: 'breakfast', until: NOW - HOUR }, NOW - 3 * HOUR))
      .toBe('早餐用的是单独的系数，测全天系数请等到 11:00 以后')
  })
  it('blockText：和早上会升有关的几种', () => {
    const at = (day: number, h: number, m = 0) => new Date(2026, 0, day, h, m).getTime()
    expect(blockText({ code: 'notAfternoon', until: at(5, 11) }, at(5, 9)))
      .toBe('上午血糖自己可能会升，看不出长效稳不稳，11:00 以后再测。早上不吃饭的话，可以先做第 2 步')
    expect(blockText({ code: 'fastedToday', until: at(6, 11) }, NOW)).toBe('今天早上已经空腹测过了，换一天再测')
    expect(blockText({ code: 'dawnHours', until: at(6, 5) }, NOW)).toBe('这一步要在 5:00–9:59 之间开始，明天 05:00 以后再来')
    expect(blockText({ code: 'dawnHours', until: at(5, 5) }, at(5, 4))).toBe('这一步要在 5:00–9:59 之间开始，05:00 以后再来')
    expect(blockText({ code: 'basalChanged' }, NOW))
      .toBe('近 5 天记过的长效，和现在设置里的种类、时间或剂量不一样。作用要几天才稳定，满 5 天再测')
    expect(blockText({ code: 'dawnWindow', until: NOW }, at(5, 9))).toBe('早上血糖自己可能会升，这时测不准，12:00 以后再测')
  })
  it('bgHint names the range; a real low says treat it first', () => {
    expect(bgHint('basal', 6, 'flat', T)).toBe('起点要在 6.5–10.0 之间，现在偏低，今天先不测')
    expect(bgHint('meal', 11, 'flat', T)).toBe('起点要在 6.5–10.0 之间，现在偏高，等降下来再测')
    expect(bgHint('correction', 9, 'flat', T)).toBe('等血糖自然偏高（11.0–16.0）时再测，不要为了测试故意升高血糖')
    expect(bgHint('correction', 18, 'flat', T)).toBe('血糖太高了，先按医生教的办法处理，并查酮体，今天不测')
    expect(bgHint('basal', 8, 'up', T)).toBe('血糖还在变，等走平了再开始')
    expect(bgHint('basal', 3.5, 'flat', T)).toBe('当前低血糖：先吃 15 克快糖，15 分钟后复测')
    expect(bgHint('basal', 8, 'flat', T)).toBe('')
  })
  it('bgHint：早上那一步起点可以低一点，缓慢向上也能开始', () => {
    expect(bgHint('dawn', 6.1, 'up', T)).toBe('')
    expect(bgHint('dawn', 5.4, 'flat', T)).toBe('起点要在 5.5–10.0 之间，现在偏低，今天先不测')
    for (const trend of ['upFast', 'down', 'downFast'] as const) {
      expect(bgHint('dawn', 6.1, trend, T)).toBe('血糖还在变，等走平或慢慢上升时再开始')
    }
  })
  it('stepStatus', () => {
    expect(stepStatus('basal', result({ basal: 'none' }))).toEqual({ text: '还没测', done: false })
    expect(stepStatus('basal', result())).toEqual({ text: '✓ 通过', done: true })
    expect(stepStatus('basal', result({ basal: 'fail' }))).toEqual({ text: '没通过', done: false })
    expect(stepStatus('basal', result({ basal: 'retest' }))).toEqual({ text: '下午再测一次', done: false })
    expect(stepStatus('meal', result())).toEqual({ text: '还没测，要 2 次', done: false })
    expect(stepStatus('meal', result({ icr: more(1) })).text).toBe('测了 1 次，还要 1 次')
    expect(stepStatus('meal', result({ icr: more(2) })).text).toBe('测了 2 次，差得有点多，再加 1 次')
    expect(stepStatus('correction', result({ isf: { status: 'ok', count: 2, value: 2, low: 1.8, high: 2.2 } }))).toEqual({ text: '✓ 测完了', done: true })
    expect(stepStatus('correction', result({ isf: { status: 'scattered', count: 5 } }))).toEqual({ text: '测了 5 次都对不上', done: true })
  })
  it('paramLine gives a range, never a lone precise number', () => {
    expect(paramLine('icr', { status: 'ok', count: 2, value: 11, low: 9.9, high: 12.1 }, 12.5)).toBe('碳水系数约 10–12（现在 12.5）')
    expect(paramLine('isf', { status: 'ok', count: 2, value: 2.2, low: 1.98, high: 2.42 }, 2.5)).toBe('敏感系数约 2.0–2.4（现在 2.5）')
    expect(paramLine('isf', more(1), 2.5)).toBe('敏感系数还没测完，先保持 2.5')
    expect(paramLine('isf', { status: 'scattered', count: 5 }, 2.5)).toBe('敏感系数测不出稳定的数，先保持 2.5')
  })
  it('saveLabel', () => { expect(saveLabel({ icr: 11, isf: 2.2 })).toBe('保存：碳水系数 11、敏感系数 2.2') })
  it('testLine', () => {
    const base: CalibTest = { kind: 'meal', insulinId: 'aspart', startedAt: NOW, dueAt: NOW + 5 * HOUR, startBg: 8, units: 4, carbs: 45, status: 'done', endBg: 9.4 }
    expect(testLine(base)).toBe('01-05 12:00　45 克、4 单位：8.0 → 9.4')
    expect(testLine({ ...base, kind: 'correction', carbs: undefined, startBg: 13 })).toBe('01-05 12:00　4 单位：13.0 → 9.4')
    expect(testLine({ ...base, kind: 'basal', units: undefined, carbs: undefined, minBg: 7, maxBg: 9, endBg: undefined })).toBe('01-05 12:00　起点 8.0，期间 7.0–9.0')
    expect(testLine({ ...base, status: 'void', voidReason: 'low' })).toBe('01-05 12:00　中途偏低，停了')
    expect(testLine({ ...base, status: 'void', voidReason: 'interfered' })).toBe('01-05 12:00　有干扰，不算')
    expect(testLine({ ...base, status: 'void', voidReason: 'cancelled' })).toBe('01-05 12:00　取消了')
    // 设计第 1 节的例子
    const dawn: CalibTest = { kind: 'dawn', insulinId: 'aspart', startedAt: new Date(2026, 11, 27, 8).getTime(), dueAt: new Date(2026, 11, 27, 12).getTime(),
      startBg: 6.1, readings: [6.7, 7.1, 9.4, 9.8], status: 'done' }
    expect(testLine(dawn)).toBe('12-27 08:00　6.1 → 6.7、7.1、9.4、9.8')
    // 点了「偏低了」才是停了；测完才填、补记的没有停过
    expect(testLine({ ...dawn, status: 'void', voidReason: 'low' })).toBe('12-27 08:00　中途偏低，不算')
    expect(testLine({ ...dawn, status: 'void', voidReason: 'low', readings: undefined })).toBe('12-27 08:00　中途偏低，停了')
  })
  it('causeText', () => {
    for (const c of ['dose', 'meal', 'exercise', 'basal', 'record', 'user'] as const) expect(causeText(c)).toContain('这次不算')
    expect(causeText('basal')).toBe('期间的长效没按平时的时间和剂量打，这次不算，改天再测一次')
  })
  it('第 1 步的说明：没通过、要下午再测、因为第 2 步而没通过或算通过', () => {
    const fail = '不吃不打时血糖也在变，可能是长效的问题，这时测系数不准。请带着这个结果找医生，先不要改系数。如果当天有特殊情况，可以换一天再测。'
    expect(basalNotes('none', 'none')).toEqual([])
    expect(basalNotes('pass', 'pass')).toEqual([])
    expect(basalNotes('fail', 'fail')).toEqual([fail])
    expect(basalNotes('retest', 'retest')).toEqual(['这次是上午测的，下午再测一次才看得出是不是长效的问题。'])
    for (const alone of ['none', 'pass', 'retest'] as const) {
      expect(basalNotes('fail', alone)).toEqual(['第 2 步早上测的时候血糖降过或偏低，所以这一步也算没通过。', fail])
    }
    for (const alone of ['none', 'retest'] as const) expect(basalNotes('pass', alone)).toEqual(['第 2 步早上测出来是稳的，这一步就算通过。'])
    expect(basalNotes('fail', 'fail', true)).toEqual(['上次在这一步偏低停过，所以算没通过。', fail])
  })
  it('skippedDawnText', () => { expect(skippedDawnText(2)).toBe('有 2 次是在早上血糖可能会升的时段测的，没有算进系数') })
  it('readingClocks：从开始时刻算，满 1、2、3、4 小时', () => {
    expect(readingClocks(new Date(2026, 0, 5, 7, 30).getTime())).toEqual(['8:30', '9:30', '10:30', '11:30'])
  })
  describe('lowJustNow：要不要写先补糖', () => {
    const aborted: CalibTest = { kind: 'dawn', insulinId: 'aspart', startedAt: NOW - 4 * HOUR, dueAt: NOW, startBg: 6, status: 'void', voidReason: 'low', finishedAt: NOW - HOUR }
    /** 测完才填的，finishedAt 是第一次低的那一刻 */
    const filled = (...readings: number[]): CalibTest => ({ ...aborted, readings, finishedAt: NOW - 2 * HOUR })
    const show = (t: CalibTest, now = NOW + 5 * MIN, bg: { time: number; value: number }[] = []) => lowJustNow(t, bg, 5, now)
    it('点按钮停的：1 小时内', () => {
      expect(show(aborted, NOW - MIN)).toBe(true)
      expect(show(aborted, NOW)).toBe(false)
      expect(show({ ...aborted, voidReason: 'cancelled' }, NOW - MIN)).toBe(false)
      expect(show({ ...aborted, status: 'done', voidReason: undefined, readings: [6, 6, 6, 4] }, NOW)).toBe(false)
    })
    it('测完才填的：最后知道的血糖还偏低才写，也只写 1 小时', () => {
      expect(show(filled(5, 3.6, 5, 4.4))).toBe(true)
      expect(show(filled(5, 3.6, 5, 5))).toBe(false)
      expect(show(filled(5, 3.6, 5, 4.4), NOW + HOUR)).toBe(false)
      expect(show(filled(5, 3.6, 5, 4.4), NOW + 7 * 24 * HOUR)).toBe(false) // 补记前几天的
    })
    it('后来又手记过：看最后一条', () => {
      expect(show(filled(5, 3.6, 5, 4.4), NOW + 20 * MIN, [{ time: NOW + 10 * MIN, value: 6.2 }])).toBe(false)
      expect(show(filled(5, 3.6, 5, 5.2), NOW + 20 * MIN, [{ time: NOW + 10 * MIN, value: 4.1 }])).toBe(true)
      expect(show(filled(5, 3.6, 5, 4.4), NOW + 20 * MIN, [{ time: NOW - 10 * MIN, value: 6.2 }])).toBe(true)
    })
  })
  describe('每一步怎么测', () => {
    const rapid = { hours: 5, bolusHours: 5, mealDelay: 0, targets: T }
    const regular = { hours: 7, bolusHours: 7, mealDelay: 30, targets: T }
    const steps = (k: CalibKind, a: Parameters<typeof guide>[1]) => guide(k, a).steps.join('\n')

    it('名字直接说出测什么', () => {
      expect(KIND_NAME).toEqual({ basal: '看长效稳不稳', dawn: '看早上会升多少', meal: '测碳水系数', correction: '测敏感系数' })
    })
    it('都有带钟点的例子、怎么算结果、什么时候停', () => {
      expect(steps('basal', { ...rapid, hours: 4 })).toContain('比如 12:00 开始，16:00 回来')
      expect(steps('basal', { ...regular, hours: 4 })).toContain('比如 14:00 开始，18:00 回来')
      expect(steps('meal', rapid)).toContain('12:00 开始，17:00 回来')
      expect(steps('meal', regular)).toContain('14:00 开始，21:00 回来')
      expect(steps('correction', rapid)).toContain('14:00 开始，19:00 回来')
      expect(steps('meal', { ...rapid, hours: 5.5, bolusHours: 5.5 })).toContain('12:30 开始，18:00 回来')
      for (const k of ['basal', 'dawn', 'meal', 'correction'] as const) {
        const g = guide(k, rapid)
        expect(g.steps.length, k).toBeGreaterThanOrEqual(4)
        expect(g.result, k).toMatch(k === 'dawn' ? /测 2 个早上/ : /测 [12] 次/)
      }
    })
    it('偏低才去补糖；没偏低但不舒服或一直往高走是取消，不会叫人吃糖', () => {
      for (const k of ['basal', 'dawn', 'meal', 'correction'] as const) {
        const { stop } = guide(k, rapid)
        const sugar = stop.filter(s => s.includes('偏低了，停止并补糖')), cancel = stop.filter(s => s.includes('取消这次'))
        expect(sugar, k).toHaveLength(1)
        expect(sugar[0], k).toContain('低于 5.0')
        expect(sugar[0], k).not.toContain('不舒服')
        expect(cancel, k).toHaveLength(1)
        expect(cancel[0], k).toContain('不舒服')
        expect(cancel[0], k).toContain('高于 13.9')
        expect(cancel[0], k).not.toMatch(/补糖|快糖/)
      }
    })
    it('测碳水系数的例子不会要人天没亮就打针，也不会排到 23:00 以后', () => {
      expect(steps('meal', rapid)).toContain('早饭那一针要在 7:00 以前打')
      expect(steps('meal', regular)).toContain('早饭那一针要在 7:00 以前打')
      const long = steps('meal', { ...rapid, hours: 10, bolusHours: 10 })
      expect(long).toContain('13:00 开始，23:00 回来')
      expect(long).not.toContain('早饭那一针')
    })
    it('开始条件写全：没吃东西、上一针过了多久、血糖范围跟着设置走', () => {
      for (const k of ['basal', 'dawn', 'meal', 'correction'] as const) {
        expect(steps(k, rapid), k).toContain('3 小时没吃东西')
        expect(steps(k, rapid), k).toContain('上一针短效已过 5 小时')
        expect(steps(k, rapid), k).toContain('24 小时内没有低血糖')
        expect(steps(k, regular), k).toContain('上一针短效已过 7 小时')
      }
      expect(steps('basal', rapid)).toContain('6.5–10.0')
      expect(steps('meal', { ...rapid, targets: { ...T, safeLow: 5.5 } })).toContain('7.0–10.0')
      expect(steps('correction', rapid)).toContain('11.0–16.0')
    })
    it('测碳水系数：打完什么时候吃按短效种类，并提醒不是食物重量', () => {
      expect(steps('meal', rapid)).toContain('然后马上吃')
      expect(steps('meal', regular)).toContain('等 30 分钟再吃')
      expect(steps('meal', rapid)).toContain('不是食物的重量')
    })
    it('测敏感系数：最晚几点开始按时长算，例子不会超过 23:00', () => {
      expect(steps('correction', rapid)).toContain('最晚 18:00 开始')
      expect(steps('correction', regular)).toContain('最晚 16:00 开始')
      expect(steps('correction', { ...rapid, hours: 10, bolusHours: 10 })).toContain('13:00 开始，23:00 回来')
      expect(steps('correction', rapid)).toContain('不要为了测试故意吃多')
    })
    it('看长效改在下午测：早饭的短效要先起完作用', () => {
      const text = steps('basal', { ...rapid, hours: 4 })
      expect(text).toContain('选一个下午，午饭先不吃')
      expect(text).not.toContain('早饭先不吃')
      expect(text).toContain('早饭打过短效的，要等它起完作用：12:00 开始的话，那一针要在 7:00 以前打')
      expect(steps('basal', { ...regular, hours: 4 })).toContain('14:00 开始的话，那一针要在 7:00 以前打')
      const long = steps('basal', { hours: 4, bolusHours: 13, mealDelay: 0, targets: T })
      expect(long).toContain('19:00 开始，23:00 回来')
      expect(long).not.toContain('那一针要在')
    })
    it('早上会升的人：第 1、3 步要等那段时间过了；同一天做了第 2 步，第 1 步换一天', () => {
      const wait = '早上血糖会自己升的，要等那段时间过了再开始，可能比例子里的时间晚一点。'
      for (const a of [rapid, regular]) for (const k of ['basal', 'meal'] as const) expect(steps(k, a), k).toContain(wait)
      expect(steps('dawn', rapid)).not.toContain(wait)
      expect(steps('basal', rapid)).toContain('当天早上做完了第 2 步的，换一天再测。')
      expect(steps('dawn', rapid)).toContain('做完的当天不能再测第 1 步，下午那次换一天。')
    })
    it('看早上会升多少：起点、趋势、4 个钟点、两个早上怎么算', () => {
      const text = steps('dawn', { ...rapid, hours: 4 }), { result } = guide('dawn', { ...rapid, hours: 4 })
      for (const part of ['5.5–10.0', '比如 8:00 开始，12:00 回来', '9:00、10:00、11:00、12:00', '5:00–9:59', '长效照平时的时间和剂量打']) expect(text).toContain(part)
      expect(text).toContain('不打短效')
      expect(result).toContain('按升得少的算')
      expect(result).toContain('找医生')
      expect(text + result).not.toMatch(/加量|减量|\d+ 单位/)
    })
    it('测敏感系数：没做过第 2 步的，等到 11:00 以后', () => {
      for (const a of [rapid, regular]) expect(steps('correction', a)).toContain('没做过第 2 步的，11:00 以后再测')
    })
    it('用途里说清第 1 步什么时候要做', () => {
      expect(KIND_PURPOSE.basal).toBe('不吃东西也不打短效时，血糖应该基本不动。拿不准长效稳不稳，就先测这一步，长效稳了后面几步才测得准。')
      expect(KIND_PURPOSE.dawn).toBe('早上不吃不打，血糖自己也可能升。测出升多少，早餐的剂量就能把这部分算进去。')
    })
    it('长效那一步不提该打多少，没通过先找医生', () => {
      const g = guide('basal', { ...rapid, hours: 4 })
      expect(g.steps.join('') + g.result).not.toMatch(/加量|减量|\d+ 单位/)
      expect(g.result).toContain('比如开始是 8.0，中间一直在 6.9–9.1')
      expect(g.result).toContain('找医生')
    })
  })
})
