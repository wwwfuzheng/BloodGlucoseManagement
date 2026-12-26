import { describe, expect, it } from 'vitest'
import type { TrialRecord } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { buildReviewRow, matchingReadings, reviewTimes, type ReviewHistory } from '../../src/ui/reviewEvidence'

const min = 60_000
const start = new Date(2026, 7, 5, 10).getTime()
const at = (x: number) => start + min * x
const t: TrialRecord = {
  id: 't', createdAt: start, paramVersionId: 'v', targets: DEFAULT_TARGETS, warnings: [],
  form: { bg: 7, trend: 'flat', insulinId: 'aspart', units: 4, carbs: 40, mealOffsetMin: 15, absorptionMin: 180 },
  doseId: 'd', mealId: 'm', bgId: 'b',
  prediction: [{ t: start, bg: 7 }, { t: at(300), bg: 12 }],
  review: { dueAt: at(180), actualBg: 8, measuredAt: at(178), bgId: 'r', filledAt: at(190), interfered: false },
  context: { iob: 0, durationMin: 300, curveOverrides: {}, exerciseScale: 1, contextKey: 'ctx',
    basalHabit: { insulinId: 'glargineU300', times: ['21:30'], unitsPerDose: 12 } },
}
function history(): ReviewHistory {
  return {
    bg: [{ id: 'b', time: start, value: 7, source: 'trial', trend: 'flat' },
      { id: 'r', time: at(178), value: 8, source: 'manual' }],
    meals: [{ id: 'm', time: at(15), totalCarbs: 40, absorptionMin: 180, items: [] }],
    doses: [{ id: 'd', time: start, insulinId: 'aspart', units: 4, role: 'bolus', source: 'trial' }],
    exercises: [],
  }
}
describe('长效时间和习惯时间相差不超过 1 小时，不算干扰', () => {
  const HOUR = 60 * min
  /** 在 from 开始试算，按这些时刻记长效 */
  function quality(times: string[], doses: (number | { time: number; units?: number; insulinId?: 'degludec' })[], from = start) {
    const shift = from - start, move = <T extends { time: number }>(rows: T[]) => rows.map(r => ({ ...r, time: r.time + shift }))
    const h = history(), basalHabit = { ...t.context!.basalHabit, times }
    const trial: TrialRecord = {
      ...t, createdAt: from, context: { ...t.context!, basalHabit }, prediction: t.prediction.map(p => ({ ...p, t: p.t + shift })),
      review: { ...t.review!, dueAt: t.review!.dueAt + shift, measuredAt: t.review!.measuredAt! + shift },
    }
    const basal = doses.map(d => typeof d === 'number' ? { time: d } : d).map((d, i) => ({
      insulinId: basalHabit.insulinId, units: basalHabit.unitsPerDose, ...d, id: 'basal' + i, role: 'basal' as const, source: 'manual' as const,
    }))
    const all: ReviewHistory = { ...h, bg: move(h.bg), meals: move(h.meals), doses: [...move(h.doses), ...basal].sort((a, b) => a.time - b.time) }
    return buildReviewRow(trial, all, from + 400 * min).quality
  }

  it('习惯 11:00：提前或推后都可以，60 分钟以内算同一针', () => {
    expect(quality(['11:00'], [at(88)])).toBe('strong')
    expect(quality(['11:00'], [at(32)])).toBe('strong')
    expect(quality(['11:00'], [at(120)])).toBe('strong')
    expect(quality(['11:00'], [at(121)])).toBe('excluded')
  })
  it('按记录上显示的时分比较，秒数不影响', () => {
    expect(quality(['11:00'], [at(120) + 59_000])).toBe('strong')
    expect(quality(['12:00'], [at(60)])).toBe('strong')
    expect(quality(['12:00'], [at(60) - 1000])).toBe('excluded')
  })
  it('种类或剂量不同仍算干扰', () => {
    expect(quality(['11:00'], [{ time: at(70), units: 13 }])).toBe('excluded')
    expect(quality(['11:00'], [{ time: at(70), insulinId: 'degludec' }])).toBe('excluded')
  })
  it('同一个习惯时间只能用一次，试算前已经打过的也算', () => {
    expect(quality(['11:00'], [at(50), at(70)])).toBe('excluded')
    expect(quality(['10:00'], [at(-5), at(30)])).toBe('excluded')
    expect(quality(['10:00'], [at(30)])).toBe('strong')
  })
  it('一天两次时各对各的习惯时间', () => {
    expect(quality(['10:15', '12:30'], [at(20), at(140)])).toBe('strong')
    expect(quality(['10:20', '11:00'], [at(25), at(55)])).toBe('strong') // 两个都在 1 小时内时取最近的
  })
  it('跨过午夜也能对上', () => {
    const night = start + 12 * HOUR // 22:00
    expect(quality(['23:30'], [night + 130 * min], night)).toBe('strong') // 次日 00:10
    expect(quality(['00:10'], [night + 90 * min], night)).toBe('strong') // 前一天 23:30
    expect(quality(['23:30'], [night + 151 * min], night)).toBe('excluded') // 次日 00:31
  })
})
describe('按原始试算核对实测', () => {
  it('试算当时有前餐或运动，删除这些历史记录也不能升级为可供核对', () => {
    for (const flags of [{ priorMeal:true }, { recentExercise:true }]) {
      const trial = { ...t, context: { ...t.context!, ...flags } }
      expect(buildReviewRow(trial,history(),at(315)).quality).toBe('standard')
    }
  })
  it('试算期间出现不同剂量、针型、时间或重复的长效时不能作为可靠样本', () => {
    const habit = { ...t.context!.basalHabit, times:['11:00'] }
    const trial = { ...t, context:{ ...t.context!, basalHabit:habit } }
    const dose = { id:'basal', time:at(60), insulinId:habit.insulinId, units:habit.unitsPerDose, role:'basal' as const, source:'manual' as const }
    const h = history()
    h.doses.push(dose)
    expect(buildReviewRow(trial,h,at(400)).quality).toBe('strong')
    for (const extra of [[{ ...dose, units:15 }], [{ ...dose, insulinId:'degludec' as const }],
      [{ ...dose, time:at(121) }], [dose, { ...dose, id:'duplicate' }]]) {
      const h = history()
      h.doses.push(...extra)
      const row = buildReviewRow(trial,h,at(400))
      expect(row.quality).toBe('excluded')
      expect(row.reasons.join('')).toContain('长效')
    }
  })
  it('保留实测时间，按实测时刻插值，旧记录没有上下文只算普通', () => {
    const row = buildReviewRow(t, history(), at(400))
    expect(row.quality).toBe('strong')
    expect(row.points[0]).toMatchObject({ time: at(178), minutes: 178, value: 8, end: false })
    expect(row.points[0]!.predicted).toBeCloseTo(7 + 178 / 60)
    expect(buildReviewRow({ ...t, context: undefined }, history(), at(400)).quality).toBe('standard')
  })
  it('只匹配前后 5 分钟内的实测，保留冲突读数供选择，不用未来和试算起点', () => {
    const b = history().bg
    b.push({ id: 'same', time: at(180), value: 7, source: 'manual' }, { id: 'b', time: at(180), value: 9, source: 'trial' },
      { id: 'late', time: at(181), value: 4, source: 'manual' }, { id: 'early', time: at(174), value: 5, source: 'manual' })
    expect(matchingReadings(t, b, at(180)).map(x => x.id)).toEqual(['same', 'r'])
  })
  it('只出现已经过去的可补记时刻，不重复主点，末期来自原药效模型', () => {
    expect(reviewTimes(t, at(230))).toEqual([at(60), at(120)])
    expect(reviewTimes(t, at(310))).toEqual([at(60), at(120), at(300)])
    const h = history()
    h.bg.push({ id: 'end', time: at(300), value: 7, source: 'manual' })
    expect(buildReviewRow(t, h, at(320)).points.at(-1)).toMatchObject({ time: at(300), end: true })
  })
  it('有干扰仍记低血糖，发生加餐、额外短效或运动时排除', () => {
    const h = history()
    h.bg.splice(1, 0, { id: 'low', time: at(47), value: 3.2, source: 'manual' })
    h.exercises.push({ id: 'x', time: at(40), kind: 'walk', durationMin: 10, source: 'manual' })
    h.doses.push({ ...h.doses[0]!, time: at(120), id: 'another' })
    h.meals.push({ ...h.meals[0]!, time: at(70), id: 'snack' })
    const row = buildReviewRow(t, h, at(300))
    expect(row).toMatchObject({ quality: 'excluded', low: true, firstLowAt: at(47) })
    expect(row.reasons.join('')).toMatch(/运动/)
    expect(row.reasons.join('')).toMatch(/短效/)
    expect(row.reasons.join('')).toMatch(/进食/)
  })
  it('计划内运动不会重复当作额外运动，药物残余或慢餐降低证据等级', () => {
    const h = history()
    h.exercises.push({ id: 'x', time: at(30), kind: 'walk', durationMin: 10, source: 'trial' })
    const plan = { ...t, exerciseId: 'x', form: { ...t.form, exercise: { kind: 'walk' as const, durationMin: 10, offsetMin: 30 as const } } }
    expect(buildReviewRow(plan, h, at(300)).quality).toBe('standard')
    expect(buildReviewRow({ ...t, context: { ...t.context!, iob: 1 } }, history(), at(300)).quality).toBe('standard')
  })
  it.each(['dose', 'meal', 'start', 'outcome', 'missing', 'flag'])('下次读取重新排除已更改或已删除的关联记录 %s', type => {
    const h = history()
    const trial = structuredClone(t)
    if (type === 'dose') h.doses[0]!.units++
    if (type === 'meal') h.meals[0]!.totalCarbs++
    if (type === 'start') h.bg[0]!.value++
    if (type === 'outcome') h.bg[1]!.value++
    if (type === 'missing') h.bg.pop()
    if (type === 'flag') trial.review!.interfered = true
    expect(buildReviewRow(trial, h, at(300)).quality).toBe('excluded')
  })
})

