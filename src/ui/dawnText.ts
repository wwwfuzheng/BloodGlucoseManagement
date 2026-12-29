import { CALIB, calibMealDelayMin } from '../engine/calibrate'
import { DAWN_RULES, dawnLeft } from '../engine/dawn'
import { DAWN_TEST, type DawnChange, type DawnNeed, type DawnState, type DawnStop, type DawnWhy } from '../engine/dawnTest'
import type { DawnAdvice } from '../engine/dawnReview'
import { localTimeOn } from '../engine/time'
import { runTrial, type TrialContext, type TrialForm } from '../engine/trial'
import type { DawnPoint, DawnRise, EpochMs, InsulinId, Params } from '../engine/types'
import { clock, type StepStatus } from './calibrate'
import { breakfastLine, dawnParts, dawnSpan } from './paramText'
import { range } from './planSummary'

/** 「早上会升」在页面上怎么写。数据怎么算在 engine/dawnTest.ts 和 ui/dawn.ts */

const fmt = (left: number): string => left.toFixed(1)
function riseText(points: DawnPoint[]): string {
  const { from, to, total } = dawnParts(points)
  return `${from} 到 ${to} 约升 ${total}`
}

/** 几次测试合起来的结果 */
function verdictText({ status, points }: DawnState['merge']): string {
  switch (status) {
    case 'none': case 'more': return ''
    case 'ok': return `按升得少的算：${riseText(points!)}`
    case 'small': return points![0]!.left > 0 ? `合起来约升 ${fmt(points![0]!.left)}，升得不多，不用设。` : '合起来几乎没升，不用设。'
    case 'steady': return '早上是稳的，不用设。'
    case 'notDaily': return '不是每天都升，先不启用。'
    case 'falling': return '血糖在降，可能是长效的问题。请带着结果找医生，先不要改系数。'
    case 'short': return '几次测的时间差得太多。请从差不多的时间开始，再测一次。'
  }
}
/** 不管启用没有都要说的 */
const mergeFacts = ({ capped, otherHabit }: DawnState['merge']): string[] => [
  capped ? '超过 4.0 的部分没有算。升这么多，请带着曲线找医生。' : '',
  otherHabit > 0 ? `长效改过，之前测的 ${otherHabit} 次不算。` : '',
]

/** 还没启用时，测试说明了什么 */
export function mergeText({ merge }: DawnState): string[] {
  // 在降的先找医生，不催着再测
  const unclear = merge.unclear && merge.status !== 'falling' ? '有一次中间升过又回来了，看不准，换一天再测。' : ''
  return [verdictText(merge), unclear, ...mergeFacts(merge)].filter(Boolean)
}

/** 启用还差什么。inUse：已经启用，差的是改大的条件 */
export function needText(n: DawnNeed, inUse = false): string {
  switch (n) {
    case 'afternoon': return '还要在下午把第 1 步测通过一次，近 14 天内、长效和现在一样。'
    case 'afternoonFail': return '下午不吃不打也在变，更像是长效的问题。请找医生，先不能启用。'
    case 'basalChanged':
      return `近 ${CALIB.steadyDays} 天记过的长效和现在设置里的不一样，满 ${CALIB.steadyDays} 天再${inUse ? '改大' : '启用'}。`
    case 'recentLow': return inUse ? '近 14 天有过低血糖，先不改大。' : '近 14 天有过低血糖，先不启用。'
    case 'tooMuch': return '早餐打多过，那之前测的不能用，请重新测。'
  }
}

const STOP: Record<DawnStop, string> = {
  steady: '最近有一次早上没升，建议停用。',
  falling: '最近有一次早上在降，建议停用，并找医生。',
  unclear: '最近有一次升了又回来，建议停用。',
  small: '升得不多了，建议停用。',
  afternoon: '下午不吃不打也在变，建议停用，并找医生。',
  low: '早上测的时候偏低过，建议停用，并和医生核对。',
}
const MORE = '最近测的比现在用的多。'
const APART = '新测的时间和现在用的差得太多，没法比。请从差不多的时间再测一次。'

