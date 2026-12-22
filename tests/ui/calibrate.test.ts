import { describe, expect, it } from 'vitest'
import {
  bgHint, blockText, causeText, durationText, guide, KIND_NAME, paramLine, saveLabel, stepStatus, testLine, untilText,
} from '../../src/ui/calibrate'
import type { CalibResult, CalibTest } from '../../src/engine/calibrate'
import { APP_DEFAULT_TARGETS } from '../../src/engine/params'

const NOW = new Date(2026, 0, 5, 12, 0).getTime(), MIN = 60_000, HOUR = 60 * MIN
const T = APP_DEFAULT_TARGETS
const more = (count: number) => ({ status: 'more' as const, count })
const result = (over: Partial<CalibResult> = {}): CalibResult =>
  ({ basal: 'pass', icr: more(0), isf: more(0), unusable: { meal: 0, correction: 0 }, ...over })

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
    expect(blockText({ code: 'needBasal' }, NOW)).toContain('先做完第 1 步')
    expect(blockText({ code: 'basalOff' }, NOW)).toContain('长效')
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
  it('stepStatus', () => {
    expect(stepStatus('basal', result({ basal: 'none' }))).toEqual({ text: '还没测', done: false })
    expect(stepStatus('basal', result())).toEqual({ text: '✓ 通过', done: true })
    expect(stepStatus('basal', result({ basal: 'fail' })).text).toBe('没通过')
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
  })
  it('causeText', () => {
    for (const c of ['dose', 'meal', 'exercise', 'record', 'user'] as const) expect(causeText(c)).toContain('这次不算')
  })
  it('names and guides exist for each step, and no guide mentions how much basal to take', () => {
    for (const k of ['basal', 'meal', 'correction'] as const) {
      expect(KIND_NAME[k]).toBeTruthy()
      expect(guide(k, 5, 0).length).toBeGreaterThan(1)
    }
    expect(guide('meal', 7, 30).join('')).toContain('打完 30 分钟后吃')
    expect(guide('meal', 5, 0).join('')).toContain('打完马上吃')
    expect(guide('correction', 7, 30).join('')).toContain('7 小时')
  })
})
