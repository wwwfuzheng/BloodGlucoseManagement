import { describe, expect, it } from 'vitest'
import { cgmImportText, cgmStatsLines, curveMarkers, fmtError, fmtSince, statsLine } from '../../src/ui/curve'
import { INSULINS } from '../../src/engine/insulins'
import type { InsulinId } from '../../src/engine/types'

describe('curve helpers', () => {
  it('fmtError', () => {
    expect(fmtError(0.44)).toBe('+0.4'); expect(fmtError(-1.26)).toBe('−1.3')
    expect(fmtError(0.04)).toBe('0.0'); expect(fmtError(-0.04)).toBe('0.0')
  })
  it('curveMarkers: bolus and meals inside the window, sorted; basal and unknown skipped', () => {
    const T = new Date(2026, 0, 5, 12).getTime(), H = 3_600_000
    const m = curveMarkers(
      [{ time: T - 2 * H, insulinId: 'aspart', units: 4.5 }, { time: T - 3 * H, insulinId: 'glargineU300', units: 20 },
       { time: T - 1 * H, insulinId: 'gone' as InsulinId, units: 2 }, { time: T - 20 * H, insulinId: 'aspart', units: 6 }],
      [{ time: T - 4 * H, totalCarbs: 44.6 }], INSULINS, T - 12 * H, T + 6 * H)
    expect(m).toEqual([{ t: T - 4 * H, text: '吃 45 克' }, { t: T - 2 * H, text: '门冬 4.5' }])
  })
  it('curveMarkers: a dose and a meal within 30 minutes share one label at the earlier time', () => {
    const T = new Date(2026, 0, 5, 12).getTime(), MIN = 60_000
    const m = curveMarkers(
      [{ time: T, insulinId: 'aspart', units: 6 }, { time: T + 3 * 60 * MIN, insulinId: 'aspart', units: 2 }],
      [{ time: T, totalCarbs: 45 }, { time: T + 3 * 60 * MIN + 30 * MIN, totalCarbs: 20 }, { time: T + 5 * 60 * MIN, totalCarbs: 15 }],
      INSULINS, T - 12 * 60 * MIN, T + 6 * 60 * MIN)
    expect(m).toEqual([
      { t: T, text: '门冬 6 · 吃 45 克' },
      { t: T + 3 * 60 * MIN, text: '门冬 2 · 吃 20 克' },
      { t: T + 5 * 60 * MIN, text: '吃 15 克' },
    ])
  })
  it('curveMarkers: merging is measured from the first marker of a group, so a chain does not grow', () => {
    const T = new Date(2026, 0, 5, 12).getTime(), MIN = 60_000
    const m = curveMarkers([], [{ time: T, totalCarbs: 10 }, { time: T + 20 * MIN, totalCarbs: 10 }, { time: T + 40 * MIN, totalCarbs: 10 }],
      INSULINS, T - 60 * MIN, T + 60 * MIN)
    expect(m).toEqual([{ t: T, text: '吃 10 克 · 吃 10 克' }, { t: T + 40 * MIN, text: '吃 10 克' }])
  })
  it('fmtSince', () => {
    expect(fmtSince(0)).toBe('0 分钟'); expect(fmtSince(35.9)).toBe('35 分钟')
    expect(fmtSince(60)).toBe('1 小时'); expect(fmtSince(130)).toBe('2 小时 10 分')
  })
  it('statsLine', () => {
    expect(statsLine({ count: 3, meanError: -0.62, mae: 1.14 })).toBe('最近 24 小时对比 3 次：预测平均比实际高 0.6，平均相差 1.1')
    expect(statsLine({ count: 1, meanError: 1.04, mae: 1.04 })).toBe('最近 24 小时对比 1 次：预测平均比实际低 1.0，平均相差 1.0')
    expect(statsLine({ count: 2, meanError: 0.2, mae: 0.9 })).toBe('最近 24 小时对比 2 次：预测和实际差不多，平均相差 0.9')
  })
  it('cgmStatsLines', () => {
    expect(cgmStatsLines([{ horizonMin: 60, count: 5, meanError: -0.4, mae: 0.8 }, { horizonMin: 180, count: 3, meanError: 0.1, mae: 0.6 }]))
      .toEqual(['1 小时后（5 次）：预测平均比实际高 0.4，平均相差 0.8', '3 小时后（3 次）：预测和实际差不多，平均相差 0.6'])
  })
  it('cgmImportText', () => {
    const from = new Date(2026, 11, 12, 9, 5).getTime(), to = new Date(2026, 11, 13, 14, 30).getTime()
    const base = { count: 5, added: 3, from, to, skipped: 0, future: 0, mgdl: false }
    expect(cgmImportText(base)).toBe('已导入 5 条，12-12 09:05 到 12-13 14:30，其中新的 3 条')
    expect(cgmImportText({ ...base, skipped: 2 })).toBe('已导入 5 条，12-12 09:05 到 12-13 14:30，其中新的 3 条，另有 2 行没读懂')
    expect(cgmImportText({ ...base, mgdl: true })).toBe('已导入 5 条，12-12 09:05 到 12-13 14:30，其中新的 3 条，已按 mg/dL 换算')
    expect(cgmImportText({ ...base, skipped: 1, mgdl: true }))
      .toBe('已导入 5 条，12-12 09:05 到 12-13 14:30，其中新的 3 条，另有 1 行没读懂，已按 mg/dL 换算')
    expect(cgmImportText({ count: 0, added: 0, skipped: 1, future: 1, mgdl: false }))
      .toBe('时间都在未来，看一下手机时间或快捷指令里的日期格式')
    expect(cgmImportText({ count: 0, added: 0, skipped: 0, future: 0, mgdl: false }))
      .toBe('没读到血糖。先运行快捷指令「导出血糖」，再粘贴')
  })
})
