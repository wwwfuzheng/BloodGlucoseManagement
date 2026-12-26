import { describe, expect, it } from 'vitest'
import { summarizePlan, bgZone, suggestedGrams } from '../../src/ui/planSummary'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import type { CarbAdvice, DoseAdvice } from '../../src/engine/advise'
import type { FoodPortion } from '../../src/engine/types'

const T = { ...DEFAULT_TARGETS, safeLow: 5.0 }
const NOW = new Date(2026, 0, 5, 12, 0).getTime()
const MIN = 60000
const staples: FoodPortion[] = [
  { name: '米饭', unit: '碗', carbsPerPortion: 35 },
  { name: '馒头', unit: '个', carbsPerPortion: 45 },
]

function mk(o: {
  min?: number; start?: number; maxAfter?: number; units?: number; carbs?: number
  role?: 'bolus' | 'basal'; penStep?: number; carbAdvice?: CarbAdvice; doseAdvice?: DoseAdvice
}) {
  const { min = 6, start = 7, maxAfter = 8, units = 0, carbs, role = 'bolus', penStep = 1, carbAdvice, doseAdvice } = o
  const points = [
    { t: NOW, bg: start }, { t: NOW + 60 * MIN, bg: maxAfter }, { t: NOW + 120 * MIN, bg: min },
  ]
  const max = points.reduce((a, b) => (b.bg > a.bg ? b : a))
  return {
    result: {
      status: 'ok' as const,
      prediction: { points, min: points[2], max, eventual: min, horizonMin: 300 },
      iob: 0, warnings: [], basalDeviation: 0, insulinSeries: [], carbAdvice, doseAdvice,
    },
    form: { bg: start, trend: 'flat' as const, insulinId: 'aspart' as const, units, mealOffsetMin: 0 as const, carbs, absorptionMin: 180 },
    role, targets: T, penStep, staples,
  }
}

