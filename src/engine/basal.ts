import type { BasalHabit, DoseEvent, EpochMs, InsulinCatalog } from './types'
import { iobFraction } from './insulinCurve'
import { localTimeOn } from './time'

const HOUR = 3600000
const MIN = 60000

/** 已记录长效 + 在 [coverBefore−72h, coverBefore) 内按习惯时间生成的虚拟剂量，按时间升序 */
export function withVirtualBasal(recorded: DoseEvent[], habit: BasalHabit, setupAt: EpochMs): DoseEvent[] {
  const coverBefore = recorded.length
    ? Math.min(setupAt, ...recorded.map(d => d.time))
    : setupAt
  const start = coverBefore - 72 * HOUR
  const virtual: DoseEvent[] = []
  const day = new Date(start)
  day.setHours(12, 0, 0, 0) // 正午避开夏令时边界
  for (let guard = 0; guard < 6; guard++) {
    for (const hhmm of habit.times) {
      const t = localTimeOn(day.getTime(), hhmm)
      if (t >= start && t < coverBefore) {
        virtual.push({ time: t, insulinId: habit.insulinId, units: habit.unitsPerDose })
      }
    }
    day.setDate(day.getDate() + 1)
    if (day.getTime() - 12 * HOUR >= coverBefore) break
  }
  return [...recorded, ...virtual].sort((a, b) => a.time - b.time)
}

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
