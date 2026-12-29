import type { BasalHabit, DoseEvent, EpochMs, InsulinCatalog } from './types'
import { iobFraction } from './insulinCurve'
import { localDateKey, localTimeOn } from './time'

const HOUR = 3600000
const MIN = 60000

/**
 * 已记录长效 + 假定剂量，按时间升序。
 * 未记录的长效默认按时打了：[now − 72h, now + 8h] 内的每个习惯时间 T，若 T 前后半个给药间隔
 * （1440 / 每天次数 / 2 分钟，每天一次即 ±12 小时）内没有长效记录，就在 T 补一针习惯剂量。
 * 唯一例外：用户今天点了「还没打」（dismissedDateKey 等于今天），今天已过的习惯时间按漏打计算；
 * 过了午夜，昨天的「还没打」不再生效。
 */
export function withAssumedBasal(
  recorded: DoseEvent[], habit: BasalHabit, now: EpochMs, dismissedDateKey?: string,
): DoseEvent[] {
  const from = now - 72 * HOUR
  const to = now + 8 * HOUR
  const cover = (1440 / Math.max(1, habit.times.length) / 2) * MIN
  const dismissedToday = dismissedDateKey !== undefined && dismissedDateKey === localDateKey(now)
  const assumed: DoseEvent[] = []
  const day = new Date(from)
  day.setHours(12, 0, 0, 0) // 正午避开夏令时边界
  for (let guard = 0; guard < 6; guard++) {
    for (const hhmm of habit.times) {
      const T = localTimeOn(day.getTime(), hhmm)
      if (!Number.isFinite(T) || T < from || T > to) continue
      if (dismissedToday && T <= now && localDateKey(T) === dismissedDateKey) continue
      if (recorded.some(d => Math.abs(d.time - T) <= cover)) continue
      assumed.push({ time: T, insulinId: habit.insulinId, units: habit.unitsPerDose })
    }
    day.setDate(day.getDate() + 1)
    if (day.getTime() - 12 * HOUR > to) break
  }
  return [...recorded, ...assumed].sort((a, b) => a.time - b.time)
}

/** 长效习惯一样：种类、单位、次数和时间都一样，时间不分先后 */
export function sameHabit(a: BasalHabit, b: BasalHabit): boolean {
  const times = (h: BasalHabit) => [...h.times].sort().join()
  return a.insulinId === b.insulinId && a.unitsPerDose === b.unitsPerDose && times(a) === times(b)
}

/** 长效和习惯时间相差不超过这么多分钟，算按时打的 */
export const BASAL_MATCH_MIN = 60

/** 这一针对应哪个习惯时间：前一天、当天、后一天里最近的一个，差得太多就没有。按记录上显示的时分比，不看秒。 */
export function habitSlot(time: EpochMs, times: string[]): EpochMs | undefined {
  const minute = Math.floor(time / MIN) * MIN
  const gap = (slot: number) => Math.abs(slot - minute)
  return [-1, 0, 1].flatMap(offset => {
    const day = new Date(time)
    day.setHours(12, 0, 0, 0)
    day.setDate(day.getDate() + offset)
    return times.map(hhmm => localTimeOn(day.getTime(), hhmm))
  }).filter(slot => gap(slot) <= BASAL_MATCH_MIN * MIN).sort((a, b) => gap(a) - gap(b))[0]
}

/** 逐针核对用：这一针的种类、剂量和习惯一样，又对得上一个还没用过的习惯时间 */
export function habitMatcher(habit: BasalHabit): (d: DoseEvent) => boolean {
  const taken = new Set<EpochMs>()
  return d => {
    if (d.insulinId !== habit.insulinId || d.units !== habit.unitsPerDose) return false
    const slot = habitSlot(d.time, habit.times)
    if (slot === undefined || taken.has(slot)) return false
    taken.add(slot)
    return true
  }
}

/** 记过的长效（只传长效）是不是都和习惯一样；没有记录算一样 */
export const basalFits = (doses: DoseEvent[], habit: BasalHabit): boolean => doses.every(habitMatcher(habit))

/** [from, to] 内长效相对稳态的血糖偏差（mmol/L）：实际衰减 − 稳态补给 */
export function basalDeviationEffect(
  doses: DoseEvent[], habit: BasalHabit, catalog: InsulinCatalog,
  isf: number, from: EpochMs, to: EpochMs,
): number {
  let released = 0
  for (const d of doses) {
    const model = catalog[d.insulinId].model
    released += d.units * (iobFraction(model, (from - d.time) / MIN) - iobFraction(model, (to - d.time) / MIN))
  }
  const aSs = habit.unitsPerDose * habit.times.length / 1440
  return -isf * released + isf * aSs * (to - from) / MIN
}

/** 返回已到期且漏记的最晚习惯时间 'HH:mm'，否则 null */
export function basalReminderDue(habit: BasalHabit, recordedBasal: DoseEvent[], now: EpochMs): string | null {
  let best: { t: EpochMs; hhmm: string } | null = null
  for (const hhmm of habit.times) {
    const T = localTimeOn(now, hhmm)
    if (now < T + 120 * MIN) continue
    if (recordedBasal.some(d => d.time >= T - 4 * HOUR && d.time <= now)) continue
    if (!best || T > best.t) best = { t: T, hhmm }
  }
  return best ? best.hhmm : null
}

/**
 * 点过「还没打」（dismissedOn 是点的那天），到点的长效后来也没记：算漏打。recordedBasal 只传长效。
 * 看今天和昨天点的；只存了最近一次，更早的看不到。今天的和到期提醒一样看；
 * 昨天的每一针，从习惯时间前 4 小时到之后半个给药间隔内有记录才算打了，今天早上那针不能顶替昨天早上的。
 */
export function basalMissed(habit: BasalHabit, recordedBasal: DoseEvent[], now: EpochMs, dismissedOn?: string): boolean {
  if (dismissedOn === localDateKey(now)) return basalReminderDue(habit, recordedBasal, now) !== null
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  if (dismissedOn !== localDateKey(yesterday.getTime())) return false
  const cover = (1440 / Math.max(1, habit.times.length) / 2) * MIN
  return habit.times.some(hhmm => {
    const T = localTimeOn(yesterday.getTime(), hhmm)
    return now >= T + 120 * MIN && !recordedBasal.some(d => d.time >= T - 4 * HOUR && d.time <= T + cover)
  })
}