describe('summarizePlan', () => {
  it('levels', () => {
    expect(summarizePlan(mk({ min: 3.5 })).level).toBe('hypo')
    expect(summarizePlan(mk({ min: 4.2 })).title).toBe('可能偏低')
    expect(summarizePlan(mk({ min: 6, maxAfter: 11.2 })).title).toBe('餐后可能偏高')
    expect(summarizePlan(mk({ min: 6, start: 12, maxAfter: 9 })).level).toBe('ok')
    expect(summarizePlan(mk({ role: 'basal' })).title).toBe('长效试算')
  })
  it('needFood offers the midpoint', () => {
    const s = summarizePlan(mk({ units: 6, carbAdvice: { kind: 'range', low: 70, high: 80, flags: [] } }))
    expect([s.level, s.title]).toEqual(['needFood', '还没填吃什么'])
    expect(s.adjustments).toEqual([{ kind: 'carbs', value: 75, label: '按建议吃 75 克' }])
  })
  it('out-of-range carbs and dose', () => {
    const s = summarizePlan(mk({ units: 6, carbs: 60, penStep: 1,
      carbAdvice: { kind: 'range', low: 70, high: 80, flags: [] }, doseAdvice: { kind: 'range', low: 4, high: 5, flags: [] } }))
    expect(s.adjustments.map(a => a.label)).toEqual(['改为吃 75 克', '改打 4 单位'])
    expect(summarizePlan(mk({ units: 6, carbs: 60, penStep: 0.5, doseAdvice: { kind: 'range', low: 4, high: 5, flags: [] } }))
      .adjustments.find(a => a.kind === 'units')!.value).toBe(4.5)
  })
  it('clamps the carb value into the advised range and skips X <= 0', () => {
    const a = summarizePlan(mk({ units: 6, carbAdvice: { kind: 'range', low: 72, high: 73, flags: [] } }))
    expect(a.adjustments).toEqual([{ kind: 'carbs', value: 73, label: '按建议吃 73 克' }])
    const b = summarizePlan(mk({ units: 6, carbs: 30, carbAdvice: { kind: 'range', low: 0, high: 2, flags: [] } }))
    expect(b.adjustments.filter(x => x.kind === 'carbs')).toEqual([])
    expect(b.portion).toBe('')
  })
  it('in-range lines', () => {
    const s = summarizePlan(mk({ units: 5, carbs: 75,
      carbAdvice: { kind: 'range', low: 70, high: 80, flags: [] }, doseAdvice: { kind: 'range', low: 4, high: 5, flags: [] } }))
    expect(s.inRange).toEqual(['✓ 饭量在建议范围内（70–80 克）', '✓ 剂量在参考范围内（4–5 单位）'])
    expect(s.adjustments).toEqual([])
  })
  it('extreme values never print NaN or negatives', () => {
    const s = summarizePlan(mk({ min: -20, start: 33.3, maxAfter: 33.3, units: 50, carbs: 300 }))
    expect(s.stats).toMatch(/预测最低 <2（\d\d:\d\d）· 最高 33\.3/)
    expect(JSON.stringify(s)).not.toMatch(/NaN|-\d/)
  })
  it('notes keep the original advice copy', () => {
    const a = summarizePlan(mk({ units: 6, carbs: 60, carbAdvice: { kind: 'range', low: 70, high: 80, flags: ['peakHigh'] } }))
    expect(a.notes).toContain('餐后可能偏高，可换慢一点的食物或提前打针')
    const b = summarizePlan(mk({ units: 6, carbs: 60, doseAdvice: { kind: 'none', reason: 'hypoEvenAtZero' } }))
    expect(b.alerts).toContain('血糖可能会偏低，先不要打短效，按低血糖处理')
    expect(b.notes).not.toContain('血糖可能会偏低，先不要打短效，按低血糖处理')
  })

  it('I3: the three strongest lines are alerts, not notes', () => {
    const a = summarizePlan(mk({ units: 6, carbs: 60, carbAdvice: { kind: 'none', reason: 'cannotAvoidHypo' } }))
    expect(a.alerts).toEqual(['按这个剂量，吃多少都难以避免低血糖，建议减少剂量'])
    expect(a.notes).toEqual([])
    const b = summarizePlan(mk({ units: 6, carbs: 60, carbAdvice: { kind: 'none', reason: 'timingMismatch' } }))
    expect(b.alerts[0]).toContain('这餐吸收较慢')
    expect(b.notes).toEqual([])
    expect(summarizePlan(mk({})).alerts).toEqual([])
  })

  it('I1: basal trials show hypo/low honestly, else stay basal', () => {
    expect(summarizePlan(mk({ role: 'basal', min: 3.5 })).level).toBe('hypo')
    expect(summarizePlan(mk({ role: 'basal', min: 4.2 })).level).toBe('low')
    expect(summarizePlan(mk({ role: 'basal' })).level).toBe('basal')
  })

  it('I1: precedence needFood > hypo > high', () => {
    const needFood = summarizePlan(mk({ units: 6, min: 3.5, carbAdvice: { kind: 'range', low: 30, high: 50, flags: [] } }))
    expect(needFood.level).toBe('needFood')
    expect(summarizePlan(mk({ min: 3.5, maxAfter: 12 })).level).toBe('hypo')
    expect(summarizePlan(mk({ min: 6, maxAfter: 12 })).level).toBe('high')
  })

  it('I2: no peakHigh note under hypo/low, kept otherwise', () => {
    const ca: CarbAdvice = { kind: 'range', low: 70, high: 80, flags: ['peakHigh'] }
    expect(summarizePlan(mk({ units: 6, carbs: 60, min: 3.5, carbAdvice: ca })).notes).toEqual([])
    expect(summarizePlan(mk({ units: 6, carbs: 60, min: 4.2, carbAdvice: ca })).notes).toEqual([])
    expect(summarizePlan(mk({ units: 6, carbs: 60, min: 6, maxAfter: 12, carbAdvice: ca })).notes)
      .toContain('餐后可能偏高，可换慢一点的食物或提前打针')
  })

  it('M1: dose one-tap is skipped above the user max, M8: zero is worded plainly', () => {
    const da: DoseAdvice = { kind: 'range', low: 15, high: 17, flags: [] }
    const base = { units: 6, carbs: 60, doseAdvice: da }
    expect(summarizePlan({ ...mk(base), maxBolus: 20 }).adjustments.map(x => x.label)).toEqual(['改打 16 单位'])
    expect(summarizePlan({ ...mk(base), maxBolus: 15 }).adjustments).toEqual([])
    const zero = summarizePlan(mk({ units: 3, carbs: 60, doseAdvice: { kind: 'range', low: 0, high: 0, flags: [] } }))
    expect(zero.adjustments).toEqual([{ kind: 'units', value: 0, label: '这次先不打短效' }])
  })
})

