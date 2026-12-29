import {
  CALIB, startRange, bgBlock,
  type CalibBlock, type CalibKind, type CalibProposal, type CalibResult, type CalibSummary, type CalibTest,
} from '../engine/calibrate'
import type { EpochMs, Targets, Trend } from '../engine/types'
import { formatHHmm, localDateKey } from '../engine/time'
import type { CalibCause } from '../stores/calibrate'

const MIN = 60_000
const LOW_NOW = '当前低血糖：先吃 15 克快糖，15 分钟后复测'

export const KIND_NAME: Record<CalibKind, string> = {
  basal: '看长效稳不稳', dawn: '看早上会升多少', meal: '测碳水系数', correction: '测敏感系数',
}
/** 为什么要测这一步 */
export const KIND_PURPOSE: Record<CalibKind, string> = {
  basal: '不吃东西也不打短效时，血糖应该基本不动。先确认这一点，后面两步才测得准。',
  dawn: '早上不吃不打，血糖自己也可能升。测出升多少，早餐的剂量就能把这部分算进去。',
  meal: '吃一顿碳水克数准确的饭，看血糖最后回到哪里，算出 1 单位短效能抵多少克碳水。',
  correction: '血糖自己偏高时只打一针、不吃东西，看降了多少，算出 1 单位短效能让血糖降多少。',
}
export const OBSERVE_TEXT = '点下面的按钮只是开始比较。试算仍用现在的系数，同时拿新系数另算一遍，看哪个更接近之后的实测。'
export const LOW_STOP_TEXT = '测试已停止。先吃 15 克快糖，15 分钟后复测。吃了什么到试算页记一下。'
/** 剂量是先打后记的：没能开始时，这一针可能已经打了却没有记录 */
export const INJECTED_TEXT = '如果针已经打了，请到「记录」里补记，不要再打一针。'
export const BASAL_FAIL_TEXT = '不吃不打时血糖也在变，可能是长效的问题，这时测系数不准。请带着这个结果找医生，先不要改系数。如果当天有特殊情况，可以换一天再测。'
export const SCATTERED_TEXT = '测了 5 次还是对不上，说明波动主要不是系数造成的。先不要再测，也不要按这些结果改系数，请和医生商量。'

