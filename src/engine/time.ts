import type { EpochMs } from './types'

const pad = (n: number) => String(n).padStart(2, '0')

/** dayRef 所在本地日期的 hh:mm 对应的时间戳 */
export function localTimeOn(dayRef: EpochMs, hhmm: string): EpochMs {
  const [h, m] = hhmm.split(':').map(Number)
  const d = new Date(dayRef)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime()
}

export function formatHHmm(t: EpochMs): string {
  const d = new Date(t)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 本地日期 YYYY-MM-DD */
export function localDateKey(t: EpochMs): string {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 按本地日期分组：日期倒序，组内时间倒序 */
export function groupByLocalDay<T extends { time: EpochMs }>(items: T[]): { date: string; items: T[] }[] {
  const map = new Map<string, T[]>()
  for (const it of [...items].sort((a, b) => b.time - a.time)) {
    const k = localDateKey(it.time)
    const arr = map.get(k)
    if (arr) arr.push(it)
    else map.set(k, [it])
  }
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .map(([date, items]) => ({ date, items }))
}
