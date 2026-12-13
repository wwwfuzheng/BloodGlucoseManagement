import type { EpochMs, Trend } from './types'

export interface CgmPoint { time: EpochMs; value: number } // time on a whole minute; value in mmol/L

export const CGM = {
  keepDays: 30, futureToleranceMin: 5, trendWindowMin: 15, trendMinSpanMin: 10,
  lineGapMin: 15, matchMin: 5, horizonsMin: [60, 120, 180],
} as const

export interface CgmParse {
  points: CgmPoint[]   // ascending by time, one per minute (the last line for a minute wins)
  skipped: number      // non-empty lines not kept: unreadable, out of range, older than 30 days, or in the future
  future: number       // how many of `skipped` were later than now + 5 min
  mgdl: boolean        // the paste was read as mg/dL and converted
}

const MIN = 60000
const MIN_MMOL = 1.1
const MAX_MMOL = 33.3

const DATE_TIME = [
  /(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})(?::\d{2})?/,
  /(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})(?::\d{2})?/,
  /(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})(?::\d{2})?/,
]

function parseLine(line: string): { t: EpochMs; raw: number } | null {
  for (const re of DATE_TIME) {
    const m = re.exec(line)
    if (!m) continue
    const [y, mo, d, h, mi] = m.slice(1, 6).map(Number)
    const date = new Date(y, mo - 1, d, h, mi)
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d
      || date.getHours() !== h || date.getMinutes() !== mi) return null
    const v = /\d+(?:[.,]\d+)?/.exec(line.slice(m.index + m[0].length))
    if (!v) return null
    return { t: date.getTime(), raw: Number(v[0].replace(',', '.')) }
  }
  return null
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const n = s.length
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2
}

export function parseCgmText(text: string, now: EpochMs): CgmParse {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
  const parsed: { t: EpochMs; raw: number }[] = []
  let skipped = 0
  for (const line of lines) {
    const p = parseLine(line)
    if (p) parsed.push(p); else skipped++
  }
  const mgdl = /mg\/dl/i.test(text) || (parsed.length > 0 && median(parsed.map(p => p.raw)) > MAX_MMOL)

  const byMinute = new Map<number, number>()
  let future = 0
  const oldest = now - CGM.keepDays * 24 * 60 * MIN
  const latest = now + CGM.futureToleranceMin * MIN
  for (const { t, raw } of parsed) {
    const value = mgdl ? Math.round(raw / 18 * 10) / 10 : raw
    if (value < MIN_MMOL || value > MAX_MMOL) { skipped++; continue }
    const time = Math.floor(t / MIN) * MIN
    if (time > latest) { skipped++; future++; continue }
    if (time < oldest) { skipped++; continue }
    byMinute.set(time, value)
  }
  const points = [...byMinute.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time, value }))
  return { points, skipped, future, mgdl }
}

/** Trend from the readings in the 15 min up to and including `at` (least-squares slope, mmol/L per minute). */
export function cgmTrend(points: CgmPoint[], at: EpochMs): Trend {
  const win = points.filter(p => p.time <= at && p.time >= at - CGM.trendWindowMin * MIN)
  if (win.length < 2) return 'flat'
  const t0 = win[0].time
  const xs = win.map(p => (p.time - t0) / MIN)
  const span = Math.max(...xs) - Math.min(...xs)
  if (span < CGM.trendMinSpanMin) return 'flat'
  const n = win.length
  const mx = xs.reduce((a, b) => a + b, 0) / n
  const my = win.reduce((a, p) => a + p.value, 0) / n
  let sxy = 0, sxx = 0
  xs.forEach((x, i) => { sxy += (x - mx) * (win[i].value - my); sxx += (x - mx) ** 2 })
  const slope = sxy / sxx
  if (slope >= 0.115) return 'upFast'
  if (slope >= 0.04) return 'up'
  if (slope <= -0.115) return 'downFast'
  if (slope <= -0.04) return 'down'
  return 'flat'
}