/** 8 → '8:00'，17.5 → '17:30' */
function clock(hour: number): string {
  const min = Math.round(hour * 60)
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`
}

export interface CalibGuideText { steps: string[]; result: string; stop: string[] }
/** 每一步怎么测。hours = 这一步要等几小时，bolusHours = 短效多久起完作用，mealDelay = 打完多少分钟再吃 */
export function guide(kind: CalibKind, a: { hours: number; bolusHours: number; mealDelay: number; targets: Targets }): CalibGuideText {
  const { hours, bolusHours } = a
  const { min, max } = startRange(kind, a.targets)
  const range = `${min.toFixed(1)}–${max.toFixed(1)}`
  const fasted = `开始前 ${CALIB.mealGapMin / 60} 小时没吃东西（油多肉多的要隔更久），上一针短效已过 ${bolusHours} 小时，${CALIB.exerciseGapMin / 60} 小时内没运动，${CALIB.lowGapMin / 60} 小时内没有低血糖。`
  const example = (start: number) => `比如 ${clock(start)} 开始，${clock(start + hours)} 回来`
  // 不舒服不一定是低血糖：血糖高的时候不能引导去吃糖，所以分成两条
  const stop = [
    `血糖低于 ${a.targets.safeLow.toFixed(1)}：马上点「偏低了，停止并补糖」。`,
    `没偏低但觉得不舒服，或者高于 ${CALIB.ketoneBg} 还在往上走：点「取消这次」，查酮体，按医生教的办法处理。`,
  ]
  if (kind === 'basal') {
    const drift = CALIB.basalDriftMax, from = 8
    return {
      steps: [
        `选一个上午，早饭先不吃，长效照平时的时间和剂量打。${fasted}`,
        `看血糖仪，血糖在 ${range} 之间、走势平稳，就填进来，点「开始计时」。`,
        `接下来 ${hours} 小时不吃东西、不打短效、不运动。可以喝白水，不要喝带糖或带奶的饮料。每小时看一次血糖。`,
        `${example(8)}，在血糖仪的历史曲线里找出这段时间的最低和最高血糖，填进来。`,
      ],
      result: `最低和最高离开始时的血糖都不超过 ${drift}，就算稳。比如开始是 ${from.toFixed(1)}，中间一直在 ${(from - drift).toFixed(1)}–${(from + drift).toFixed(1)}。测 1 次就够。超过了先不要改系数，带着结果找医生。`,
      stop,
    }
  }
  const watch = '不打短效、不运动，每小时看一次血糖。'
  if (kind === 'meal') {
    // 短效作用久的往后推，早饭那一针不用赶在天亮前打；再久就只保证 23:00 前结束，不举早饭的例子
    const start = Math.min(Math.max(12, 7 + bolusHours), CALIB.dayEndHour - hours)
    const breakfast = start - bolusHours >= 7 ? `比如 ${clock(start)} 测，早饭那一针要在 ${clock(start - bolusHours)} 以前打。` : ''
    return {
      steps: [
        `挑一顿午饭来测。${fasted}${breakfast}`,
        '准备包装上写着碳水克数的食物，比如白面包，吃 40–50 克碳水。看包装上的碳水，不是食物的重量。不配菜、肉和油多的东西。',
        `看血糖仪，血糖在 ${range} 之间、走势平稳，就填进来，再填这顿的碳水克数。`,
        `从页面列出的剂量里选一档，打针，点「针打好了，开始计时」，${a.mealDelay > 0 ? `等 ${a.mealDelay} 分钟再吃` : '然后马上吃'}。`,
        `吃完这一顿就不再吃别的，${watch}从开始算起一共等 ${hours} 小时。`,
        `${example(start)}，填 ${clock(start + hours)} 那一刻的血糖。`,
      ],
      result: `页面会按打的剂量和血糖变化算出碳水系数。要测 ${CALIB.needed} 次，换一天、还在同一顿再测一次。两次差得多，会请你再加测。`,
      stop,
    }
  }
  const latest = CALIB.dayEndHour - hours, start = Math.min(14, latest)
  return {
    steps: [
      `等血糖自己偏高到 ${range} 再测。没碰上就先不测，不要为了测试故意吃多。`,
      `${fasted}最晚 ${clock(latest)} 开始，因为要在 ${CALIB.dayEndHour}:00 前结束，睡着了没法看血糖。`,
      `看血糖仪，走势平稳才填进来。高于 ${CALIB.ketoneBg} 先查酮体，有酮体就不测，按医生教的办法处理。`,
      `从页面列出的剂量里选一档，最多 ${CALIB.corrUnitsMax} 单位，打针，点「针打好了，开始计时」。`,
      `接下来 ${hours} 小时不吃东西、${watch}`,
      `${example(start)}，填 ${clock(start + hours)} 那一刻的血糖。`,
    ],
    result: `敏感系数 = 降了多少 ÷ 打了几单位。比如打 2 单位，从 14.0 降到 9.0，降了 5.0，敏感系数就是 2.5。要测 ${CALIB.needed} 次。`,
    stop,
  }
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
    case 'needBasal': return `先做完第 1 步「${KIND_NAME.basal}」并通过`
    case 'basalOff': return '长效今天漏打了，或者最近打的时间、剂量和平时不一样，等恢复正常再测'
    case 'basalChanged': return `近 ${CALIB.steadyDays} 天记过的长效，和现在设置里的种类、时间或剂量不一样。作用要几天才稳定，满 ${CALIB.steadyDays} 天再测`
    case 'dawnHours': return `这一步要在 5:00–9:59 之间开始，${untilText(b.until, now)} 以后再来`
    case 'notAfternoon': return `上午血糖自己可能会升，看不出长效稳不稳，${untilText(b.until, now)} 以后再测。早上不吃饭的话，可以先做第 2 步`
    case 'fastedToday': return '今天早上已经空腹测过了，换一天再测'
    case 'overnight': return `现在开始要到${localDateKey(b.until) === localDateKey(now) ? ' ' : ''}${untilText(b.until, now)} 才结束，睡着后没法看血糖，换白天测`
    case 'breakfast': return `早餐用的是单独的系数，测全天系数请等到 ${untilText(b.until, now)} 以后`
    case 'dawnWindow': return `早上血糖自己会升，这时测不准，${untilText(b.until, now)} 以后再测`
    case 'bolusActive': return `还有短效没起完作用，${untilText(b.until, now)} 以后再测`
    case 'mealRecent': return `吃的东西还没吸收完，${untilText(b.until, now)} 以后再测`
    case 'exerciseRecent': return `运动后 12 小时内胰岛素作用会变强，${untilText(b.until, now)} 以后再测`
    case 'lowRecent': return `24 小时内有过低血糖，这时测不准也不安全，${untilText(b.until, now)} 以后再测`
  }
}

const BACKFILL_OTHER = '那天的条件不合适，这次不能用'
/** 补记一个早上时，那天的开始条件不合格 */
export const BACKFILL_WHY: Record<CalibBlock['code'], string> = {
  bolusActive: '开始前的短效还没起完作用，这次不能用',
  mealRecent: '开始前 3 小时内吃过东西，这次不能用',
  exerciseRecent: '开始前 12 小时内运动过，这次不能用',
  lowRecent: '开始前 24 小时内有过低血糖，这次不能用',
  basalOff: '那天的长效没按平时的时间和剂量打，这次不能用',
  basalChanged: '那天和之前 5 天记过的长效，和现在设置里的不一样，这次不能用',
  fastedToday: '这天已经测过了，不能再补记',
  dawnHours: '开始时间要在 5:00–9:59 之间',
  // 早上那一步不会有下面这几种
  needBasal: BACKFILL_OTHER, overnight: BACKFILL_OTHER, breakfast: BACKFILL_OTHER, notAfternoon: BACKFILL_OTHER, dawnWindow: BACKFILL_OTHER,
}
/** 补记一个早上时，起点不在范围里 */
export function backfillRangeText(targets: Targets): string {
  const { min, max } = startRange('dawn', targets)
  return `开始时的血糖要在 ${min.toFixed(1)}–${max.toFixed(1)} 之间，这次不能用`
}
/** 补记一个早上时，那 4 小时里有干扰 */
export const BACKFILL_INTERFERED: Record<'dose' | 'meal' | 'exercise', string> = {
  dose: '那 4 小时里打过短效，这次不能用', meal: '那 4 小时里吃过东西，这次不能用', exercise: '那 4 小时里运动过，这次不能用',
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
    const text = { none: '还没测', pass: '✓ 通过', fail: '没通过', retest: '下午再测一次' }[r.basal]
    return { text, done: r.basal === 'pass' }
  }
  const s = kind === 'meal' ? r.icr : r.isf
  if (s.status === 'ok') return { text: '✓ 测完了', done: true }
  if (s.status === 'scattered') return { text: `测了 ${s.count} 次都对不上`, done: true }
  if (s.count === 0) return { text: `还没测，要 ${CALIB.needed} 次`, done: false }
  if (s.count < CALIB.needed) return { text: `测了 ${s.count} 次，还要 ${CALIB.needed - s.count} 次`, done: false }
  return { text: `测了 ${s.count} 次，差得有点多，再加 1 次`, done: false }
}

export const skippedBreakfastText = (n: number): string => `早上的 ${n} 次定量餐没有算进全天系数`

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
    dose: '期间又记了一针短效', meal: '期间记了吃东西', exercise: '期间记了运动', basal: '期间的长效没按平时的时间和剂量打',
    record: '这次的打针或吃饭记录被删了，或者改了时间', user: '期间有干扰',
  }
  return `${why[c]}，这次不算，改天再测一次`
}