/** 测出来一共升的并不比现在用的少时，为什么要改小 */
function whyText(why: DawnWhy): string {
  if (why === 'other') return '最近测的和现在用的对不上'
  const from = clock(why.at / 60), when = why.until === undefined ? `${from} 以后` : `${from} 到 ${clock(why.until / 60)} `
  const measured = fmt(why.measured), inUse = fmt(why.inUse)
  return '最近测的升得更早：' + (measured === '0.0'
    ? `${when}没有再升，现在用的还会升约 ${inUse}`
    : `${when}只会再升约 ${measured}，现在用的是约 ${inUse}`)
}

/** 该改什么、按钮上写什么。启用没有另外的说明，看 mergeText */
export function changeText(c: DawnChange): { line: string; action: string } {
  switch (c.kind) {
    case 'enable': return { line: '', action: '启用「早上会升」' }
    case 'stop': return { line: c.why ? `${whyText(c.why)}。改小后就不到 ${DAWN_RULES.minRise} 了，建议停用。` : STOP[c.reason], action: '停用「早上会升」' }
    case 'raise': return { line: MORE, action: `改成约升 ${dawnParts(c.dawn.points).total}` }
    case 'reduce': return c.why
      ? { line: `${whyText(c.why)}。建议按最近测的改。`, action: '按最近测的改小' }
      : { line: `最近测的比现在用的少，建议改成 ${riseText(c.dawn.points)}。`, action: `改成约升 ${dawnParts(c.dawn.points).total}` }
  }
}

/** 第 2 步的状态字。inUse 是现在用的，没启用时为 undefined */
export function dawnStatus({ merge, change, needs, apart }: DawnState, inUse: DawnRise | undefined): StepStatus {
  if (change && change.kind !== 'enable') return { text: '请核对', done: false }
  // 早餐打多以前的测试还挡着、长效还没满 5 天、和现在用的没法比时，下面写着「请重新测」「满 5 天再启用」「再测一次」，不能说测完了
  const retest = needs.includes('tooMuch'), wait = needs.includes('basalChanged')
  if (merge.status === 'ok' && !retest && !wait && !apart) return { text: '✓ 测完了', done: true }
  // 测试过了 14 天就不算了，但还在用
  if (inUse) return { text: '✓ 已启用', done: true }
  if (merge.status === 'ok' && !retest) return { text: '还不能启用', done: false }
  switch (merge.status) {
    case 'none': return { text: `还没测，要 ${DAWN_TEST.needed} 个早上`, done: false }
    case 'more': return { text: `测了 ${merge.count} 次，还要 ${DAWN_TEST.needed - merge.count} 次`, done: false }
    case 'steady': case 'small': return { text: '✓ 不用设', done: true }
    case 'notDaily': return { text: '不是每天都升', done: false }
    case 'falling': return { text: '血糖在降', done: false }
    case 'ok': case 'short': return { text: '还要再测一次', done: false }
  }
}

/** 第 2 步的说明，一句一行；按钮见 changeText */
export function dawnLines(s: DawnState, inUse: DawnRise | undefined): string[] {
  const { merge, change, larger, apart, needs } = s
  if (!inUse) {
    // 差什么只在测完了却没有按钮时写。早餐打多以前的测试不算了，什么时候都要说明
    return [...mergeText(s), ...needs.filter(n => merge.status === 'ok' || n === 'tooMuch').map(n => needText(n))]
  }
  const lines = [`现在用的：${dawnSpan(inUse)}`]
  // 改小、停用时只写那一件事：合起来的数和要改成的可能不一样，「不用设」也不对，已经在用了
  if (merge.status === 'ok' && change?.kind !== 'reduce' && change?.kind !== 'stop') lines.push(verdictText(merge))
  if (change) lines.push(changeText(change).line)
  else if (larger) lines.push(MORE, ...needs.map(n => needText(n, true)))
  else if (apart) lines.push(APART)
  return [...lines, ...mergeFacts(merge)].filter(Boolean)
}

