import { describe, expect, it } from 'vitest'
import { checkMaxBolus, checkParams, checkTargets, farFromEstimate } from '../../src/engine/bounds'

const ok = { target: 6.5, bandLow: 5.5, bandHigh: 7.8, hypo: 3.9, safeLow: 5.0, high: 10 }

describe('plausibility bounds (FR-I5)', () => {
  it('ICR 2–50, ISF 0.5–10 (inclusive), field named in the message', () => {
    expect(checkParams(12.5, 2.5)).toBeNull()
    expect(checkParams(2, 0.5)).toBeNull()
    expect(checkParams(50, 10)).toBeNull()
    expect(checkParams(1.9, 2.5)).toBe('ICR 应在 2–50 之间')
    expect(checkParams(51, 2.5)).toBe('ICR 应在 2–50 之间')
    expect(checkParams(NaN, 2.5)).toBe('ICR 应在 2–50 之间')
    expect(checkParams(12, 0.4)).toBe('ISF 应在 0.5–10 之间')
    expect(checkParams(12, 10.1)).toBe('ISF 应在 0.5–10 之间')
  })
  it('早餐碳水系数可以不填，填了就要在 2–50 之间', () => {
    expect(checkParams(12, 2.5, undefined)).toBeNull()
    expect(checkParams(12, 2.5, 2)).toBeNull()
    expect(checkParams(12, 2.5, 50)).toBeNull()
    expect(checkParams(12, 2.5, 1.9)).toBe('早餐碳水系数应在 2–50 之间')
    expect(checkParams(12, 2.5, 51)).toBe('早餐碳水系数应在 2–50 之间')
    expect(checkParams(12, 2.5, NaN)).toBe('早餐碳水系数应在 2–50 之间')
  })
  it('max bolus 1–50', () => {
    expect(checkMaxBolus(15)).toBeNull()
    expect(checkMaxBolus(1)).toBeNull()
    expect(checkMaxBolus(0.5)).toBe('单次短效上限应在 1–50 之间')
    expect(checkMaxBolus(51)).toBe('单次短效上限应在 1–50 之间')
  })
  it('targets: each absolute range', () => {
    expect(checkTargets(ok)).toBeNull()
    expect(checkTargets({ ...ok, hypo: 2.9 })).toBe('低血糖线应在 3.0–4.5 之间')
    expect(checkTargets({ ...ok, hypo: 4.6 })).toBe('低血糖线应在 3.0–4.5 之间')
    expect(checkTargets({ ...ok, safeLow: 3.8, hypo: 3.5 })).toBe('安全下限应在 3.9–6.0 之间')
    expect(checkTargets({ ...ok, safeLow: 6.1 })).toBe('安全下限应在 3.9–6.0 之间')
    expect(checkTargets({ ...ok, hypo: 4.2, safeLow: 4.0 })).toBe('安全下限不能低于低血糖线')
    expect(checkTargets({ ...ok, bandLow: 3.9 })).toBe('理想区间下界应在 4.0–12.0 之间')
    expect(checkTargets({ ...ok, bandHigh: 12.5 })).toBe('理想区间上界应在 4.0–12.0 之间')
    expect(checkTargets({ ...ok, target: 8 })).toBe('目标血糖应在理想区间内（5.5–7.8）')
    expect(checkTargets({ ...ok, target: 5.4 })).toBe('目标血糖应在理想区间内（5.5–7.8）')
    expect(checkTargets({ ...ok, high: 7.9 })).toBe('高血糖线应在 8.0–15.0 之间')
    expect(checkTargets({ ...ok, high: 15.1 })).toBe('高血糖线应在 8.0–15.0 之间')
  })
  it('targets: blanks and the existing ordering', () => {
    expect(checkTargets({ ...ok, high: NaN })).toBe('高血糖线应在 8.0–15.0 之间')
    expect(checkTargets({ ...ok, safeLow: 5.8 })).toBe('目标值不合理') // safeLow above bandLow
    expect(checkTargets({ ...ok, hypo: 4.0, safeLow: 4.0 })).toBe('目标值不合理') // must be strictly above
    expect(checkTargets({ ...ok, bandLow: 8, bandHigh: 7.8, target: 7.9 })).not.toBeNull()
    expect(checkTargets({ ...ok, bandHigh: 10, high: 10 })).toBe('目标值不合理')
  })
  it('farFromEstimate: more than 2x in either direction', () => {
    expect(farFromEstimate(5, 2.5)).toBe(false)
    expect(farFromEstimate(1.25, 2.5)).toBe(false)
    expect(farFromEstimate(5.1, 2.5)).toBe(true)
    expect(farFromEstimate(1.2, 2.5)).toBe(true)
    expect(farFromEstimate(5, undefined)).toBe(false)
  })
})
