import { describe, expect, it } from 'vitest'
import { predictedAt, reviewStats, shouldOfferExitCalibration } from '../../src/engine/review'

describe('review', () => {
  it('predictedAt interpolates', () => {
    const pts = [{ t: 0, bg: 6 }, { t: 300000, bg: 8 }]
    expect(predictedAt(pts, 150000)).toBeCloseTo(7, 9); expect(predictedAt(pts, 999999)).toBe(8)
    expect(predictedAt(pts, -5)).toBe(6)
  })
  it('reviewStats ignores interfered and unfilled', () => {
    const pts = [{ t: 0, bg: 6 }, { t: 600000, bg: 6 }]
    const s = reviewStats([
      { prediction: pts, review: { dueAt: 300000, actualBg: 7 } },
      { prediction: pts, review: { dueAt: 300000, actualBg: 4 } },
      { prediction: pts, review: { dueAt: 300000, actualBg: 15, interfered: true } },
      { prediction: pts, review: { dueAt: 300000 } },
    ])
    expect(s).toMatchObject({ filled: 3, clean: 2, meanError: -0.5, mae: 1.5 })
    expect(s.pairs).toEqual([{ predicted: 6, actual: 7 }, { predicted: 6, actual: 4 }])
  })
  it('按真实测量时间统计并保留旧版到期时刻', () => {
    const prediction = [{t: 0, bg: 6}, {t: 300000, bg: 8}]
    const r = reviewStats([{prediction, review: {dueAt: 300000, actualBg: 7, measuredAt: 150000}}])
    expect(r.mae).toBe(0)
  })
  it('returns 0 (not NaN) when nothing is clean', () => {
    const s = reviewStats([])
    expect(s).toEqual({ filled: 0, clean: 0, meanError: 0, mae: 0, pairs: [] })
    const t = reviewStats([{ prediction: [{ t: 0, bg: 6 }], review: { dueAt: 0, actualBg: 9, interfered: true } }])
    expect(t).toMatchObject({ filled: 1, clean: 0, meanError: 0, mae: 0, pairs: [] })
  })
  it('offer to exit calibration at 10 clean reviews', () => {
    expect(shouldOfferExitCalibration(true, 9)).toBe(false); expect(shouldOfferExitCalibration(true, 10)).toBe(true)
    expect(shouldOfferExitCalibration(false, 20)).toBe(false)
  })
})
