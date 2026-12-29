import { describe, expect, it } from 'vitest'
import type { CalibRecord, ParamVersion, Profile, TrialRecord } from '../../src/data/schema'
import { APP_DEFAULT_TARGETS } from '../../src/engine/params'
import type { DawnRise, InsulinId } from '../../src/engine/types'
import { candidateKey } from '../../src/ui/candidate'
import { dawnEvidence, dawnReport } from '../../src/ui/dawn'
import { buildReviewRow, type ReviewHistory, type ReviewRow } from '../../src/ui/reviewEvidence'
import { DAWN, DAWN_HABIT } from '../helpers'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
/** 12 月几号的几点 */
const at = (day: number, hour = 8, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
const now = at(26, 21) // 近 14 天是 12 月 13–26 日
const profile = {
  currentParamVersionId: 'v', bolusInsulinId: 'aspart', reviewDelayMin: 180, maxBolus: 10, curveOverrides: {},
  basalHabit: DAWN_HABIT, targets: APP_DEFAULT_TARGETS,
} as unknown as Profile
const version = (id: string, dawn?: DawnRise): ParamVersion => ({ id, createdAt: at(1), icr: 12.5, isf: 2.5, dawn, source: 'calibrated' })
/** v：现在用的，已启用；off：没启用；old：以前启用过的另一版 */
const versions = [version('v', DAWN), version('off'), version('old', DAWN)]

interface Log { trials: TrialRecord[]; history: ReviewHistory; tests: CalibRecord[] }
const empty = (): Log => ({ trials: [], history: { bg: [], doses: [], meals: [], exercises: [] }, tests: [] })
interface MealOptions {
  error?: number; minutes?: number; reviewed?: boolean; versionId?: string; insulinId?: InsulinId; units?: number
  absorptionMin?: number; key?: string; hypo?: number
}
/** 记一次早餐：起点 8，预测一直是 8，默认 3 小时后复盘。8:00 吃的，预测里算了 3.7 − 0.4 = 3.3 */
function eat(log: Log, start: number, o: MealOptions = {}): void {
  const { error = 0, minutes = 180, reviewed = true, versionId = 'v', insulinId = 'aspart', units = 4, absorptionMin = 180,
    key = candidateKey(profile), hypo = APP_DEFAULT_TARGETS.hypo } = o
  const id = String(start), measured = start + minutes * MIN
  log.trials.push({
    id, createdAt: start, paramVersionId: versionId, targets: { ...APP_DEFAULT_TARGETS, hypo }, warnings: [],
    form: { bg: 8, trend: 'flat', insulinId, units, carbs: 45, mealOffsetMin: 0, absorptionMin },
    prediction: [{ t: start, bg: 8 }, { t: start + 360 * MIN, bg: 8 }], doseId: 'd' + id, mealId: 'm' + id, bgId: 'b' + id,
    review: { dueAt: measured, ...(reviewed && { actualBg: 8 + error, measuredAt: measured, bgId: 'r' + id }) },
    context: { iob: 0, durationMin: 300, curveOverrides: {}, exerciseScale: 1, contextKey: key, basalHabit: DAWN_HABIT },
  })
  log.history.doses.push({ id: 'd' + id, time: start, insulinId, units, role: 'bolus', source: 'trial' })
  log.history.meals.push({ id: 'm' + id, time: start, totalCarbs: 45, absorptionMin, items: [] })
  measure(log, start, 8, 'b' + id)
  if (reviewed) measure(log, measured, 8 + error, 'r' + id)
}
const measure = (log: Log, time: number, value: number, id = 'x' + time) =>
  log.history.bg.push({ id, time, value, trend: 'flat', source: 'manual' })
/** 从 first 日起每天一次 */
function days(log: Log, first: number, errors: number[], o: MealOptions = {}): Log {
  errors.forEach((error, i) => eat(log, at(first + i), { error, ...o }))
  return log
}
/** 和应用读取的顺序一样：试算新的在前，历史按时间升序 */
function input(log: Log, dawn: DawnRise | undefined, more: { now?: number; profile?: Profile; versions?: ParamVersion[]; hypo?: number } = {}) {
  const until = more.now ?? now
  log.trials.sort((a, b) => b.createdAt - a.createdAt)
  for (const list of Object.values(log.history)) (list as { time: number }[]).sort((a, b) => a.time - b.time)
  const rows: ReviewRow[] = log.trials.filter(t => t.review?.actualBg !== undefined).map(t => buildReviewRow(t, log.history, until))
  return {
    ...log, rows, versions: more.versions ?? versions, profile: more.profile ?? profile, now: until,
    params: { icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn }, targets: { ...APP_DEFAULT_TARGETS, hypo: more.hypo ?? 3.9 },
  }
}
const report = (log: Log, dawn = DAWN, more: Parameters<typeof input>[2] = {}) => dawnReport(input(log, dawn, more))
const evidence = (log: Log, more: Parameters<typeof input>[2] = {}) => dawnEvidence(input(log, DAWN, more))

describe('dawnReport：用哪些早餐', () => {
  it('3 天早餐平均低于预计：建议按比例改小', () => {
    const r = report(days(empty(), 20, [-1, -0.5, -0.5]))
    expect(r).toMatchObject({ days: 3, advice: { kind: 'reduce', dawn: { basal: DAWN_HABIT } } })
    expect(r.advice.kind === 'reduce' && r.advice.dawn.points.map(p => p.left)).toEqual([2.9, 2.4, 2.1, 0.3, 0])
    expect(r.meanError).toBeCloseTo(-2 / 3)
  })
  it('没有记录', () => {
    expect(report(empty())).toEqual({ advice: { kind: 'wait', days: 0 }, days: 0, meanError: 0 })
  })
  it('预测里算进去不到 0.5 的不算：快测完时才吃的', () => {
    const late = (minute: number, dawn?: DawnRise) => {
      const log = empty()
      for (const day of [20, 21, 22]) eat(log, at(day, 10, minute), { error: -1 })
      return report(log, dawn).days
    }
    expect(late(57)).toBe(3) // 剩 0.52
    expect(late(58)).toBe(0) // 剩 0.48
    // 两次测试合起来的那条：10:55 剩 0.43
    const merged: DawnRise = { ...DAWN, points: [[485, 3], [540, 2.7], [545, 2.6], [600, 1.8], [605, 1.7], [660, 0.3], [665, 0.1], [720, 0]]
      .map(([min, left]) => ({ min: min!, left: left! })) }
    expect(late(55, merged)).toBe(0)
  })
  it.each<[string, MealOptions]>([
    ['旧版本', { versionId: 'old' }], ['换过设置', { key: 'other' }], ['另一种短效', { insulinId: 'lispro' }],
    ['核对太早', { minutes: 120 }], ['快糖', { absorptionMin: 60 }], ['没复盘', { reviewed: false }],
  ])('%s的不算', (_, o) => {
    expect(report(days(empty(), 20, [-1, -1, -1], o))).toMatchObject({ days: 0, advice: { kind: 'wait', days: 0 } })
  })
  it('午餐、近 14 天以前的不算', () => {
    const log = days(empty(), 12, [-1, -1, -1])
    eat(log, at(20, 12), { error: -1 })
    expect(report(log).advice).toEqual({ kind: 'wait', days: 2 })
  })
  it('早餐后有过低血糖：先停用，不看哪一版、有没有复盘；15 天前的不管', () => {
    const LOW = { kind: 'stop', reason: 'low' }
    for (const o of [{}, { reviewed: false }, { versionId: 'off' }, { insulinId: 'lispro' as const }]) {
      const log = days(empty(), 20, [1, 1, 1])
      eat(log, at(24), o)
      measure(log, at(24, 10), 3.5)
      expect(report(log).advice).toEqual(LOW)
    }
    const early = empty()
    eat(early, at(12))
    measure(early, at(12, 10), 3.5)
    expect(report(early).advice).toEqual({ kind: 'wait', days: 0 })
  })
})

describe('dawnEvidence：近 14 天有没有低血糖', () => {
  const lowAt = (time: number, value = 3.8, more = {}) => {
    const log = empty()
    measure(log, time, value)
    return evidence(log, more).recentLow
  }
  it('任何一次手记低于低血糖线，从现在往前数 14 个 24 小时', () => {
    expect(evidence(empty()).recentLow).toBe(false)
    expect(lowAt(at(25, 3))).toBe(true)
    expect(lowAt(at(25, 3), 3.9)).toBe(false)
    expect(lowAt(at(25, 3), 4.1, { hypo: 4.2 })).toBe(true)
    expect(lowAt(now - 14 * DAY)).toBe(true) // 比 14 个本地日早 3 小时
    expect(lowAt(now - 14 * DAY - HOUR)).toBe(false)
  })
  it('试算当时的低血糖线更高：按当时的算', () => {
    const log = empty()
    eat(log, at(24, 18), { reviewed: false, hypo: 4.3 })
    measure(log, at(24, 20), 4.1)
    expect(evidence(log).recentLow).toBe(true)
  })
  it('复盘里填过低血糖，那条血糖记录删了也算', () => {
    const low = (day: number, error: number, hypo?: number) => {
      const log = empty()
      eat(log, at(day, 18), { error })
      log.history.bg = log.history.bg.filter(b => b.value > 5)
      return evidence(log, { hypo }).recentLow
    }
    expect(low(24, -4.5)).toBe(true)
    expect(low(24, -3.9)).toBe(false)
    expect(low(24, -3.9, 4.3)).toBe(true) // 按现在的线才算低
    expect(low(11, -4.5)).toBe(false)
  })
  it('专项测试中途偏低停过，或者填的最低偏低：哪一步都算', () => {
    const test = (over: Partial<CalibRecord>) => evidence({ ...empty(), tests: [{
      id: 't', kind: 'meal', insulinId: 'aspart', startedAt: at(20, 12), dueAt: at(20, 17), startBg: 8, status: 'void', voidReason: 'low', finishedAt: at(20, 14), ...over,
    }] }).recentLow
    for (const kind of ['basal', 'dawn', 'meal', 'correction'] as const) expect(test({ kind })).toBe(true)
    expect(test({ voidReason: 'cancelled' })).toBe(false)
    expect(test({ voidReason: 'interfered' })).toBe(false)
    const done = { kind: 'basal', status: 'done', voidReason: undefined, maxBg: 8 } as const
    expect(test({ ...done, minBg: 3.8 })).toBe(true)
    expect(test({ ...done, minBg: 7 })).toBe(false)
    expect(test({ finishedAt: now - 14 * DAY })).toBe(true)
    expect(test({ finishedAt: now - 14 * DAY - HOUR })).toBe(false)
  })
})

describe('dawnEvidence：最后一次打多了是什么时候', () => {
  const tooMuch = (log: Log, more: Parameters<typeof input>[2] = {}) => evidence(log, more).tooMuchAt
  /** 换到别的版本以后 */
  const now2 = (id: string) => ({ profile: { ...profile, currentParamVersionId: id } })

  it('复盘说过改小或停用，从那次早餐算起；停用、恢复旧版本以后也一样', () => {
    for (const errors of [[-1, -0.5, -0.5], [-2.5, -2.5, -2]]) {
      const log = days(empty(), 20, errors)
      for (const more of [{}, now2('off'), now2('old')]) expect(tooMuch(log, more)).toBe(at(22))
    }
  })
  it('只低一点点、偏高、不满 3 天的都不算', () => {
    for (const errors of [[-0.2, -0.1, -0.1], [1, 1, 1], [-2, -2]]) expect(tooMuch(days(empty(), 20, errors))).toBeUndefined()
  })
  it('没启用的那几天合计低于预计也算', () => {
    expect(tooMuch(days(empty(), 20, [-0.2, -0.1, -0.1], { versionId: 'off' }))).toBe(at(22))
    expect(tooMuch(days(empty(), 20, [1, 1, 1], { versionId: 'off' }))).toBeUndefined()
  })
  it('分在两个版本、两种设置里各 2 天，不合起来看', () => {
    for (const o of [{ versionId: 'old' }, { key: 'other' }, { minutes: 240 }]) {
      expect(tooMuch(days(days(empty(), 18, [-1, -1]), 20, [-1, -1], o))).toBeUndefined()
    }
  })
  it('启用的版本里，算进去不到 0.5 的早餐不能把偏低抵消掉', () => {
    const log = days(days(empty(), 20, [-1]), 22, [-0.5, -0.5])
    eat(log, at(21, 10, 58), { error: 9 })
    expect(tooMuch(log)).toBe(at(23))
    expect(report(log).advice.kind).toBe('reduce')
  })
  it('更早的偏高过期以后卡片才说打多了：之后没有新的早餐也算', () => {
    const log = days(days(empty(), 8, [3, 3, 3]), 20, [-1, -1, -1])
    expect(report(log).advice.kind).toBe('reduce')
    expect(tooMuch(log)).toBe(at(22))
  })
  it('早餐后低过也算，和偏低的比，取晚的', () => {
    const log = empty()
    eat(log, at(24), { reviewed: false, versionId: 'off' })
    measure(log, at(24, 10), 3.5)
    expect(tooMuch(log)).toBe(at(24))
    expect(tooMuch(days(log, 20, [-1, -1, -1]))).toBe(at(24))
    const later = days(empty(), 23, [-1, -1, -1])
    eat(later, at(20), { reviewed: false })
    measure(later, at(20, 10), 3.5)
    expect(tooMuch(later)).toBe(at(25))
  })
  it('午餐、没打短效的、不可靠的都不算', () => {
    const lunch = empty(), snacked = days(empty(), 20, [-1, -1, -1])
    for (const day of [20, 21, 22]) {
      eat(lunch, at(day, 12), { error: -1 })
      snacked.history.meals.push({ id: 's' + day, time: at(day, 9), totalCarbs: 20, absorptionMin: 60, items: [] })
    }
    for (const log of [lunch, snacked, days(empty(), 20, [-1, -1, -1], { units: 0 })]) expect(tooMuch(log)).toBeUndefined()
  })
})
