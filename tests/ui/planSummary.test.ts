import { describe, expect, it } from 'vitest'
import { summarizePlan, bgZone, suggestedGrams } from '../../src/ui/planSummary'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { resolveCatalog } from '../../src/engine/insulinCurve'
import { runTrial } from '../../src/engine/trial'
import { DAWN, DAWN_HABIT } from '../helpers'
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

describe('早上会升', () => {
  const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m).getTime()
  /** 另外给出「今早没升」的最低点；不给就是没启用 */
  const withFlat = (o: Parameters<typeof mk>[0], flat?: number) => {
    const m = mk(o)
    const withoutDawn = flat === undefined ? {} : { withoutDawn: { points: [], min: { t: NOW + 180 * MIN, bg: flat }, eventual: flat } }
    return { ...m, result: { ...m.result, prediction: { ...m.result.prediction, ...withoutDawn } } }
  }
  const verdict = (min: number, flat: number, more: Parameters<typeof mk>[0] = {}) => {
    const s = summarizePlan(withFlat({ min, ...more }, flat))
    return [s.level, s.title]
  }

  it.each<[string, number, number, string, string]>([
    ['没升才低于安全下限', 6, 4.75, 'low', '今早没升的话可能偏低'],
    ['没升才低血糖', 6, 3.5, 'hypo', '今早没升的话可能会低血糖'],
    ['算上会升也偏低，没升就低血糖', 4.5, 3.5, 'hypo', '今早没升的话可能会低血糖'],
    ['两边都偏低', 4.6, 4.2, 'low', '可能偏低'],
    ['两边都低血糖', 3.6, 3.1, 'hypo', '可能会低血糖'],
    ['没升也正好在安全下限上（浮点误差不算低）', 6, 5 - 1e-12, 'ok', '这个方案合适'],
    ['没升也正好在低血糖线上', 6, 3.9 - 1e-12, 'low', '今早没升的话可能偏低'],
    ['两边都不低', 6, 5.5, 'ok', '这个方案合适'],
  ])('%s', (_, min, flat, level, title) => { expect(verdict(min, flat)).toEqual([level, title]) })

  it('标题的级别不会比两条曲线里最低的那个数轻', () => {
    const weight = { hypo: 2, low: 1, high: 0, ok: 0, basal: 0, needFood: 0 }
    const need = (bg: number) => (bg < T.hypo ? 2 : bg < T.safeLow ? 1 : 0)
    let checked = 0
    for (const role of ['bolus', 'basal'] as const) for (const maxAfter of [8, 12]) {
      for (let a = 30; a <= 70; a++) for (let b = 20; b <= a; b++) {
        const min = a / 10, flat = b / 10
        const [level, title] = verdict(min, flat, { role, maxAfter })
        expect(weight[level as keyof typeof weight], `${min} ${flat}`).toBe(need(flat))
        expect(title!.startsWith('今早没升的话'), `${min} ${flat}`).toBe(need(flat) > need(min))
        checked++
      }
    }
    expect(checked).toBeGreaterThan(1000)
  })

  it('真的试算：标题和低血糖提示说的一样；没升才会低时，卡片上没有「在范围内」「剂量偏少」这类话', () => {
    const catalog = resolveCatalog({}), titles = new Map<string, number>()
    for (const h of [8, 10, 18]) for (const trend of ['flat', 'upFast', 'down'] as const) for (const bg of [5.2, 6.5, 8, 12]) {
      for (const units of [0, 2, 4, 7]) for (const carbs of [undefined, 40]) {
        const form = { bg, trend, insulinId: 'aspart' as const, units, mealOffsetMin: 0 as const, carbs, absorptionMin: 180 }
        const result = runTrial(form, {
          now: at(h), params: { icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: DAWN }, catalog, targets: T,
          basalHabit: DAWN_HABIT, penStep: 0.5, maxBolus: 15, history: { doses: [], meals: [] },
        })
        if (result.status !== 'ok') throw new Error('expected ok')
        const s = summarizePlan({ result, form, role: 'bolus', targets: T, penStep: 0.5, staples })
        if (s.level === 'needFood') continue
        titles.set(s.title, (titles.get(s.title) ?? 0) + 1)
        const warning = result.warnings.find(w => w.code === 'PRED_HYPO' || w.code === 'PRED_LOW')
        const where = `${h} ${trend} ${bg} ${units} ${carbs}`
        expect([s.level === 'hypo', s.level === 'low'], where).toEqual([warning?.code === 'PRED_HYPO', warning?.code === 'PRED_LOW'])
        const flat = s.title.startsWith('今早没升的话')
        expect(flat, where).toBe(/^如果(今早没升|不吃东西，今早又没升)/.test(warning?.message ?? ''))
        if (flat) expect([s.inRange, s.notes.filter(n => /偏少|可换慢一点/.test(n))], where).toEqual([[], []])
      }
    }
    for (const title of ['今早没升的话可能会低血糖', '今早没升的话可能偏低', '可能会低血糖', '餐后可能偏高']) expect(titles.get(title), title).toBeGreaterThan(0)
  })

  it('最低、最高照旧写显示的曲线', () => {
    expect(summarizePlan(withFlat({ min: 6 }, 3.5)).stats).toBe(summarizePlan(mk({ min: 6 })).stats)
    expect(summarizePlan(withFlat({ min: 6 }, 3.5)).stats).toContain('预测最低 6.0（14:00）')
  })

  it('没升才会低时，不说可能偏高，也不说方案合适；先填食物的提示照旧优先', () => {
    const peak: CarbAdvice = { kind: 'range', low: 70, high: 80, flags: ['peakHigh'] }
    const s = summarizePlan(withFlat({ min: 6, maxAfter: 12, units: 6, carbs: 60, carbAdvice: peak }, 4.75))
    expect([s.level, s.title, s.notes]).toEqual(['low', '今早没升的话可能偏低', []])
    expect(JSON.stringify(s)).not.toMatch(/偏高|合适/)
    expect(verdict(6, 3.5, { units: 6, carbAdvice: peak })).toEqual(['needFood', '还没填吃什么'])
  })

  it('长效试算也看没升的那条', () => {
    expect(verdict(6, 4.75, { role: 'basal' })).toEqual(['low', '今早没升的话可能偏低'])
    expect(verdict(6, 5.5, { role: 'basal' })).toEqual(['basal', '长效试算'])
  })

  it('写明算上了多少、到什么时候；不到 0.3 不写', () => {
    const line = (rise?: number, role: 'bolus' | 'basal' = 'bolus') => {
      const m = mk({ role })
      return summarizePlan({ ...m, result: { ...m.result, ...(rise === undefined ? {} : { dawn: { rise, until: at(12) } }) } }).dawnLine
    }
    expect(line(2.7)).toBe('已算上早上会升约 2.7（到 12:00）')
    expect(line(2.7, 'basal')).toBe('已算上早上会升约 2.7（到 12:00）')
    expect(line(0.3 - 1e-12)).toBe('已算上早上会升约 0.3（到 12:00）')
    expect(line(0.29)).toBe('')
    expect(line()).toBe('')
  })

  it('最近测的和现在用的对不上时提醒，什么时候试算都写，排在更急的提醒后面', () => {
    const remind = '最近测的和现在用的对不上，可能会打多，请先到「专项校准」核对「早上会升」'
    expect(summarizePlan({ ...mk({}), dawnOutdated: true }).alerts).toEqual([remind])
    expect(summarizePlan({ ...mk({ role: 'basal' }), dawnOutdated: true }).alerts).toEqual([remind])
    const none: DoseAdvice = { kind: 'none', reason: 'hypoEvenAtZero' }
    expect(summarizePlan({ ...mk({ units: 6, carbs: 60, doseAdvice: none }), dawnOutdated: true }).alerts)
      .toEqual(['血糖可能会偏低，先不要打短效，按低血糖处理', remind])
    expect(summarizePlan({ ...mk({}), dawnOutdated: false }).alerts).toEqual([])
  })
  it('复盘里说要改小或停用时提醒；两处都说就写两行', () => {
    const review = '早餐可能打多了，请先到「复盘 → 我的系数」核对「早上会升」'
    expect(summarizePlan({ ...mk({}), dawnTooMuch: true }).alerts).toEqual([review])
    expect(summarizePlan({ ...mk({ role: 'basal' }), dawnTooMuch: true }).alerts).toEqual([review])
    expect(summarizePlan({ ...mk({}), dawnOutdated: true, dawnTooMuch: true }).alerts)
      .toEqual(['最近测的和现在用的对不上，可能会打多，请先到「专项校准」核对「早上会升」', review])
    expect(summarizePlan({ ...mk({}), dawnTooMuch: false }).alerts).toEqual([])
  })
})
