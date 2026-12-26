import { describe, expect, it } from 'vitest'
import type { Candidate, Profile } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { candidateKey } from '../../src/ui/candidate'
import type { ReviewRow } from '../../src/ui/reviewEvidence'
import { compareCandidate, reviewHeadline, reviewInsights } from '../../src/ui/reviewInsights'

const at = (day: number, h = 8, m = 0) => new Date(2026, 5, day, h, m).getTime()
const now = at(30, 21)
const profile = { currentParamVersionId: 'active', bolusInsulinId: 'aspart' } as Profile
const candidate: Candidate = {
  id: 'new', baseVersionId: 'active', insulinId: 'aspart', contextKey: candidateKey(profile), createdAt: at(1),
  icr: 8, isf: 2, testIds: ['source'],
}
function row(start: number, value = 9): ReviewRow {
  const primary = start + 120 * 60000, end = start + 300 * 60000
  return {
    trial: {
      id: String(start), createdAt: start, paramVersionId: 'active', targets: DEFAULT_TARGETS, warnings: [],
      form: { insulinId: 'aspart', units: 6, bg: 8, carbs: 40, trend: 'flat', absorptionMin: 180, mealOffsetMin: 0 },
      prediction: [{ t: start, bg: 8 }, { t: primary, bg: 7 }, { t: end, bg: 6 }],
      review: { actualBg: value, dueAt: primary - 60000, measuredAt: primary },
      context: {
        contextKey: candidateKey(profile), durationMin: 300, iob: 0, exerciseScale: 1, curveOverrides: {},
        basalHabit: { insulinId: 'degludec', times: ['06:00'], unitsPerDose: 10 },
      },
      shadow: { candidateId: 'new', prediction: [{ t: start, bg: 8 }, { t: end, bg: 10.5 }] },
    },
    quality: 'strong', low: false, reasons: [],
    points: [
      { time: primary, value, minutes: 120, predicted: 7, end: false },
      { time: end, value: 6.5, minutes: 300, predicted: 6, end: true },
    ],
  }
}

describe('日常分析', () => {
  it('半小时核对设置的前后几分钟不会被分成两个整点组', () => {
    const a = row(at(24)), b = row(at(25))
    a.points[0]!.minutes = 149
    b.points[0]!.minutes = 150
    expect(reviewInsights([a,b],profile,now,7).times[0]).toMatchObject({ label:'约 2.5 小时', count:2 })
  })
  it('旧版仅记血糖的复盘不计入当前试算统计，低血糖仍提醒', () => {
    const old = row(at(26))
    old.trial.form.carbs = old.trial.form.units = 0
    expect(reviewInsights([old], profile, now, 7)).toMatchObject({ total:0, summary:{ count:0 } })
    expect(reviewHeadline([old], profile, now)).toContain('还没有')
    old.low = true
    expect(reviewInsights([old], profile, now, 7).low).toBe(1)
  })
  it('含今天的本地日期，当前版本和针型单独统计，历史各组也不混用', () => {
    const earlier = row(at(28)), other = row(at(27))
    earlier.trial.paramVersionId = 'previous'
    other.trial.form.insulinId = 'lispro'
    const rows = [row(at(1, 0)), row(at(0, 23)), row(at(17)), row(at(24, 0)), row(at(30)), row(at(31)), earlier, other]
    const week = reviewInsights(rows, profile, now, 7)
    expect(week.summary.count).toBe(2)
    expect(week.history).toHaveLength(2)
    expect(week.history.map(h => h.count)).toEqual([1, 1])
    expect(reviewInsights(rows, profile, now, 14).summary.count).toBe(3)
    expect(reviewInsights(rows, profile, now, 30).summary.count).toBe(4)
  })

  it('试算只按主点计一次，餐次按计划进餐时间，末期按试算判定，不把补记当独立样本', () => {
    const meal = row(at(29, 10, 50))
    meal.trial.form.mealOffsetMin = 15
    const other = row(at(28), 6)
    other.quality = 'standard'
    other.trial.form.carbs = 0
    other.points = other.points.slice(0, 1)
    const report = reviewInsights([meal, other], profile, now, 7)
    expect(report).toMatchObject({ strong: 1, standard: 1, excluded: 0, summary: { count: 2, mean: 0.5, mae: 1.5 } })
    expect(report.meals).toMatchObject([{ label: '午餐', count: 1, mean: 2 }, { label: '未进餐', count: 1, mean: -1 }])
    expect(report.times).toMatchObject([{ label: '约 2 小时', count: 2, mae: 1.5 }, { label: '作用末期', count: 1, mae: 0.5 }])
  })

  it('即使有干扰或版本已切换，也提示低血糖，漏报只查第一次低血糖之前', () => {
    const low = row(at(29)), history = row(at(24))
    low.quality = 'excluded'
    low.reasons = ['额外运动']
    low.low = history.low = true
    low.firstLowAt = at(29, 9)
    low.trial.prediction[2]!.bg = 2
    history.trial.paramVersionId = 'previous'
    const report = reviewInsights([low, history], profile, now, 7)
    expect(report).toMatchObject({ excluded: 1, low: 1, excludedLow: 1, otherLow: 1, missed: 1, summary: { count: 0 } })
    expect(report.reasons).toContain('额外运动')
    expect(reviewHeadline([low, history], profile, now)).toContain('低血糖')
    expect(reviewHeadline([history], profile, now)).toContain('低血糖')
  })

  it('末期核对也要同一设置、三个不同日期，恰好相差 2 不算超出', () => {
    const repeated = (items: ReviewRow[], value = 10) => {
      for (const item of items) {
        item.points[1]!.value = value
        item.points[1]!.predicted = 6.3
      }
      return reviewInsights(items, profile, now, 7).signals
    }
    expect(repeated([row(at(26)), row(at(26, 14)), row(at(27))])).toEqual([])
    const old = row(at(28))
    old.trial.context!.contextKey = 'old'
    expect(repeated([row(at(26)), row(at(27)), old])).toEqual([])
    expect(repeated([row(at(26)), row(at(27)), row(at(28))], 8.3)).toEqual([])
  })

  it('区分进餐和纠正，末期多次同向才提示核对，普通数据和运动不充当核对依据', () => {
    const meals = [row(at(26)), row(at(27)), row(at(28))]
    for (const item of meals) item.points[1]!.value = 10
    const signals = () => reviewInsights(meals, profile, now, 7).signals.join('')
    expect(signals()).toContain('碳水系数')
    expect(signals()).not.toContain('敏感系数')
    for (const item of meals) {
      item.trial.form.bg = 12
      item.trial.form.carbs = 0
    }
    expect(signals()).toContain('敏感系数')
    meals[0]!.quality = 'standard'
    expect(signals()).not.toContain('敏感系数')
    meals[0]!.trial.form.exercise = { kind: 'walk', durationMin: 20, offsetMin: 0 }
    const report = reviewInsights(meals, profile, now, 7)
    expect(report.contexts).toContainEqual(expect.objectContaining({ label: '计划运动', count: 1 }))
  })
})

