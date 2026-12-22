import {
  CALIB, startRange, bgBlock,
  type CalibBlock, type CalibKind, type CalibProposal, type CalibResult, type CalibSummary, type CalibTest,
} from '../engine/calibrate'
import type { EpochMs, Targets, Trend } from '../engine/types'
import { formatHHmm, localDateKey } from '../engine/time'
import type { CalibCause } from '../stores/calibrate'

const MIN = 60_000
const LOW_NOW = '当前低血糖：先吃 15 克快糖，15 分钟后复测'

export const KIND_NAME: Record<CalibKind, string> = { basal: '查长效', meal: '定量餐', correction: '单独纠正' }
export const KIND_PURPOSE: Record<CalibKind, string> = {
  basal: '不吃不打时血糖要是平的，后面两步才测得准',
  meal: '用一顿克数准确的饭，测碳水系数',
  correction: '血糖偏高时只打针不吃，测敏感系数',
}
export const LOW_STOP_TEXT = '测试已停止。先吃 15 克快糖，15 分钟后复测。吃了什么到试算页记一下。'
/** 剂量是先打后记的：没能开始时，这一针可能已经打了却没有记录 */
export const INJECTED_TEXT = '如果针已经打了，请到「记录」里补记，不要再打一针。'
export const BASAL_FAIL_TEXT = '不吃不打时血糖也在变，可能是长效的问题，这时测系数不准。请带着这个结果找医生，先不要改系数。如果当天有特殊情况，可以换一天再测。'
export const SCATTERED_TEXT = '测了 5 次还是对不上，说明波动主要不是系数造成的。先不要再测，也不要按这些结果改系数，请和医生商量。'

/** 每一步怎么做。hours = 这一步要等几小时，mealDelay = 打完多少分钟再吃 */
export function guide(kind: CalibKind, hours: number, mealDelay: number): string[] {
  if (kind === 'basal') {
    return [
      `不吃东西、不打短效，长效照常打，等 ${hours} 小时。最方便的是不吃早饭，从早上等到中午`,
      '可以喝水，不要喝带糖或带奶的饮料，不要运动',
      `到时间后看动态血糖仪，填这段时间的最低和最高。离起点都不超过 ${CALIB.basalDriftMax} 就通过`,
    ]
  }
  if (kind === 'meal') {
    return [
      '吃包装上写明碳水克数、油少的食物，40–50 克碳水，比如白面包。不要配油多肉多的菜',
      `先打针，${mealDelay > 0 ? `打完 ${mealDelay} 分钟后吃` : '打完马上吃'}，然后 ${hours} 小时不吃东西、不打短效、不运动`,
      '要测 2 次，最好都在同一顿，比如都是午饭',
    ]
  }
  return [
    `等血糖自然偏高（${CALIB.corrStartMin.toFixed(1)}–${CALIB.corrStartMax.toFixed(1)}）时再做，不要为了测试故意升高血糖`,
    `只打针，不吃东西，等 ${hours} 小时。要在 ${CALIB.dayEndHour}:00 前结束，别拖到睡觉时`,
    '要测 2 次',
  ]
}

/** 今天只写时间，明天写「明天」，再往后写日期 */
export function untilText(t: EpochMs, now: EpochMs): string {
  if (localDateKey(t) === localDateKey(now)) return formatHHmm(t)
  const d = new Date(now)
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
  return `${localDateKey(t) === localDateKey(tomorrow) ? '明天' : localDateKey(t).slice(5)} ${formatHHmm(t)}`
}

export function durationText(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / MIN))
  const h = Math.floor(min / 60), m = min % 60
  return [h > 0 ? `${h} 小时` : '', m > 0 ? `${m} 分` : ''].filter(Boolean).join(' ')
}

export function blockText(b: CalibBlock, now: EpochMs): string {
  switch (b.code) {
    case 'needBasal': return '先做完第 1 步「查长效」并通过'
    case 'basalOff': return '长效今天漏打了，或者最近打的时间、剂量和平时不一样，等恢复正常再测'
    case 'overnight': return `现在开始要到${localDateKey(b.until) === localDateKey(now) ? ' ' : ''}${untilText(b.until, now)} 才结束，睡着后没法看血糖，换白天测`
    case 'bolusActive': return `还有短效没起完作用，${untilText(b.until, now)} 以后再测`
    case 'mealRecent': return `吃的东西还没吸收完，${untilText(b.until, now)} 以后再测`
    case 'exerciseRecent': return `运动后 12 小时内胰岛素作用会变强，${untilText(b.until, now)} 以后再测`
    case 'lowRecent': return `24 小时内有过低血糖，这时测不准也不安全，${untilText(b.until, now)} 以后再测`
  }
}

