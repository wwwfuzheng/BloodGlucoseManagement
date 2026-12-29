import type { CarbFlag } from '../engine/advise'
import type { TrialForm, TrialResult } from '../engine/trial'
import { lowestPoint } from '../engine/predict'
import type { FoodPortion, Targets } from '../engine/types'
import { portionText } from '../engine/portions'
import { formatHHmm } from '../engine/time'

export type PlanLevel = 'hypo' | 'low' | 'high' | 'ok' | 'needFood' | 'basal'
export interface PlanAdjustment { kind: 'carbs' | 'units'; value: number; label: string }
export interface PlanSummary {
  level: PlanLevel; title: string; stats: string
  adjustmentHints: Partial<Record<PlanAdjustment['kind'], string>>
  adjustments: PlanAdjustment[]; inRange: string[]; portion: string; notes: string[]
  /** 最强的几条提醒（吃多少都难免低血糖、吸收太慢、先不要打短效），单独醒目显示 */
  alerts: string[]
  /** 运动对预测的影响（没有或影响很小时为空字符串） */
  exerciseLine: string
  /** 这次试算用了早餐系数时说明一下（没用到为空字符串） */
  breakfastLine: string
  /** 预测里算上了早上会升多少（没算或很少时为空字符串） */
  dawnLine: string
}

export const ADVICE_COPY: {
  carbFlags: Record<CarbFlag, string>
  carbNone: { timingMismatch: string; cannotAvoidHypo: string }
  doseFlags: { safetyLowered: string; overMax: string }
  doseNone: string
} = {
  carbFlags: {
    safetyRaisedLow: '为避免低血糖，已提高最少碳水量',
    safetyOverBand: '餐后可能偏高一些，但先避免低血糖',
    peakHigh: '餐后可能偏高，可换慢一点的食物或提前打针',
    noCarbsNeeded: '按这个剂量，不吃也不会降到目标，剂量可能偏少',
    doseLarge: '这个剂量对一餐来说偏大，请再确认',
  },
  carbNone: {
    timingMismatch: '这餐吸收较慢，打完马上吃会先降后升。可以考虑饭后再打、减少剂量，或换吸收快一点的食物',
    cannotAvoidHypo: '按这个剂量，吃多少都难以避免低血糖，建议减少剂量',
  },
  doseFlags: {
    safetyLowered: '为避免低血糖，已下调参考剂量',
    overMax: '参考剂量超过单次上限，请再确认',
  },
  doseNone: '血糖可能会偏低，先不要打短效，按低血糖处理',
}

/** 只运动时，吃到上限也避免不了低血糖 */
export const EXERCISE_HYPO_ALERT = '运动可能让血糖降到低血糖：先吃 15 克快糖、复测后再决定，或这次缩短时间、改成走路'
/** 最近的测试说明现在用的「早上会升」该改小或停用：处理之前一直提醒 */
export const DAWN_OUTDATED_ALERT = '最近测的和现在用的对不上，可能会打多，请先到「专项校准」核对「早上会升」'
/** 复盘里「早上会升」那张卡片说要改小或停用 */
export const DAWN_TOO_MUCH_ALERT = '早餐可能打多了，请先到「复盘 → 我的系数」核对「早上会升」'
/** 只运动、血糖低于 5.0 时（取代黄色的运动前补糖提示） */
export const EXERCISE_LOW_START_NOTE = '血糖升到 5.0 以上再去运动'

/** 建议范围里取一个克数：中点取整到 5，夹在 [low, high] 内（计划卡片的按钮和确认前的选择共用） */
export function suggestedGrams(low: number, high: number): number {
  return Math.min(high, Math.max(low, Math.round((low + high) / 2 / 5) * 5))
}

const fmt = (v: number): string => (v < 2 ? '<2' : v.toFixed(1))
export const range = (low: number, high: number): string => (low === high ? `${low}` : `${low}–${high}`)