describe('bgZone', () => {
  it('classifies', () => {
    expect([7.2, 4.6, 3.5, 11].map(v => bgZone(v, T)?.label)).toEqual(['正常', '偏低', '低血糖', '偏高'])
    expect(bgZone(NaN, T)).toBeUndefined()
    expect(bgZone(undefined, T)).toBeUndefined()
  })
})

describe('summarizePlan exercise', () => {
  const ex = { names: ['这次慢跑 30 分钟'], recent: false }
  const withEffect = (e: number) => {
    const m = mk({})
    return { ...m, result: { ...m.result, exerciseEffect: e } }
  }
  const only = (carbAdvice?: CarbAdvice, exercise = ex) => {
    const m = mk({ units: 0, carbAdvice })
    return { ...m, form: { ...m.form, exercise: { kind: 'jog' as const, durationMin: 30, offsetMin: 0 as const } }, exercise }
  }

  it('exercise line', () => {
    expect(summarizePlan({ ...withEffect(-2.1), exercise: ex }).exerciseLine)
      .toBe('运动预计让未来 5 小时血糖多降约 2.1（这次慢跑 30 分钟）')
    expect(summarizePlan({ ...withEffect(-0.2), exercise: ex }).exerciseLine).toBe('')
    expect(summarizePlan(withEffect(-2.1)).exerciseLine).toBe('')
    const m = withEffect(-1.5)
    m.result.prediction.horizonMin = 330
    expect(summarizePlan({ ...m, exercise: { names: ['a', 'b'], recent: true } }).exerciseLine)
      .toBe('运动预计让未来 5.5 小时血糖多降约 1.5（a、b）')
  })

  it('exercise-only snack title and button', () => {
    const s = summarizePlan(only({ kind: 'range', low: 20, high: 30, flags: [] }))
    expect(s.level).toBe('needFood')
    expect(s.title).toBe('运动前建议先吃 25 克')
    expect(s.adjustments).toEqual([{ kind: 'carbs', value: 25, label: '按建议吃 25 克' }])
    expect(summarizePlan(only(undefined)).title).not.toContain('运动前建议先吃')
    expect(summarizePlan(only({ kind: 'range', low: 0, high: 10, flags: [] })).title).not.toContain('运动前建议先吃')
  })

  it('exercise-only and no amount avoids the low: the exercise alert, not the dose copy', () => {
    const alert = '运动可能让血糖降到低血糖：先吃 15 克快糖、复测后再决定，或这次缩短时间、改成走路'
    const s = summarizePlan(only({ kind: 'none', reason: 'cannotAvoidHypo' }))
    expect(s.alerts).toEqual([alert])
    expect(s.title).not.toContain('运动前建议先吃')
    expect(s.adjustments).toEqual([])
    // 打了短效时仍是原来的提示
    const bolus = summarizePlan({ ...mk({ units: 6, carbs: 60, carbAdvice: { kind: 'none', reason: 'cannotAvoidHypo' } }), exercise: ex })
    expect(bolus.alerts).toEqual(['按这个剂量，吃多少都难以避免低血糖，建议减少剂量'])
  })

  it('exercise-only below 5.0: a note to go only after rising above 5.0', () => {
    const note = '血糖升到 5.0 以上再去运动'
    const low = (carbAdvice: CarbAdvice, bg = 4.5) => {
      const m = only(carbAdvice)
      return { ...m, form: { ...m.form, bg } }
    }
    expect(summarizePlan(low({ kind: 'range', low: 15, high: 20, flags: [] })).notes).toContain(note)
    expect(summarizePlan(low({ kind: 'none', reason: 'cannotAvoidHypo' })).notes).toContain(note)
    expect(summarizePlan(low({ kind: 'range', low: 15, high: 20, flags: [] }, 5.0)).notes).not.toContain(note)
    expect(summarizePlan(only({ kind: 'range', low: 15, high: 20, flags: [] })).notes).not.toContain(note)
  })

  it('after the snack was applied, no dose adjustment button; a meal the user chose keeps it', () => {
    const da: DoseAdvice = { kind: 'range', low: 1, high: 2, flags: [] }
    const applied = (snackApplied?: boolean) => {
      const m = mk({ units: 0, carbs: 25, doseAdvice: da })
      return { ...m, form: { ...m.form, exercise: { kind: 'jog' as const, durationMin: 45, offsetMin: 0 as const } }, exercise: ex, snackApplied }
    }
    expect(summarizePlan(applied(true)).adjustments.filter(a => a.kind === 'units')).toEqual([])
    expect(summarizePlan(applied(true)).adjustments.map(a => a.label).join()).not.toMatch(/改打 .* 单位/)
    expect(summarizePlan(applied(false)).adjustments).toEqual([{ kind: 'units', value: 1, label: '改打 1 单位' }])
    expect(summarizePlan(applied()).adjustments).toEqual([{ kind: 'units', value: 1, label: '改打 1 单位' }])
  })

  it('suggestedGrams: midpoint rounded to 5, clamped into the range', () => {
    expect(suggestedGrams(20, 30)).toBe(25)
    expect(suggestedGrams(72, 73)).toBe(73)
    expect(suggestedGrams(15, 15)).toBe(15)
    expect(suggestedGrams(10, 15)).toBe(15)
  })

  it('post-exercise note', () => {
    const note = '运动后 6–15 小时容易低血糖，睡前多测一次'
    expect(summarizePlan(mk({})).notes).not.toContain(note)
    expect(summarizePlan(only(undefined, { names: [], recent: false })).notes).toContain(note)
    expect(summarizePlan({ ...mk({}), exercise: { names: ['x'], recent: true } }).notes).toContain(note)
  })
})

it('两种调整分别说明不变的条件和参考范围，超出单次上限不展示额外的剂量范围', () => {
  const args = mk({ units: 6, carbs: 50, carbAdvice: { kind: 'range', low: 70, high: 80, flags: [] },
    doseAdvice: { kind: 'range', low: 4, high: 5, flags: [] } })
  expect(summarizePlan(args).adjustmentHints).toEqual({
    carbs: '剂量不变，碳水参考约 70–80 克',
    units: '饭量不变，短效参考约 4–5 单位',
  })
  expect(summarizePlan({ ...args, maxBolus: 4 }).adjustmentHints.units).toBeUndefined()
  expect(summarizePlan({ ...args, role: 'basal' }).adjustmentHints).toEqual({})
})

describe('早餐系数的说明行', () => {
  it('试算用到早餐系数时写出来，没用到时为空', () => {
    const a = mk({ units: 4, carbs: 45 })
    expect(summarizePlan(a).breakfastLine).toBe('')
    expect(summarizePlan({ ...a, result: { ...a.result, breakfastIcr: 9 } }).breakfastLine).toBe('早餐按 1 单位抵约 9 克碳水算')
  })
})
