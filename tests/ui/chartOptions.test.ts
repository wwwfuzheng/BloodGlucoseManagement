import { describe, expect, it } from 'vitest'
import { bgChartOption, curveChartOption, insulinChartOption } from '../../src/ui/chartOptions'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { COLORS } from '../../src/ui/colors'
import { formatHHmm } from '../../src/engine/time'
import { buildTimeline } from '../../src/engine/timeline'
import { INSULINS } from '../../src/engine/insulins'
import { fmtError } from '../../src/ui/curve'

const T0 = new Date(2026, 0, 5, 12, 0).getTime()
const pts = [7, 6.25, 5, -3].map((bg, i) => ({ t: T0 + i * 5 * 60000, bg }))
const rows = [0, 1, 2].map(i => ({ t: T0 + i * 5 * 60000, basalUph: 0.8333, bolusUph: i === 1 ? 1.2 : 0 }))
const planned = rows.map(r => ({ ...r, bolusUph: r.bolusUph + 0.5 }))
const paramsAt = (o: any, i: number) =>
  o.series.map((s: any) => ({ seriesName: s.name, value: s.data[i], dataIndex: i }))

describe('chartOptions', () => {
  it('手机试算图为单位和「现在」各留一行，并减少密集的时间刻度', () => {
    for (const o of [bgChartOption(pts, DEFAULT_TARGETS, pts[3]), insulinChartOption(rows, planned, T0)]) {
      expect(o.yAxis.nameGap).toBeGreaterThanOrEqual(26)
      expect(o.grid.top - o.yAxis.nameGap).toBeGreaterThanOrEqual(o.yAxis.nameTextStyle.fontSize)
      expect(o.xAxis.splitNumber).toBeLessThanOrEqual(4)
    }
  })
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

describe('curveChartOption', () => {
  const MIN = 60000
  const from = T0 - 720 * MIN, to = T0 + 360 * MIN
  const build = (readings: { time: number; value: number }[], doses: any[] = [], cgm?: { time: number; value: number }[]) => buildTimeline({
    now: T0, readings, cgm, params: { icr: 10, isf: 2.5 }, catalog: INSULINS, doses, meals: [], exercises: [],
    exerciseScale: 1, basalHabit: { insulinId: 'glargineU300', times: [], unitsPerDose: 0 },
  }).segments
  const two = () => build([{ time: T0 - 300 * MIN, value: 7 }, { time: T0 - 120 * MIN, value: 5.5 }])
  const opt = (segments: any, extra: any = {}) =>
    curveChartOption({ segments, now: T0, from, to, targets: DEFAULT_TARGETS, exercises: [], markers: [], ...extra }) as any

  it('curve: solid past per segment, dashed future on the last, anchors labeled with the error', () => {
    const o = opt(two())
    const lines = o.series.filter((s: any) => s.type === 'line')
    expect(lines.map((s: any) => [s.name, s.lineStyle.type])).toEqual([['推算', 'solid'], ['推算', 'solid'], ['推算（未来）', 'dashed']])
    const dots = o.series.find((s: any) => s.name === '实测')
    expect(dots.data).toEqual([[T0 - 300 * MIN, 7], [T0 - 120 * MIN, 5.5]])
    expect(dots.data.map((_: unknown, i: number) => dots.label.formatter({ dataIndex: i }))).toEqual(['', '−1.5'])
    expect(o.xAxis.min).toBe(from); expect(o.xAxis.max).toBe(to)
  })
  it('curve: a segment starting before the window is clipped', () => {
    const o = opt(build([{ time: T0 - 1000 * MIN, value: 7 }]))
    for (const s of o.series.filter((s: any) => s.type === 'line')) {
      expect(s.data.length).toBeGreaterThan(0)
      for (const [t] of s.data) expect(t).toBeGreaterThanOrEqual(from)
    }
    expect(o.series.find((s: any) => s.name === '实测').data).toEqual([])
  })
  // 模拟 ECharts 的轴提示：所有系列都在列表里，axisValue 相同
  const axisItems = (o: any, t: number) => o.series.map((s: any) => ({ seriesName: s.name, axisValue: t, value: [t, 0], dataIndex: 0 }))
  it('curve: anchors clipped out of the window do not shift labels', () => {
    const o = opt(build([{ time: T0 - 1000 * MIN, value: 9 }, { time: T0 - 300 * MIN, value: 7 }, { time: T0 - 120 * MIN, value: 5.5 }]))
    const dots = o.series.find((s: any) => s.name === '实测')
    expect(dots.data).toEqual([[T0 - 300 * MIN, 7], [T0 - 120 * MIN, 5.5]])
    expect(dots.label.formatter({ dataIndex: 1 })).toBe('−1.5')
    const t = T0 - 120 * MIN
    expect(o.tooltip.formatter(axisItems(o, t + 2 * MIN))).toBe(`${formatHHmm(t)}　实际 5.5（预测 7.0，差 −1.5）`)
  })
  it('curve: CGM line inside the window up to now, broken at gaps over 15 min', () => {
    const cgm = [
      { time: T0 - 800 * MIN, value: 5 }, { time: T0 - 100 * MIN, value: 6 }, { time: T0 - 90 * MIN, value: 6.2 },
      { time: T0 - 60 * MIN, value: 7 }, { time: T0 - 59 * MIN, value: 7.1 }, { time: T0 + 2 * MIN, value: 8 },
    ]
    const o = opt(two(), { cgm })
    const s = o.series.find((x: any) => x.name === '血糖仪')
    expect(s.type).toBe('line'); expect(s.showSymbol).toBe(false); expect(s.smooth).toBe(false)
    expect(s.lineStyle).toEqual({ width: 1.5, color: COLORS.cgm })
    expect(s.data).toEqual([[T0 - 100 * MIN, 6], [T0 - 90 * MIN, 6.2], [T0 - 75 * MIN, null], [T0 - 60 * MIN, 7], [T0 - 59 * MIN, 7.1]])
    expect(o.legend.formatter('实测')).toBe('记的血糖')
    expect(o.legend.formatter('推算')).toBe('推算')
    expect(o.legend.data).toEqual(['血糖仪', '推算', '实测'])
    expect(o.grid.bottom).toBe(48)
  })
  it('curve: no CGM → no legend, grid bottom 28', () => {
    const o = opt(two())
    expect(o.legend).toBeUndefined(); expect(o.grid.bottom).toBe(28)
    expect(o.series.some((x: any) => x.name === '血糖仪')).toBe(false)
  })
  it('curve: the CGM anchor dot is coloured; others stay arrays', () => {
    const cgm = [{ time: T0 - 10 * MIN, value: 6.1 }]
    const o = opt(build([{ time: T0 - 300 * MIN, value: 7 }], [], cgm), { cgm })
    const dots = o.series.find((s: any) => s.name === '实测')
    expect(dots.data).toEqual([[T0 - 300 * MIN, 7], { value: [T0 - 10 * MIN, 6.1], itemStyle: { color: COLORS.cgm } }])
  })
  it('curve: tooltip shows CGM and the estimate; a CGM anchor reads 血糖仪', () => {
    const o = opt(two(), { cgm: [{ time: T0 - 200 * MIN, value: 6.8 }, { time: T0 - 400 * MIN, value: 6.9 }] })
    expect(o.tooltip.formatter(axisItems(o, T0 - 200 * MIN))).toBe(`${formatHHmm(T0 - 200 * MIN)}　血糖仪 6.8 · 推算约 7.0`)
    expect(o.tooltip.formatter(axisItems(o, T0 - 400 * MIN))).toBe(`${formatHHmm(T0 - 400 * MIN)}　血糖仪 6.9`)
    const cgm = [{ time: T0 - 10 * MIN, value: 6.1 }]
    const o2 = opt(build([{ time: T0 - 300 * MIN, value: 7 }], [], cgm), { cgm })
    expect(o2.tooltip.formatter(axisItems(o2, T0 - 10 * MIN))).toBe(`${formatHHmm(T0 - 10 * MIN)}　血糖仪 6.1`)
  })
  it('curve: tooltip pairs the CGM reading with its own time, not the pointer time', () => {
    const o = opt(two(), { cgm: [{ time: T0 - 200 * MIN, value: 6.8 }] })
    const expected = `${formatHHmm(T0 - 200 * MIN)}　血糖仪 6.8 · 推算约 7.0`
    expect(o.tooltip.formatter(axisItems(o, T0 - 200 * MIN + 3 * MIN))).toBe(expected)
    expect(o.tooltip.formatter(axisItems(o, T0 - 200 * MIN - 4 * MIN))).toBe(expected)
  })
  it('curve: a lone CGM reading is drawn as a dot under the same legend name', () => {
    const cgm = [{ time: T0 - 100 * MIN, value: 6 }, { time: T0 - 90 * MIN, value: 6.2 }, { time: T0 - 40 * MIN, value: 7 }]
    const o = opt(two(), { cgm })
    const dots = o.series.filter((x: any) => x.name === '血糖仪' && x.type === 'scatter')
    expect(dots).toHaveLength(1)
    expect(dots[0].data).toEqual([[T0 - 40 * MIN, 7]])
    expect(dots[0].itemStyle).toEqual({ color: COLORS.cgm })
    expect(o.legend.data).toEqual(['血糖仪', '推算', '实测'])
  })
  it('curve: y range covers CGM values', () => {
    const o = opt(two(), { cgm: [{ time: T0 - 100 * MIN, value: 15 }] })
    expect(o.yAxis.max).toBeGreaterThanOrEqual(16)
  })
  it('curve: tooltip mid-segment shows the prediction even with an 实测 item in the list', () => {
    const o = opt(two())
    const t = T0 - 200 * MIN
    expect(o.tooltip.formatter(axisItems(o, t))).toBe(`${formatHHmm(t)}　约 7.0`)
  })
  it('curve: tooltip within 5 minutes of an anchor shows actual, predicted and the error', () => {
    const o = opt(two())
    expect(o.tooltip.formatter(axisItems(o, T0 - 120 * MIN - 4 * MIN)))
      .toBe(`${formatHHmm(T0 - 120 * MIN)}　实际 5.5（预测 7.0，差 −1.5）`)
    expect(o.tooltip.formatter(axisItems(o, T0 - 300 * MIN)))
      .toBe(`${formatHHmm(T0 - 300 * MIN)}　实际 7.0`)
  })
  it('curve: readings a minute apart are both listed in time order, wherever the tap lands', () => {
    const segs = build([{ time: T0 - 300 * MIN, value: 7 }, { time: T0 - 120 * MIN, value: 3.4 }, { time: T0 - 119 * MIN, value: 6 }])
    const o = opt(segs)
    const n = segs[0]!.next!
    const both = `${formatHHmm(T0 - 120 * MIN)}　实际 3.4（预测 ${n.predicted.toFixed(1)}，差 ${fmtError(n.error)}）<br/>${formatHHmm(T0 - 119 * MIN)}　实际 6.0`
    expect(o.tooltip.formatter(axisItems(o, T0 - 120 * MIN))).toBe(both)
    expect(o.tooltip.formatter(axisItems(o, T0 - 119 * MIN))).toBe(both)
  })
  it('curve: the tooltip shows the raw prediction, not the rounded drawn value', () => {
    const o = opt(build([{ time: T0 - 300 * MIN, value: 6.849 }]))
    const t = T0 - 100 * MIN
    expect(o.tooltip.formatter(axisItems(o, t))).toBe(`${formatHHmm(t)}　约 6.8`)
  })
  it('curve: values below 2 are drawn at 2 and the tooltip says <2', () => {
    const o = opt(build([{ time: T0 - 60 * MIN, value: 2.5 }], [{ time: T0 - 60 * MIN, insulinId: 'aspart', units: 6 }]))
    const line = o.series.filter((s: any) => s.type === 'line').flatMap((s: any) => s.data)
    expect(Math.min(...line.map((d: number[]) => d[1]))).toBe(2)
    const low = line.find((d: number[]) => d[1] === 2)
    expect(o.tooltip.formatter(axisItems(o, low[0]))).toBe(`${formatHHmm(low[0])}　约 <2`)
  })
  it('curve: a real reading below 2 shows its value, not <2', () => {
    const o = opt(build([{ time: T0 - 60 * MIN, value: 1.8 }]))
    expect(o.tooltip.formatter(axisItems(o, T0 - 60 * MIN))).toBe(`${formatHHmm(T0 - 60 * MIN)}　实际 1.8`)
    expect(o.series.find((s: any) => s.name === '实测').data).toEqual([[T0 - 60 * MIN, 2]])
  })
  it('curve: the line joins exactly at now, and a clipped segment starts at from', () => {
    const o = opt(two())
    const lines = o.series.filter((s: any) => s.type === 'line')
    const solid = lines[1], dashed = lines[2]
    expect(solid.data[solid.data.length - 1][0]).toBe(T0)
    expect(dashed.data[0][0]).toBe(T0)
    expect(solid.data[solid.data.length - 1][1]).toBe(dashed.data[0][1])
    expect(lines.every((s: any) => s.smoothMonotone === 'x')).toBe(true)
    const c = opt(build([{ time: T0 - 1000 * MIN, value: 7 }]))
    expect(c.series.filter((s: any) => s.type === 'line')[0].data[0][0]).toBe(from)
  })
  it('curve: tooltip with no items or no covering segment is empty', () => {
    const o = opt(two())
    expect(o.tooltip.formatter([])).toBe('')
    expect(o.tooltip.formatter(axisItems(o, T0 - 400 * MIN))).toBe('')
  })
  it('curve: neighbouring marker labels go to a second row; far apart ones stay on the first', () => {
    const o = opt(two(), {
      markers: [
        { t: T0 - 330 * MIN, text: '吃 35 克 · 吃 15 克' },
        { t: T0 - 240 * MIN, text: '门冬 4 · 吃 40 克' },
        { t: T0 - 200 * MIN, text: '吃 10 克' },
        { t: T0 + 300 * MIN, text: '吃 20 克' },
      ],
    })
    const ev = o.series.find((s: any) => s.name === '事件')
    expect(ev.label.fontSize).toBeGreaterThanOrEqual(14)
    expect(ev.data.map((d: any) => d.label.distance)).toEqual([2, 20, 2, 2])
    expect(ev.label.formatter({ dataIndex: 1 })).toBe('门冬 4 · 吃 40 克')
  })
  it('curve: markers sit on the bottom edge with their text; exercise and bands reused', () => {
    const o = opt(two(), {
      markers: [{ t: T0 - 60 * MIN, text: '吃 45 克' }],
      exercises: [{ from: T0 - 90 * MIN, to: T0 - 30 * MIN, label: '走路' }],
    })
    const ev = o.series.find((s: any) => s.name === '事件')
    expect(ev.data).toEqual([{ value: [T0 - 60 * MIN, o.yAxis.min], label: { distance: 2 } }])
    expect(ev.label.formatter({ dataIndex: 0 })).toBe('吃 45 克')
    expect(ev.label.position).toBe('top')
    expect(ev.symbol).toBe('triangle'); expect(ev.labelLayout).toEqual({ hideOverlap: true })
    const first = o.series[0]
    expect(first.markArea.data.some((d: any) => d[0].itemStyle?.color === COLORS.exerciseFill && d[0].name === '走路')).toBe(true)
    expect(first.markLine.data.find((d: any) => d.xAxis === T0).label.formatter).toBe('现在')
    expect(first.markLine.data.some((d: any) => d.yAxis === DEFAULT_TARGETS.safeLow)).toBe(true)
  })
})