export function summarizePlan(a: {
  result: Extract<TrialResult, { status: 'ok' }>; form: TrialForm; role: 'bolus' | 'basal'
  targets: Targets; penStep: number; staples: FoodPortion[]; maxBolus?: number
  exercise?: { names: string[]; recent: boolean }
  /** 刚按建议填了运动前补糖（只运动、不打短效）：不再给"改打 X 单位"的按钮，运动前不劝人打针 */
  snackApplied?: boolean
  /** 「早上会升」该改小或停用了：最近的测试说的，和复盘说的（trial store 的两个同名 getter） */
  dawnOutdated?: boolean
  dawnTooMuch?: boolean
}): PlanSummary {
  const { result, form, role, targets, penStep, staples, maxBolus, exercise, snackApplied, dawnOutdated, dawnTooMuch } = a
  const { points, min } = result.prediction
  const lowest = lowestPoint(result.prediction).bg
  const after = points.length > 1 ? points.slice(1) : points
  const maxPt = after.reduce((m, p) => (p.bg > m.bg ? p : m), after[0])
  const stats = `预测最低 ${fmt(min.bg)}（${formatHHmm(min.t)}）· 最高 ${fmt(maxPt.bg)}（${formatHHmm(maxPt.t)}）`

  const units = Number.isFinite(form.units) ? form.units : 0
  const hasCarbs = form.carbs !== undefined && form.carbs > 0
  const ca = result.carbAdvice
  const da = result.doseAdvice

  // 只运动（不打短效、不吃东西）时，建议运动前先吃一点；吃多少都避免不了低血糖时给提醒
  const exerciseOnly = role === 'bolus' && units === 0 && !hasCarbs && form.exercise !== undefined
  const snackAdvice = exerciseOnly && ca?.kind === 'range' && ca.low > 0 ? ca : undefined
  const exerciseHypo = exerciseOnly && ca?.kind === 'none'
  const snackX = snackAdvice ? suggestedGrams(snackAdvice.low, snackAdvice.high) : 0

  // 会不会低按「今早没升」的最低点定，和建议、上面的低血糖提示一致。显示的曲线没低到这条线时，标题写明是没升才会
  const ifFlat = (line: number, title: string) => (min.bg < line ? title : `今早没升的话${title}`)
  let level: PlanLevel
  let title: string
  if (snackAdvice) { level = 'needFood'; title = `运动前建议先吃 ${snackX} 克` }
  else if (units > 0 && !hasCarbs && ca?.kind === 'range' && ca.low > 0) { level = 'needFood'; title = '还没填吃什么' }
  else if (lowest < targets.hypo) { level = 'hypo'; title = ifFlat(targets.hypo, '可能会低血糖') }
  else if (lowest < targets.safeLow) { level = 'low'; title = ifFlat(targets.safeLow, '可能偏低') }
  else if (role === 'basal') { level = 'basal'; title = '长效试算' }
  else if (maxPt.bg > targets.high) { level = 'high'; title = '餐后可能偏高' }
  else { level = 'ok'; title = '这个方案合适' }

  const adjustments: PlanAdjustment[] = []
  const inRange: string[] = []
  let portion = ''

  if (snackAdvice) {
    adjustments.push({ kind: 'carbs', value: snackX, label: `按建议吃 ${snackX} 克` })
    portion = portionText(snackX, staples)
  }
  if (role === 'bolus') {
    if (units > 0 && ca?.kind === 'range' && ca.high > 0) {
      const x = suggestedGrams(ca.low, ca.high)
      if (x <= 0) { /* 没有可建议的克数 */ }
      else if (!hasCarbs) adjustments.push({ kind: 'carbs', value: x, label: `按建议吃 ${x} 克` })
      else if (form.carbs! < ca.low || form.carbs! > ca.high) adjustments.push({ kind: 'carbs', value: x, label: `改为吃 ${x} 克` })
      else inRange.push(`✓ 饭量在建议范围内（${range(ca.low, ca.high)} 克）`)
      if (adjustments.some(a => a.kind === 'carbs')) portion = portionText(x, staples)
    }
    if (hasCarbs && da?.kind === 'range') {
      const step = Number.isFinite(penStep) && penStep > 0 ? penStep : 1
      const raw = Math.floor((da.low + da.high) / 2 / step + 1e-9) * step
      const v = Math.round(raw * 100) / 100
      if (units < da.low || units > da.high) {
        // 不能建议超过用户自己设的单次上限；0 单位说得明白些
        if (!snackApplied && !(maxBolus !== undefined && v > maxBolus)) {
          adjustments.push({ kind: 'units', value: v, label: v === 0 ? '这次先不打短效' : `改打 ${v} 单位` })
        }
      }
      else inRange.push(`✓ 剂量在参考范围内（${range(da.low, da.high)} 单位）`)
    }
  }

  const notes: string[] = []
  const alerts: string[] = []
  const lowSide = level === 'hypo' || level === 'low'
  if (ca) {
    if (ca.kind === 'range') {
      ca.flags.forEach(f => {
        if (f === 'peakHigh' && lowSide) return // 已经偏低时不再说「可能偏高」
        notes.push(ADVICE_COPY.carbFlags[f])
      })
    } else alerts.push(exerciseHypo ? EXERCISE_HYPO_ALERT : ADVICE_COPY.carbNone[ca.reason])
  }
  if (da) {
    if (da.kind === 'range') da.flags.forEach(f => notes.push(ADVICE_COPY.doseFlags[f]))
    else alerts.push(ADVICE_COPY.doseNone)
  }
  if (dawnOutdated) alerts.push(DAWN_OUTDATED_ALERT)
  if (dawnTooMuch) alerts.push(DAWN_TOO_MUCH_ALERT)

  // 卡片已经说了吃多少（或先吃快糖、复测），不再出黄色补糖提示；血糖低于 5.0 时补上"升到 5.0 以上再去"
  if ((snackAdvice || exerciseHypo) && form.bg !== undefined && form.bg < 5.0) notes.push(EXERCISE_LOW_START_NOTE)
  if (form.exercise || exercise?.recent) notes.push('运动后 6–15 小时容易低血糖，睡前多测一次')

  let exerciseLine = ''
  const effect = Math.abs(result.exerciseEffect)
  if (exercise && exercise.names.length > 0 && Number.isFinite(effect) && effect >= 0.3) {
    const h = Math.round(result.prediction.horizonMin / 60 * 2) / 2
    exerciseLine = `运动预计让未来 ${h} 小时血糖多降约 ${effect.toFixed(1)}（${exercise.names.join('、')}）`
  }

  const breakfastLine = result.breakfastIcr === undefined ? '' : `早餐按 1 单位抵约 ${result.breakfastIcr} 克碳水算`
  // 加一点余量，免得浮点误差让正好 0.3 的不写
  const dawnLine = result.dawn && result.dawn.rise >= 0.3 - 1e-9
    ? `已算上早上会升约 ${result.dawn.rise.toFixed(1)}（到 ${formatHHmm(result.dawn.until)}）` : ''

  // 只解释已经通过筛选的操作，不扩展范围，也不将两个不同前提的建议合成一组。
  const adjustmentHints: PlanSummary['adjustmentHints'] = {}
  if (role === 'bolus' && !exerciseOnly) {
    if (adjustments.some(a => a.kind === 'carbs') && ca?.kind === 'range' && ca.low < ca.high) {
      adjustmentHints.carbs = `剂量不变，碳水参考约 ${range(ca.low, ca.high)} 克`
    }
    if (adjustments.some(a => a.kind === 'units') && da?.kind === 'range' && da.low < da.high
      && (maxBolus === undefined || da.high <= maxBolus)) {
      adjustmentHints.units = `饭量不变，短效参考约 ${range(da.low, da.high)} 单位`
    }
  }
  return { level, title, stats, adjustments, adjustmentHints, inRange, portion, notes, alerts, exerciseLine, breakfastLine, dawnLine }
}

export type BgZone = { level: 'hypo' | 'low' | 'ok' | 'high'; label: '低血糖' | '偏低' | '正常' | '偏高' }

export function bgZone(bg: number | undefined, targets: Targets): BgZone | undefined {
  if (bg === undefined || !Number.isFinite(bg)) return undefined
  if (bg < targets.hypo) return { level: 'hypo', label: '低血糖' }
  if (bg < targets.safeLow) return { level: 'low', label: '偏低' }
  if (bg > targets.high) return { level: 'high', label: '偏高' }
  return { level: 'ok', label: '正常' }
}