describe('作用末期的提示把早餐和其他餐分开', () => {
  /** 作用末期比预计（6）偏高的复盘 */
  const high = (day: number, hour: number) => {
    const r = row(at(day, hour))
    r.points[1]!.value = 10
    return r
  }
  const breakfasts = [26, 27, 28].map(d => high(d, 8)), others = [26, 27, 28].map(d => high(d, d === 27 ? 18 : 12))
  const signals = (rows: ReviewRow[], breakfastSet?: boolean) => reviewInsights(rows, profile, now, 7, breakfastSet).signals

  it('没设早餐系数时，两组都核对碳水系数', () => {
    expect(signals([...breakfasts, ...others])).toEqual([
      '早餐的 3 次复盘中，作用末期实测都比预计高 2 mmol/L 以上。先核对饭量、进餐时间，再和医生核对碳水系数。',
      '其他餐的 3 次复盘中，作用末期实测都比预计高 2 mmol/L 以上。先核对饭量、进餐时间，再和医生核对碳水系数。',
    ])
  })
  it('设了早餐系数时，写明该核对哪个', () => {
    const [breakfast, other] = signals([...breakfasts, ...others], true)
    expect(breakfast).toContain('早餐的 3 次')
    expect(breakfast).toContain('再和医生核对早餐碳水系数。')
    expect(other).toContain('其他餐的 3 次')
    expect(other).toContain('再和医生核对全天碳水系数。')
  })
  it('各自要满 3 个日期，按吃饭时间分，方向不同也分开说', () => {
    expect(signals([...breakfasts.slice(0, 2), others[2]!])).toEqual([])
    const later = high(28, 10)
    later.trial.form.mealOffsetMin = 30
    later.trial.createdAt = at(28, 10, 40) // 11:10 吃，算午餐
    expect(signals([...breakfasts.slice(0, 2), later])).toEqual([])
    const low = others.map(r => structuredClone(r))
    for (const r of low) r.points[1]!.value = 3
    expect(signals([...breakfasts, ...low]).map(s => s.slice(0, 3) + (s.includes('低') ? '低' : '高'))).toEqual(['早餐的高', '其他餐低'])
  })
  it('单独纠正的提示不变', () => {
    const corrections = breakfasts.map(r => structuredClone(r))
    for (const r of corrections) Object.assign(r.trial.form, { carbs: 0, bg: 12 })
    expect(signals(corrections, true)).toEqual([
      '单独纠正的 3 次复盘中，作用末期实测都比预计高 2 mmol/L 以上。可和医生核对敏感系数。',
    ])
  })
})