it('主点之后、药效末期前的手记低血糖仍提示，末期不必恰好有实测', () => {
  const h = history()
  h.bg.push({ id: 'later', time: at(220), value: 3.2, source: 'manual' })
  expect(buildReviewRow(t, h, at(320))).toMatchObject({ low: true, firstLowAt: at(220) })
})
it.each(['meal','dose','exercise'])('主点之后的 %s 只影响之后的附加点，仍需核对低血糖', type => {
  const h = history()
  h.bg.push({ id: 'end', time: at(300), value: 3.2, source:'manual' })
  if (type === 'meal') h.meals.push({ ...h.meals[0]!, id:'m2', time:at(240) })
  if (type === 'dose') h.doses.push({ ...h.doses[0]!, id:'d2', time:at(240) })
  if (type === 'exercise') h.exercises.push({ id:'x', time:at(240), kind:'walk', durationMin:20, source:'manual' })
  const row = buildReviewRow(t,h,at(320))
  expect(row).toMatchObject({ quality:'strong', low:true, firstLowAt:at(300) })
  expect(row.points.map(p => p.time)).toEqual([at(178)])
})
it('补记了试算前仍有作用的上一针，不能作为独立核对依据', () => {
  const h = history()
  h.doses.unshift({ ...h.doses[0]!, time: at(-10), id: 'before' })
  expect(buildReviewRow(t, h, at(320)).quality).not.toBe('strong')
})

it('作用末期后 2 分钟匹配到的低血糖也计入风险', () => {
  const h = history()
  h.bg.push({ id: 'low', time: at(302), value: 3.3, source: 'manual' })
  const row = buildReviewRow({ ...t, prediction: [{ t: start, bg: 7 }, { t: at(360), bg: 9 }] }, h, at(320))
  expect(row.points.at(-1)).toMatchObject({ end: true, value: 3.3 })
  expect(row.firstLowAt).toBe(at(302))
})