/** 照着改完以后的系数，和保存的一样：早餐系数也清掉。复盘的建议也能用 */
export function dawnAfter(p: Params, c: { kind: 'stop' } | Extract<DawnChange | DawnAdvice, { dawn: DawnRise }>): Params {
  return { ...p, icrBreakfast: undefined, dawn: c.kind === 'stop' ? undefined : c.dawn }
}

/** 有候选在观察时，会存新版本的弹窗都写这句 */
export const ENDS_OBSERVING = '保存后会结束候选观察。'

/** 除了系数、时间和记录，runTrial 还要的设置 */
export type DoseContext = Omit<TrialContext, 'now' | 'params' | 'history'>
const BREAKFAST = { at: '08:00', bg: 8, carbs: 40 }

/** 同样一顿早餐，改之前和改之后的参考剂量。day 只看是哪一天；有一边没有范围时为空 */
export function dawnDoseLine(from: Params, to: Params, ctx: DoseContext, day: EpochMs, insulinId: InsulinId): string {
  const form: TrialForm = {
    bg: BREAKFAST.bg, trend: 'flat', insulinId, units: 0, carbs: BREAKFAST.carbs, absorptionMin: 180,
    mealOffsetMin: calibMealDelayMin(insulinId) === 30 ? 30 : 0,
  }
  const dose = (params: Params): string => {
    const r = runTrial(form, { ...ctx, params, now: localTimeOn(day, BREAKFAST.at), history: { doses: [], meals: [] } })
    return r.status === 'ok' && r.doseAdvice?.kind === 'range' ? `约 ${range(r.doseAdvice.low, r.doseAdvice.high)} 单位` : ''
  }
  const before = dose(from), after = dose(to)
  if (!before || !after) return ''
  const change = before === after ? `不变，${after}` : `从${before}变成${after}`
  return `同样 8:00、血糖 ${fmt(BREAKFAST.bg)}、吃 ${BREAKFAST.carbs} 克碳水，参考剂量${change}。`
}

/**
 * 启用、改大、改小、停用前要他核对的，一句一行；专项校准和复盘共用。
 * from 是现在用的系数，to 是 dawnAfter 算出来的。observing：有候选在观察，保存后会结束
 */
export function confirmLines(a: {
  from: Params; to: Params; ctx: DoseContext; day: EpochMs; insulinId: InsulinId; observing: boolean
}): string[] {
  const { from, to } = a
  return [
    ...whatChanges(from, to),
    dawnDoseLine(from, to, a.ctx, a.day, a.insulinId),
    '保存后马上生效。请先和医生核对。',
    a.observing ? ENDS_OBSERVING : '',
  ].filter(Boolean)
}
/**
 * 改小以后一共升的可能一样，只是后面剩得少：返回差得最多的那个时刻，和改之前、改之后还会升多少。
 * 一共升的不一样时没有
 */
function sooner(before: DawnRise, after: DawnRise): { at: string; before: string; after: string } | undefined {
  if (dawnParts(before.points).total !== dawnParts(after.points).total) return undefined
  const left = (d: DawnRise, min: number) => dawnLeft(d.points, min)
  const [most] = [...before.points, ...after.points].map(({ min }) => ({ min, gap: left(before, min) - left(after, min) }))
    .sort((a, b) => b.gap - a.gap || a.min - b.min)
  return { at: clock(most!.min / 60), before: fmt(left(before, most!.min)), after: fmt(left(after, most!.min)) }
}
function whatChanges(from: Params, to: Params): string[] {
  if (!to.dawn) return ['停用后，预测不再算早上会升的部分。', `早餐和全天用同一个碳水系数 ${to.icr}。`]
  if (!from.dawn) return [`${riseText(to.dawn.points)}，之后都这样算进预测。`, breakfastLine(from, to)]
  const early = sooner(from.dawn, to.dawn)
  return [early
    ? `早上会升一共还是约 ${dawnParts(to.dawn.points).total}，但 ${early.at} 以后还会升的从约 ${early.before} 变成约 ${early.after}，之后都这样算进预测。`
    : `早上会升 ${dawnSpan(from.dawn)} → ${dawnSpan(to.dawn)}，之后都这样算进预测。`]
}
