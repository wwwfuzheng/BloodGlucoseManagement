import { describe, expect, it } from 'vitest'
import type { Profile } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { candidateKey } from '../../src/ui/candidate'
import { dailyTrends, mealSample, reviewedMeal } from '../../src/ui/dailyTrends'
import type { ReviewRow } from '../../src/ui/reviewEvidence'

const at = (day: number, hour = 8, minute = 0) => new Date(2026, 5, day, hour, minute).getTime()
const now = at(30, 21)
const profile = {
  currentParamVersionId: 'active', bolusInsulinId: 'aspart', reviewDelayMin: 180, maxBolus: 10,
} as Profile

function row(start: number, error = 3, minutes = 180): ReviewRow {
  const time = start + minutes * 60_000, value = 8 + error
  return {
    trial: {
      id: String(start), createdAt: start, paramVersionId: 'active', targets: DEFAULT_TARGETS, warnings: [],
      form: { insulinId: 'aspart', units: 6, bg: 8, carbs: 40, trend: 'flat', absorptionMin: 180, mealOffsetMin: 0 },
      prediction: [{ t: start, bg: 8 }, { t: time, bg: 8 }],
      review: { dueAt: start + 180 * 60_000, actualBg: value, measuredAt: time },
      context: {
        contextKey: candidateKey(profile), durationMin: 300, iob: 0, exerciseScale: 1, curveOverrides: {},
        basalHabit: { insulinId: 'degludec', times: ['06:00'], unitsPerDose: 10 },
      },
    },
    quality: 'strong', low: false, reasons: [],
    points: [
      { time: start + 60_000 * 60, value: 5, minutes: 60, predicted: 9, end: false },
      { time, value, minutes, predicted: 8, end: false },
    ],
  }
}

const week = (rows: ReviewRow[]) => dailyTrends(rows, profile, now, 7, false)

describe('一次复盘能不能和预计比较', () => {
  const sample = (r: ReviewRow) => mealSample(r, profile, now)

  it('给出餐次、日期、误差、实测时间和试算后多少分钟', () => {
    const start = at(28, 10, 50), lunch = row(start, -2, 178)
    lunch.trial.form.mealOffsetMin = 15
    expect(sample(lunch)).toEqual({ label: '午餐', date: '2026-06-28', error: -2, time: start + 178 * 60_000, minutes: 178 })
    expect(sample(row(at(28)))).toMatchObject({ label: '早餐', error: 3 })
  })
  it('旧版本、其他针型、不可靠、改过设置、时间不对、加餐、没进餐的都不能比较', () => {
    const cases: ((r: ReviewRow) => void)[] = [
      r => { r.trial.paramVersionId = 'previous' }, r => { r.trial.form.insulinId = 'lispro' },
      r => { r.quality = 'standard' }, r => { r.trial.context!.contextKey = 'old' },
      r => { r.trial.form.carbs = 0 }, r => { delete r.trial.review!.actualBg }, r => { r.points.pop() },
    ]
    for (const change of cases) {
      const r = row(at(28))
      change(r)
      expect(sample(r)).toBeUndefined()
    }
    expect(sample(row(at(28), 3, 186))).toBeUndefined()
    expect(sample(row(at(28, 22)))).toBeUndefined()
    expect(sample(row(at(30, 19)))).toBeUndefined() // 实测时间还没到
  })
})

describe('一次可靠复盘和它自己当时的预测比', () => {
  const sample = (r: ReviewRow) => reviewedMeal(r, now)

  it('不看现在用的版本、针型、设置和核对时间', () => {
    const r = row(at(28), -2, 120)
    r.trial.paramVersionId = 'previous'
    r.trial.form.insulinId = 'lispro'
    r.trial.context!.contextKey = 'old'
    expect(mealSample(r, profile, now)).toBeUndefined()
    expect(sample(r)).toEqual({ label: '早餐', date: '2026-06-28', error: -2, time: at(28, 10), minutes: 120 })
  })
  it('不可靠、没进餐、加餐、没有实测或没有预测的都不能比较', () => {
    const cases: ((r: ReviewRow) => void)[] = [
      r => { r.quality = 'standard' }, r => { r.trial.form.carbs = 0 }, r => { delete r.trial.review!.actualBg },
      r => { r.points.pop() }, r => { r.points[1]!.predicted = NaN }, r => { r.trial.form.insulinId = 'degludec' },
    ]
    for (const change of cases) {
      const r = row(at(28))
      change(r)
      expect(sample(r)).toBeUndefined()
    }
    expect(sample(row(at(28, 22)))).toBeUndefined()
    expect(sample(row(at(30, 19)))).toBeUndefined() // 实测时间还没到
  })
})