describe('候选对照', () => {
  it('仅用建立后同条件的完整复盘，按主点实测时刻插值，每次实测只用一次', () => {
    const valid = row(at(3)), duplicate = row(at(3)), standard = row(at(4))
    duplicate.trial.id = 'duplicate'
    standard.quality = 'standard'
    const base = row(at(5)), insulin = row(at(6)), key = row(at(7)), shadow = row(at(8)), late = row(at(9))
    base.trial.paramVersionId = 'previous'
    insulin.trial.form.insulinId = 'lispro'
    key.trial.context!.contextKey = 'old'
    shadow.trial.shadow!.candidateId = 'old'
    late.trial.shadow!.prediction.pop()
    expect(compareCandidate([valid, duplicate, standard, row(at(0)), row(at(1)), base, insulin, key, shadow, late], candidate))
      .toMatchObject({ count: 1, currentMae: 2, candidateMae: 0, lowCount: 0 })
  })

  it('低血糖和漏报单列，即使受干扰也要看，同次多点不重复计数，晚于低血糖才跌破算漏报', () => {
    const low = row(at(28), 3)
    low.low = true
    low.quality = 'excluded'
    low.firstLowAt = at(28, 10)
    low.points[1]!.value = 3.5
    low.trial.prediction[2]!.bg = 3.5
    low.trial.shadow!.prediction.splice(1, 0, { t: at(28, 9), bg: 3.5 })
    expect(compareCandidate([low, low], candidate)).toMatchObject({
      count: 0, lowCount: 1, currentMisses: 1, candidateMisses: 0,
    })
  })

  it('同一实测落在两次试算内，只记一次低血糖，不能用其中一次命中掩盖另一次漏报', () => {
    const hit = row(at(24)), missed = row(at(24, 9))
    for (const item of [hit, missed]) {
      item.low = true
      item.firstLowAt = at(24, 10)
      item.quality = 'excluded'
    }
    hit.trial.shadow!.prediction.splice(1, 0, { t: at(24, 9, 45), bg: 3.7 })
    for (const rows of [[hit, missed], [missed, hit]]) {
      expect(compareCandidate(rows, candidate)).toMatchObject({ lowCount: 1, currentMisses: 1, candidateMisses: 1 })
    }
  })
})

describe('设了早餐系数时，候选改全天碳水系数', () => {
  const current = { icr: 12, isf: 2.5, icrBreakfast: 9 } // candidate：icr 8、isf 2
  const rows = (hour: number) => [24, 25, 26].map(day => row(at(day, hour)))

  it('早餐复盘用不到全天系数，不能拿来验证它', () => {
    expect(compareCandidate(rows(8), candidate, current).count).toBe(0)
  })
  it('按吃饭时间算，不按试算时间', () => {
    const later = rows(10)
    for (const r of later) r.trial.form.mealOffsetMin = 60
    expect(compareCandidate(later, candidate, current).count).toBe(3)
  })
  it('没设早餐系数时早餐照常计数，设了时午餐照常计数', () => {
    expect(compareCandidate(rows(8), candidate, { ...current, icrBreakfast: undefined }).count).toBe(3)
    expect(compareCandidate(rows(12), candidate, current).count).toBe(3)
  })
  it('只改敏感系数时早餐照常计数', () => {
    expect(compareCandidate(rows(8), candidate, { ...current, icr: candidate.icr }).count).toBe(3)
  })
  it('早餐后的低血糖照样单列', () => {
    const low = row(at(27), 3)
    low.low = true
    low.firstLowAt = at(27, 10)
    low.trial.prediction[2]!.bg = 3.5
    expect(compareCandidate([low], candidate, current)).toMatchObject({
      count: 0, lowCount: 1, currentMisses: 1, candidateMisses: 1,
    })
  })
})

it('两套预测在主点无差异时，不能用来验证变化的系数', () => {
  const same = row(at(25))
  same.trial.form.carbs = 0
  same.trial.shadow!.prediction = same.trial.prediction
  expect(compareCandidate([same], candidate).count).toBe(0)
})
