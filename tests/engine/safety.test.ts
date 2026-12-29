import { describe, it, expect } from 'vitest'
import { validateInputs, assessSafety, exerciseWarnings, EXERCISE_DURATION_ERROR } from '../../src/engine/safety'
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
    expect(assessSafety({ ...base, bg: 7, prediction: pred(3.5, t1335) })).toContainEqual({ code: 'PRED_HYPO', level: 'red', message: '预计 13:35 起低于 3.9，最低约 3.5' })
    const w = assessSafety({ ...base, bg: 7, prediction: pred(4.2, t1335) }).map(x => x.code)
    expect(w).toContain('PRED_LOW'); expect(w).not.toContain('PRED_HYPO')
  })
  // known curve, one point every 5 min from 13:00
  const t13 = new Date(2026, 11, 10, 13, 0).getTime()
  const curve = (bgs: number[]): Prediction => {
    const points = bgs.map((bg, i) => ({ t: t13 + i * 5 * 60000, bg }))
    const min = points.reduce((a, b) => (b.bg < a.bg ? b : a))
    const max = points.reduce((a, b) => (b.bg > a.bg ? b : a))
    return { points, min, max, eventual: bgs[bgs.length - 1]!, horizonMin: (bgs.length - 1) * 5 }
  }
  const msg = (ws: ReturnType<typeof assessSafety>, code: string) => ws.find(x => x.code === code)?.message
  it('PRED_HYPO names the first crossing time, not the trough', () => {
    const p = curve([7, 6, 5, 4.2, 3.8, 3.5, 3.0, 3.2, 3.6])
    expect(msg(assessSafety({ ...base, bg: 7, prediction: p }), 'PRED_HYPO')).toBe('预计 13:20 起低于 3.9，最低约 3.0')
  })
  it('PRED_HYPO hides impossible values below 2.0', () => {
    const p = curve([7, 5, 3.8, 2.5, 1.2, -0.8, -1.5])
    expect(msg(assessSafety({ ...base, bg: 7, prediction: p }), 'PRED_HYPO')).toBe('预计 13:10 起低于 3.9，之后会更低')
    const p2 = curve([7, 5, 3.8, 2.0, 2.4])
    expect(msg(assessSafety({ ...base, bg: 7, prediction: p2 }), 'PRED_HYPO')).toBe('预计 13:10 起低于 3.9，最低约 2.0')
  })
  it('PRED_HYPO prefix only when a bolus is planned without food', () => {
    const p = curve([7, 6, 5, 4.2, 3.8, 3.5])
    expect(msg(assessSafety({ ...base, bg: 7, prediction: p, bolusWithoutFood: true }), 'PRED_HYPO'))
      .toBe('如果不吃东西，预计 13:20 起低于 3.9，最低约 3.5')
    expect(msg(assessSafety({ ...base, bg: 7, prediction: p, bolusWithoutFood: false }), 'PRED_HYPO'))
      .toBe('预计 13:20 起低于 3.9，最低约 3.5')
  })
  it('PRED_LOW names the first crossing below the safe low', () => {
    const p = curve([7, 6, 5, 4.6, 4.3, 4.0, 4.2])
    expect(msg(assessSafety({ ...base, bg: 7, prediction: p }), 'PRED_LOW')).toBe('预计 13:20 起低于 4.4，接近低血糖')
    const strict = { ...T, safeLow: 5 }
    expect(msg(assessSafety({ ...base, targets: strict, bg: 7, prediction: p }), 'PRED_LOW')).toBe('预计 13:15 起低于 5.0，接近低血糖')
  })
  it('PRED_LOW when already below the safe low never says "预计 <now>"', () => {
    const p = curve([4.2, 4.1, 4.0, 4.1, 4.3])
    const m = msg(assessSafety({ ...base, bg: 4.2, prediction: p }), 'PRED_LOW')
    expect(m).toBe('血糖已低于 4.4，预计最低约 4.0')
    // the trough at "now" itself: still no time in the copy
    const flat = curve([4.2, 4.3, 4.5])
    expect(msg(assessSafety({ ...base, bg: 4.2, prediction: flat }), 'PRED_LOW')).toBe('血糖已低于 4.4，预计最低约 4.2')
  })
  describe('按今早没升定级别', () => {
    const strict = { ...T, safeLow: 5 }
    /** 第一条是算上会升的，第二条是没升的 */
    const both = (shown: number[], flat: number[]): Prediction => {
      const { points, min, eventual } = curve(flat)
      return { ...curve(shown), withoutDawn: { points, min, eventual } }
    }
    const warn = (bg: number, p: Prediction, o = {}) => assessSafety({ ...base, targets: strict, bg, prediction: p, ...o })
    it('只有没升才低于安全下限：黄色，时间是没升那条线的', () => {
      expect(warn(7, both([7, 6.5, 6, 6], [7, 5.5, 4.9, 4.5])))
        .toEqual([{ code: 'PRED_LOW', level: 'yellow', message: '如果今早没升，预计 13:10 起低于 5.0，接近低血糖' }])
    })
    it('只有没升才低于低血糖线：红色，时间和最低值是没升那条线的', () => {
      expect(warn(7, both([7, 6, 4.8, 4.5], [7, 5, 3.8, 3.2])))
        .toEqual([{ code: 'PRED_HYPO', level: 'red', message: '如果今早没升，预计 13:10 起低于 3.9，最低约 3.2' }])
    })
    it('两条线都低于同一条线：照显示的那条写，没升会更早低的在后面补一句', () => {
      expect(warn(7, both([7, 5, 4, 3.6], [7, 3.8, 3, 2.1])))
        .toEqual([{ code: 'PRED_HYPO', level: 'red', message: '预计 13:15 起低于 3.9，最低约 3.6；如果今早没升，13:05 起就会低' }])
      expect(warn(7, both([7, 6, 5.2, 4.8], [7, 4.9, 4.5, 4.1])))
        .toEqual([{ code: 'PRED_LOW', level: 'yellow', message: '预计 13:15 起低于 5.0，接近低血糖；如果今早没升，13:05 起就会低' }])
    })
    it('两条线同一时间开始低：不补', () => {
      expect(warn(7, both([7, 5, 3.8, 3.6], [7, 4.5, 3.2, 2.5])))
        .toEqual([{ code: 'PRED_HYPO', level: 'red', message: '预计 13:10 起低于 3.9，最低约 3.6' }])
      expect(warn(7, both([7, 4.9, 4.8], [7, 4.8, 4.2])))
        .toEqual([{ code: 'PRED_LOW', level: 'yellow', message: '预计 13:05 起低于 5.0，接近低血糖' }])
    })
    it('打了短效没填食物：两种「如果」写在一起', () => {
      const o = { bolusWithoutFood: true }
      expect(msg(warn(7, both([7, 6, 5.5], [7, 5, 3.5]), o), 'PRED_HYPO')).toBe('如果不吃东西，今早又没升，预计 13:10 起低于 3.9，最低约 3.5')
      expect(msg(warn(7, both([7, 5, 3.8], [7, 5, 3.5]), o), 'PRED_HYPO')).toBe('如果不吃东西，预计 13:10 起低于 3.9，最低约 3.8')
      expect(msg(warn(7, both([7, 5, 3.8], [7, 3.7, 3.5]), o), 'PRED_HYPO'))
        .toBe('如果不吃东西，预计 13:10 起低于 3.9，最低约 3.8；如果今早没升，13:05 起就会低')
    })
    it('血糖已低于安全下限：没升会更低时写没升的最低值，一样时照旧', () => {
      expect(msg(warn(4.8, both([4.8, 4.7, 5], [4.8, 4.5, 4.2])), 'PRED_LOW')).toBe('血糖已低于 5.0，如果今早没升，预计最低约 4.2')
      expect(msg(warn(4.8, both([4.8, 4.72, 5], [4.8, 4.68, 4.7])), 'PRED_LOW')).toBe('血糖已低于 5.0，预计最低约 4.7')
      // 两条线一样低，取整的边上也照旧
      const edge = [4.8, 4.6499999999999995, 4.7]
      expect(msg(warn(4.8, both(edge, edge)), 'PRED_LOW')).toBe('血糖已低于 5.0，预计最低约 4.6')
      expect(msg(warn(4.8, both([4.8, 4.9, 5], [4.8, 4.1, 3.7])), 'PRED_HYPO')).toBe('如果今早没升，预计 13:10 起低于 3.9，最低约 3.7')
    })
  })
  it('stacking and over-max', () => {
    expect(assessSafety({ ...base, bg: 7, iob: 1.2 })).toContainEqual({ code: 'STACKING', level: 'yellow', message: '上一针还有 1.2 单位没起完作用' })
    expect(assessSafety({ ...base, bg: 7, iob: 1.0 }).map(w => w.code)).not.toContain('STACKING')
    expect(assessSafety({ ...base, bg: 7, plannedUnits: 16 }).find(w => w.code === 'OVER_MAX')!.level).toBe('confirm')
  })

  it('exerciseWarnings boundaries', () => {
    const w = (bg: number, o = {}) => exerciseWarnings({ bg, targets: T, exercisePlanned: true, mealPlanned: false, ...o }).map(x => x.code)
    expect(w(4.0)).toEqual(['EX_LOW_START'])
    expect(w(5.0)).toEqual(['EX_SNACK'])
    expect(w(6.9)).toEqual(['EX_SNACK'])
    expect(w(7.0)).toEqual([])
    expect(w(15)).toEqual([])
    expect(w(15.1)).toEqual(['EX_KETONES'])
    expect(w(15.1, { mealPlanned: true })).toEqual(['EX_KETONES'])
    expect(w(5.0, { mealPlanned: true })).toEqual([])
    expect(w(5.0, { exercisePlanned: false })).toEqual([])
    expect(exerciseWarnings({ bg: 5, targets: T, exercisePlanned: true, mealPlanned: false })[0]).toEqual({ code: 'EX_SNACK', level: 'yellow', message: '运动前先吃约 10 克再去' })
    // 试算已经给了运动前吃多少：不再给另一个克数；酮体提示照旧
    expect(w(4.0, { snackAdvised: true })).toEqual([])
    expect(w(6.0, { snackAdvised: true })).toEqual([])
    expect(w(15.1, { snackAdvised: true })).toEqual(['EX_KETONES'])
  })
  it('validateInputs exercise duration message is exported', () => {
    expect(validateInputs({ exerciseMin: 200 })).toEqual([EXERCISE_DURATION_ERROR])
  })
  it('validateInputs exercise duration', () => {
    expect(validateInputs({ exerciseMin: 4 })).toEqual(['运动时长应在 5–180 分钟之间'])
    expect(validateInputs({ exerciseMin: 5 })).toEqual([])
    expect(validateInputs({ exerciseMin: 180 })).toEqual([])
    expect(validateInputs({ exerciseMin: 181 })).toEqual(['运动时长应在 5–180 分钟之间'])
  })
})
