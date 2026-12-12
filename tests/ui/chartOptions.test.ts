import { describe, expect, it } from 'vitest'
import { bgChartOption, insulinChartOption } from '../../src/ui/chartOptions'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { COLORS } from '../../src/ui/colors'
import { formatHHmm } from '../../src/engine/time'

const T0 = new Date(2026, 0, 5, 12, 0).getTime()
const pts = [7, 6.25, 5, -3].map((bg, i) => ({ t: T0 + i * 5 * 60000, bg }))
const rows = [0, 1, 2].map(i => ({ t: T0 + i * 5 * 60000, basalUph: 0.8333, bolusUph: i === 1 ? 1.2 : 0 }))
const planned = rows.map(r => ({ ...r, bolusUph: r.bolusUph + 0.5 }))
const paramsAt = (o: any, i: number) =>
  o.series.map((s: any) => ({ seriesName: s.name, value: s.data[i], dataIndex: i }))

describe('chartOptions', () => {
  it('bg option draws the safe-low line and a now line', () => {
    const o = bgChartOption(pts, { ...DEFAULT_TARGETS, safeLow: 5.0 }, pts[0]) as any
    const lines = o.series[0].markLine.data
    expect(lines.some((d: any) => d.yAxis === 5.0)).toBe(true)
    expect(lines.some((d: any) => d.xAxis === pts[0].t)).toBe(true)
    const safe = lines.find((d: any) => d.yAxis === 5.0)
    expect(safe.label).toMatchObject({ formatter: '安全下限 5.0', position: 'insideStartTop', color: COLORS.lowText })
    expect(safe.lineStyle).toMatchObject({ type: 'dashed', color: COLORS.low })
    const nowL = lines.find((d: any) => d.xAxis === pts[0].t)
    expect(nowL.label).toMatchObject({ formatter: '现在', position: 'end', color: COLORS.text2 })
    expect(nowL.lineStyle.type).toBe('solid')
    expect(o.yAxis.name).toBe('mmol/L')
    expect(o.tooltip.confine).toBe(true)
    expect(o.tooltip.formatter([{ value: [pts[1].t, 6.25], dataIndex: 1 }])).toBe(`${formatHHmm(pts[1].t)}　预计 6.3`)
  })
  it('exercise spans are clipped to the chart', () => {
    const end = pts[pts.length - 1].t
    const o = bgChartOption(pts, DEFAULT_TARGETS, pts[0], [
      { from: T0 - 60000, to: T0 + 5 * 60000, label: '走路' }, // 左侧超出
      { from: end - 60000, to: end + 99 * 60000, label: '慢跑' }, // 右侧超出
      { from: end + 60000, to: end + 120000, label: '走路' }, // 完全在图外
      { from: T0 - 99 * 60000, to: T0 - 60000, label: '走路' }, // 完全在图外
    ]) as any
    const areas = o.series[0].markArea.data.filter((d: any) => d[0].xAxis !== undefined)
    expect(areas).toHaveLength(2)
    expect(areas[0][0]).toMatchObject({ xAxis: T0, name: '走路' })
    expect(areas[0][1]).toMatchObject({ xAxis: T0 + 5 * 60000 })
    expect(areas[1][0]).toMatchObject({ xAxis: end - 60000, name: '慢跑' })
    expect(areas[1][1]).toMatchObject({ xAxis: end })
    expect(o.series[0].markArea.data).toHaveLength(4)
    // 运动时段的文字放在色带里、顶边往下约 16px，不和图顶的「现在」标签挤在一起
    expect(areas[0][0].label).toMatchObject({ show: true, position: 'insideTop', distance: 16 })
    expect((bgChartOption(pts, DEFAULT_TARGETS, pts[0]) as any).series[0].markArea.data).toHaveLength(2)
  })
  it('bg tooltip shows <2 for impossible values', () => {
    const o = bgChartOption(pts, DEFAULT_TARGETS, pts[3]) as any
    expect(o.tooltip.formatter([{ value: [pts[3].t, 2], dataIndex: 3 }])).toBe(`${formatHHmm(pts[3].t)}　预计 <2`)
  })
  it('insulin option is readable', () => {
    const o = insulinChartOption(rows, undefined, T0) as any
    expect(o.legend.bottom).toBe(0)
    expect(o.yAxis.name).toBe('单位/小时')
    expect(o.tooltip.confine).toBe(true)
    expect(o.tooltip.formatter(paramsAt(o, 0))).toBe(`${formatHHmm(rows[0].t)}　长效 0.83`)
    expect(o.tooltip.formatter(paramsAt(o, 1))).toBe(`${formatHHmm(rows[1].t)}　长效 0.83　短效 1.20`)
  })
  it('insulin tooltip includes the planned dose and handles all zeros', () => {
    const o = insulinChartOption(rows, planned, T0) as any
    expect(o.tooltip.formatter(paramsAt(o, 1))).toBe(`${formatHHmm(rows[1].t)}　长效 0.83　短效 1.20　这一针 0.50`)
    const z = insulinChartOption([{ t: T0, basalUph: 0, bolusUph: 0 }], undefined, T0) as any
    expect(z.tooltip.formatter(paramsAt(z, 0))).toBe(`${formatHHmm(T0)}　无`)
    const ml = o.series[1].markLine
    expect(ml.label).toMatchObject({ formatter: '现在', position: 'end', color: COLORS.text2 })
    expect(o.legend.icon).toBe('roundRect')
    expect(o.series.map((s: any) => s.itemStyle.color)).toEqual([COLORS.insulinBasal, COLORS.insulinBolus, COLORS.insulinBolus])
    expect(o.series[0].areaStyle.color).toBe(COLORS.insulinBasal)
    expect(o.series[2].lineStyle.type).toBe('dashed')
  })
})
