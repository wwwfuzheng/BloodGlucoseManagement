import { describe, it, expect } from 'vitest'
import { validateInputs, assessSafety } from '../../src/engine/safety'
import { DEFAULT_TARGETS as T } from '../../src/engine/params'
import type { Prediction } from '../../src/engine/types'

const pred = (minBg: number, at: number): Prediction =>
  ({ points: [], min: { t: at, bg: minBg }, max: { t: at, bg: 8 }, eventual: 6, horizonMin: 300 })
const t1335 = new Date(2026, 11, 10, 13, 35).getTime()
const base = { trend: 'flat' as const, iob: 0, plannedUnits: 0, maxBolus: 15, targets: T }

describe('safety rules', () => {
  it('validateInputs', () => {
    expect(validateInputs({ bg: 0.9 })).toEqual(['血糖应在 1.1–33.3 之间'])
    expect(validateInputs({ carbs: 301, units: 51 })).toEqual(['碳水应在 0–300 克之间', '剂量应在 0–50 单位之间'])
    expect(validateInputs({ bg: 7, carbs: 60, units: 6 })).toEqual([])
  })
  it('LOW_NOW blocks and suppresses everything else', () => {
    expect(assessSafety({ ...base, bg: 3.8, iob: 3 }).map(w => [w.code, w.level])).toEqual([['LOW_NOW', 'block']])
  })
  it('LOW_FALLING only when falling', () => {
    expect(assessSafety({ ...base, bg: 4.3, trend: 'down' }).map(w => w.code)).toContain('LOW_FALLING')
    expect(assessSafety({ ...base, bg: 4.3 }).map(w => w.code)).not.toContain('LOW_FALLING')
  })
  it('predicted lows', () => {
    expect(assessSafety({ ...base, bg: 7, prediction: pred(3.5, t1335) })).toContainEqual({ code: 'PRED_HYPO', level: 'red', message: '预计 13:35 降到 3.5' })
    const w = assessSafety({ ...base, bg: 7, prediction: pred(4.2, t1335) }).map(x => x.code)
    expect(w).toContain('PRED_LOW'); expect(w).not.toContain('PRED_HYPO')
  })
  it('stacking and over-max', () => {
    expect(assessSafety({ ...base, bg: 7, iob: 1.2 })).toContainEqual({ code: 'STACKING', level: 'yellow', message: '上一针还有 1.2 单位没起完作用' })
    expect(assessSafety({ ...base, bg: 7, iob: 1.0 }).map(w => w.code)).not.toContain('STACKING')
    expect(assessSafety({ ...base, bg: 7, plannedUnits: 16 }).find(w => w.code === 'OVER_MAX')!.level).toBe('confirm')
  })
})