describe('三餐复盘趋势', () => {
  it('按计划进餐时刻分餐，排除加餐和单独纠正，空餐次也给出样本数', () => {
    const lunch = row(at(28, 10, 50)), correction = row(at(29, 18))
    lunch.trial.form.mealOffsetMin = 15
    correction.trial.form.carbs = 0
    expect(week([row(at(28)), row(at(28, 22)), lunch, correction])).toEqual([
      { label: '早餐', count: 1, days: 1, status: 'few' },
      { label: '午餐', count: 1, days: 1, status: 'few' },
      { label: '晚餐', count: 0, days: 0, status: 'few' },
    ])
  })

  it('只看现用版本、短效针型和模型设置一致的强证据', () => {
    const old = row(at(24)), insulin = row(at(25)), changed = row(at(26)), missing = row(at(27))
    old.trial.paramVersionId = 'previous'
    insulin.trial.form.insulinId = 'lispro'
    changed.trial.context!.contextKey = candidateKey({ ...profile, maxBolus: 12 })
    delete missing.trial.context
    const standard = row(at(28)), excluded = row(at(29))
    standard.quality = 'standard'
    excluded.quality = 'excluded'
    expect(week([old, insulin, changed, missing, standard, excluded, row(at(30))])[0]).toMatchObject({ count: 1 })
  })

  it('即使导入的短效设置有误，也不将长效记录算作餐时短效', () => {
    const imported: Profile = { ...profile, bolusInsulinId: 'degludec' }
    const basal = row(at(26))
    basal.trial.form.insulinId = imported.bolusInsulinId
    basal.trial.context!.contextKey = candidateKey(imported)
    expect(dailyTrends([basal], imported, now, 7, false)[0]!.count).toBe(0)
  })

  it('只用核对的主点，匹配现用复盘时间前后 5 分钟，不用补记、缺失或未来的读数', () => {
    const missing = row(at(26)), bad = row(at(27)), otherDelay = row(at(28), 3, 120)
    missing.points.pop()
    bad.points[1]!.predicted = NaN
    otherDelay.trial.review!.dueAt = otherDelay.points[1]!.time
    const rows = [row(at(24), 3, 175), row(at(25), 3, 185), missing, bad, otherDelay,
      row(at(29), 3, 186), row(at(30), 3, 174), row(at(30, 19)), row(at(31))]
    expect(week(rows).map(m => m.count)).toEqual([2, 0, 0])
    expect(dailyTrends(rows, { ...profile, reviewDelayMin: 120 }, now, 7, false)[0]!.count).toBe(1)
  })

  it('一次试算、同一实测各只算一次，同日多次不能凑够三个不同日期', () => {
    const first = row(at(29)), sameTrial = row(at(29, 9)), sameReading = row(at(29, 8, 3), 3, 177)
    sameTrial.trial.id = first.trial.id
    const rows = [first, sameTrial, sameReading, row(at(29, 10)), row(at(30))]
    expect(week(rows)[0]).toEqual({ label: '早餐', count: 3, days: 2, status: 'few' })
  })

  it('每餐独立判断，全部严格超出 ±2 才描述同向偏离，正负误差不相互抵消', () => {
    const rows = [24, 25, 26].flatMap(d => [row(at(d)), row(at(d, 12), -3), row(at(d, 18), d === 24 ? -2 : 2)])
    expect(week(rows)).toEqual([
      { label: '早餐', count: 3, days: 3, status: 'high', mae: 3 },
      { label: '午餐', count: 3, days: 3, status: 'low', mae: 3 },
      { label: '晚餐', count: 3, days: 3, status: 'close', mae: 2 },
    ])
    expect(week([...rows, row(at(27), -1)])[0]).toMatchObject({ status: 'mixed', mae: 2.5 })
  })

  it('小数相减的浮点误差不能把恰好相差 2 算成偏离', () => {
    const rows = [24, 25, 26].map(day => row(at(day)))
    for (const r of rows) {
      r.points[1]!.value = r.trial.review!.actualBg = 8.3
      r.points[1]!.predicted = 6.3
    }
    expect(week(rows)[0]!.status).toBe('close')
  })

  it.each([7, 14, 30] as const)('近 %i 个本地日含今天，只与紧接的等长区间同餐次、同时点对比', days => {
    const current = 31 - days, prior = current - days
    const earlier = [row(at(prior), -1), row(at(prior + 1), 1), row(at(current - 1), -1)]
    const other = row(at(prior + 2), 4, 120)
    other.trial.review!.dueAt = other.points[1]!.time
    const rows = [row(at(current)), row(at(current + 1)), row(at(30)), ...earlier, other,
      row(at(prior - 1), 4), row(at(prior + 2, 12), 4)]
    expect(dailyTrends(rows, profile, now, days, false)[0]).toEqual({
      label: '早餐', count: 3, days: 3, status: 'high', mae: 3, previous: { count: 3, mae: 1 },
    })
  })

  it('前后两段均需至少三个不同日期，一段不足就不比较', () => {
    const current = [row(at(24)), row(at(25)), row(at(26))]
    const prior = [row(at(18)), row(at(19)), row(at(19, 10))]
    expect(week([...current, ...prior])[0]!.previous).toBeUndefined()
    expect(week([...current.slice(1), ...prior, row(at(20))])[0]!.previous).toBeUndefined()
  })

  it('当期有低血糖时，即使有干扰、已换版本或来自手记，所有餐次仅展示样本数与风险', () => {
    const rows = [18, 19, 20, 24, 25, 26].map(d => row(at(d)))
    const low = row(at(28, 12), -5)
    low.low = true
    low.trial.paramVersionId = 'previous'
    low.quality = 'excluded'
    for (const result of [week([...rows, low]), dailyTrends(rows, profile, now, 7, true)]) {
      expect(result.map(m => m.status)).toEqual(['risk', 'risk', 'risk'])
      expect(result[0]).toEqual({ label: '早餐', count: 3, days: 3, status: 'risk' })
    }
  })

  it('前一段有低血糖时不做前后对比，更早的低血糖不影响这两段', () => {
    const rows = [18, 19, 20, 24, 25, 26].map(d => row(at(d)))
    const low = row(at(21, 12), -5), earlier = row(at(16, 12), -5)
    low.low = earlier.low = true
    expect(week([...rows, low])[0]).toEqual({ label: '早餐', count: 3, days: 3, status: 'high', mae: 3 })
    expect(dailyTrends(rows, profile, now, 7, false, true)[0]!.previous).toBeUndefined()
    expect(week([...rows, earlier])[0]!.previous).toEqual({ count: 3, mae: 3 })
  })
})
