import { describe, it, expect } from 'vitest'
import { parseCgmText, cgmTrend } from '../../src/engine/cgm'

const NOW = new Date(2026, 11, 13, 14, 30).getTime()
const MIN = 60000
const at = (h: number, m: number) => new Date(2026, 11, 13, h, m).getTime()

describe('parseCgmText', () => {
  it('reads the Shortcut format, skipping blank lines and a header', () => {
    const r = parseCgmText('导出血糖\r\n2026-12-13 14:05 6.4\n\n2026-12-13 14:06 6.5 mmol/L\n', NOW)
    expect(r.points).toEqual([{ time: at(14, 5), value: 6.4 }, { time: at(14, 6), value: 6.5 }])
    expect(r).toMatchObject({ skipped: 1, future: 0, mgdl: false })
  })
  it('accepts slashes, 年月日, one-digit fields, seconds and a decimal comma', () => {
    const r = parseCgmText('2026/12/13 9:05 5.1\n2026年12月13日 10:07:59 6,2\n2026-12-13  11:00:00 7', NOW)
    expect(r.points).toEqual([{ time: at(9, 5), value: 5.1 }, { time: at(10, 7), value: 6.2 }, { time: at(11, 0), value: 7 }])
  })
  it('one point per minute, the later line wins; output sorted', () => {
    const r = parseCgmText('2026-12-13 14:06 6.6\n2026-12-13 14:05 6.0\n2026-12-13 14:05 6.1', NOW)
    expect(r.points).toEqual([{ time: at(14, 5), value: 6.1 }, { time: at(14, 6), value: 6.6 }])
  })
  it('skips out-of-range values, impossible dates and lines with no number', () => {
    const r = parseCgmText('2026-12-13 14:05 0.9\n2026-02-30 10:00 6\n2026-12-13 14:06\n2026-12-13 14:07 33.3', NOW)
    expect(r.points).toEqual([{ time: at(14, 7), value: 33.3 }]); expect(r.skipped).toBe(3)
  })
  it('future lines (> now + 5 min) are skipped and counted; older than 30 days skipped', () => {
    const r = parseCgmText('2026-12-13 14:35 6\n2026-12-13 14:36 6\n2026-11-13 14:29 6', NOW)
    expect(r.points).toEqual([{ time: at(14, 35), value: 6 }]); expect(r).toMatchObject({ skipped: 2, future: 1 })
  })
  it('mg/dL by unit text or by a median over 33.3, converted to one decimal', () => {
    expect(parseCgmText('2026-12-13 14:05 115 mg/dL', NOW)).toMatchObject({ mgdl: true, points: [{ time: at(14, 5), value: 6.4 }] })
    const r = parseCgmText('2026-12-13 14:05 108\n2026-12-13 14:06 112\n2026-12-13 14:07 15', NOW) // 15 ÷ 18 = 0.8, out of range
    expect(r.mgdl).toBe(true); expect(r.points.map(p => p.value)).toEqual([6, 6.2]); expect(r.skipped).toBe(1)
  })
  it('the unit follows the median alone: stray mg/dL text on mmol values does not convert', () => {
    const r = parseCgmText('2026-12-13 14:05 6.4 mg/dL\n2026-12-13 14:06 6.5', NOW)
    expect(r.mgdl).toBe(false); expect(r.points.map(p => p.value)).toEqual([6.4, 6.5])
  })
  it('several readings on one line are all imported', () => {
    const r = parseCgmText('2026-12-13 14:05 6.4 2026-12-13 14:06 6.5 2026-12-13 14:07 6.6', NOW)
    expect(r.points).toEqual([{ time: at(14, 5), value: 6.4 }, { time: at(14, 6), value: 6.5 }, { time: at(14, 7), value: 6.6 }])
    expect(r.skipped).toBe(0)
  })
  it('a date-time with no number before the next one is skipped and counted', () => {
    const r = parseCgmText('2026-12-13 14:05 2026-12-13 14:06 6.5', NOW)
    expect(r.points).toEqual([{ time: at(14, 6), value: 6.5 }]); expect(r.skipped).toBe(1)
  })
  it('12-hour times with AM/PM/上午/下午 are skipped, not read as morning', () => {
    const r = parseCgmText('2026/12/13 2:05 PM 6.4\n2026/12/13 2:06 pm 6.4\n2026-12-13 2:07 下午 6.4\n2026-12-13 2:08 上午 6.4\n2026-12-13 14:09 6.4', NOW)
    expect(r.points).toEqual([{ time: at(14, 9), value: 6.4 }]); expect(r.skipped).toBe(4)
  })
  it('empty text → nothing', () => {
    expect(parseCgmText('  \n', NOW)).toEqual({ points: [], skipped: 0, future: 0, mgdl: false })
  })
})

describe('cgmTrend', () => {
  const ramp = (perMin: number, n = 16) => Array.from({ length: n }, (_, i) => ({ time: NOW - (n - 1 - i) * MIN, value: 6 + perMin * i }))
  it.each([[0.2, 'upFast'], [0.08, 'up'], [0.01, 'flat'], [-0.06, 'down'], [-0.13, 'downFast']] as const)('slope %s → %s', (s, t) => {
    expect(cgmTrend(ramp(s), NOW)).toBe(t)
  })
  it('only the 15 minutes up to `at` count; later points are ignored', () => {
    const pts = [...ramp(0.2), { time: NOW + 5 * MIN, value: 1.5 }]
    expect(cgmTrend(pts, NOW)).toBe('upFast')
    expect(cgmTrend([{ time: NOW - 40 * MIN, value: 3 }, ...ramp(0, 11)], NOW)).toBe('flat') // counting the old point would make it 'up'
  })
  it('fewer than 2 readings, or spanning under 10 minutes → undefined', () => {
    expect(cgmTrend([{ time: NOW, value: 6 }], NOW)).toBeUndefined()
    expect(cgmTrend([{ time: NOW - 9 * MIN, value: 5 }, { time: NOW, value: 8 }], NOW)).toBeUndefined()
  })
})