/** 血糖不适合开始时的说明；可以开始时为空字符串 */
export function bgHint(kind: CalibKind, bg: number, trend: Trend, targets: Targets): string {
  if (bg < targets.hypo) return LOW_NOW
  const b = bgBlock(kind, bg, trend, targets)
  if (!b) return ''
  if (b === 'notFlat') return '血糖还在变，等走平了再开始'
  const { min, max } = startRange(kind, targets)
  const range = `${min.toFixed(1)}–${max.toFixed(1)}`
  if (kind === 'correction') {
    return b === 'tooLow'
      ? `等血糖自然偏高（${range}）时再测，不要为了测试故意升高血糖`
      : '血糖太高了，先按医生教的办法处理，并查酮体，今天不测'
  }
  return `起点要在 ${range} 之间，${b === 'tooLow' ? '现在偏低，今天先不测' : '现在偏高，等降下来再测'}`
}

/** 没有一档剂量能通过低血糖校验 */
export function noUnitsText(kind: 'meal' | 'correction', safeLow: number): string {
  return kind === 'meal'
    ? `按偏保守的估计，这个起点打够剂量可能会低于 ${safeLow.toFixed(1)}，等血糖再高一点再测`
    : `按偏保守的估计，打最小剂量也可能低于 ${safeLow.toFixed(1)}，今天不测`
}

export function stepStatus(kind: CalibKind, r: CalibResult): { text: string; done: boolean } {
  if (kind === 'basal') {
    return r.basal === 'pass' ? { text: '✓ 通过', done: true } : { text: r.basal === 'fail' ? '没通过' : '还没测', done: false }
  }
  const s = kind === 'meal' ? r.icr : r.isf
  if (s.status === 'ok') return { text: '✓ 测完了', done: true }
  if (s.status === 'scattered') return { text: `测了 ${s.count} 次都对不上`, done: true }
  if (s.count === 0) return { text: `还没测，要 ${CALIB.needed} 次`, done: false }
  if (s.count < CALIB.needed) return { text: `测了 ${s.count} 次，还要 ${CALIB.needed - s.count} 次`, done: false }
  return { text: `测了 ${s.count} 次，差得有点多，再加 1 次`, done: false }
}

const PARAM_NAME = { icr: '碳水系数', isf: '敏感系数' } as const

export function paramLine(key: 'icr' | 'isf', s: CalibSummary, current: number): string {
  const name = PARAM_NAME[key]
  if (s.status === 'ok') {
    const f = (x: number) => (key === 'icr' && x >= 5 ? String(Math.round(x)) : x.toFixed(1))
    return `${name}约 ${f(s.low!)}–${f(s.high!)}（现在 ${current}）`
  }
  return `${name}${s.status === 'scattered' ? '测不出稳定的数' : '还没测完'}，先保持 ${current}`
}

export const saveLabel = (p: { icr: number; isf: number }): string => `保存：碳水系数 ${p.icr}、敏感系数 ${p.isf}`

/** 为什么建议的数和测出来的不一样 */
export function limitedText(p: CalibProposal): string {
  if (p.limited.length === 0) return ''
  const names = p.limited.map(k => PARAM_NAME[k]).join('和')
  return `${names}没有直接用测出来的数：改小等于多打胰岛素，一次最多小 25%，测试中偏低过的就先不改小。用一两周再校准一次。`
}

const num = (x: number | undefined) => (x === undefined ? '—' : x.toFixed(1))

export function testLine(t: CalibTest): string {
  const at = `${localDateKey(t.startedAt).slice(5)} ${formatHHmm(t.startedAt)}　`
  if (t.status === 'void') {
    return at + { low: '中途偏低，停了', interfered: '有干扰，不算', cancelled: '取消了' }[t.voidReason ?? 'cancelled']
  }
  if (t.kind === 'basal') return `${at}起点 ${num(t.startBg)}，期间 ${num(t.minBg)}–${num(t.maxBg)}`
  return `${at}${t.kind === 'meal' ? `${t.carbs} 克、` : ''}${t.units} 单位：${num(t.startBg)} → ${num(t.endBg)}`
}

export function causeText(c: CalibCause): string {
  const why: Record<CalibCause, string> = {
    dose: '期间又记了一针短效', meal: '期间记了吃东西', exercise: '期间记了运动',
    record: '这次的打针或吃饭记录被删了，或者改了时间', user: '期间有干扰',
  }
  return `${why[c]}，这次不算，改天再测一次`
}
