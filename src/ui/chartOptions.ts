import type { EpochMs, PredictionPoint, Targets } from '../engine/types'
import { formatHHmm } from '../engine/time'
import { COLORS } from './colors'

interface Row { t: EpochMs; basalUph: number; bolusUph: number }

// 模型值可以低于 2 甚至为负（建议计算依赖它），但显示时最低只到 2，标成 "<2"
const FLOOR = 2
const shown = (bg: number) => Math.max(FLOOR, bg)
const label = (bg: number) => (bg < FLOOR ? '<2' : bg.toFixed(1))

export function bgChartOption(
  points: PredictionPoint[], targets: Targets, min: PredictionPoint,
  exercises: { from: EpochMs; to: EpochMs; label: string }[] = [],
) {
  const x0 = points[0]?.t, x1 = points[points.length - 1]?.t
  // 运动时段：浅色竖条；文字放在条内、顶边往下 16px，避开图顶的「现在」标签
  const exerciseAreas = x0 === undefined || x1 === undefined ? [] : exercises
    .filter(e => e.to > x0 && e.from < x1)
    .map(e => [
      { xAxis: Math.max(e.from, x0), name: e.label, itemStyle: { color: COLORS.exerciseFill }, label: { show: true, position: 'insideTop', distance: 16, fontSize: 11, color: COLORS.text2 } },
      { xAxis: Math.min(e.to, x1) },
    ])
  const minShown = shown(min.bg)
  const yMin = Math.max(0, Math.floor(Math.min(minShown, targets.hypo) - 1))
  const yMax = Math.ceil(Math.max(targets.high, ...points.map(p => p.bg)) + 1)
  return {
    animation: false,
    grid: { left: 44, right: 14, top: 30, bottom: 28 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (p: { value: [number, number]; dataIndex: number }[]) => {
        const raw = points[p[0].dataIndex]?.bg ?? p[0].value[1]
        return `${formatHHmm(p[0].value[0])}　预计 ${label(raw)}`
      },
    },
    xAxis: { type: 'time', axisLabel: { formatter: (v: number) => formatHHmm(v), hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', name: 'mmol/L', nameTextStyle: { fontSize: 11 }, min: yMin, max: yMax, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [{
      type: 'line', showSymbol: false, smooth: true, lineStyle: { width: 2.5, color: COLORS.primary },
      data: points.map(p => [p.t, Math.round(shown(p.bg) * 100) / 100]),
      markArea: {
        silent: true,
        data: [
          [{ yAxis: yMin, itemStyle: { color: 'rgba(229,72,77,0.12)' } }, { yAxis: targets.hypo }],
          [{ yAxis: targets.hypo, itemStyle: { color: 'rgba(47,158,68,0.10)' } }, { yAxis: targets.high }],
          ...exerciseAreas,
        ],
      },
      markLine: {
        silent: true, symbol: 'none',
        data: [
          {
            yAxis: targets.safeLow,
            lineStyle: { color: COLORS.low, type: 'dashed' },
            label: { formatter: `安全下限 ${targets.safeLow.toFixed(1)}`, position: 'insideStartTop', fontSize: 11, color: COLORS.lowText },
          },
          {
            xAxis: points[0]?.t,
            lineStyle: { color: COLORS.text3, type: 'solid' },
            label: { formatter: '现在', position: 'end', fontSize: 11, color: COLORS.text2 },
          },
        ],
      },
      markPoint: {
        silent: true, symbolSize: 44,
        data: [{ coord: [min.t, minShown], value: label(min.bg), itemStyle: { color: min.bg < targets.hypo ? COLORS.hypo : COLORS.primary } }],
        label: { fontSize: 11 },
      },
    }],
  }
}

const r3 = (x: number) => Math.round(x * 1000) / 1000

export function insulinChartOption(series: Row[], plannedSeries: Row[] | undefined, now: EpochMs) {
  const extra = plannedSeries ? plannedSeries.map((p, i) => {
    const b = series[i]
    return b ? Math.max(0, p.basalUph + p.bolusUph - b.basalUph - b.bolusUph) : 0
  }) : []
  const area = (name: string, color: string, data: number[], dashed = false) => ({
    name, type: 'line', stack: 'u', showSymbol: false, smooth: false,
    itemStyle: { color },
    lineStyle: { width: dashed ? 1.5 : 0, type: dashed ? 'dashed' : 'solid', color },
    areaStyle: { color, opacity: dashed ? 0.15 : 0.45 },
    data: series.map((p, i) => [p.t, r3(data[i] ?? 0)]),
  })
  return {
    animation: false,
    grid: { left: 44, right: 14, top: 34, bottom: 52 },
    legend: { bottom: 0, icon: 'roundRect', itemWidth: 14, textStyle: { fontSize: 12 } },
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (items: { seriesName: string; value: [number, number] }[]) => {
        const parts = items
          .filter(it => it.value[1] > 0)
          .map(it => `${it.seriesName === '计划中的这一针' ? '这一针' : it.seriesName} ${it.value[1].toFixed(2)}`)
        return `${formatHHmm(items[0].value[0])}　${parts.length ? parts.join('　') : '无'}`
      },
    },
    xAxis: { type: 'time', axisLabel: { formatter: (v: number) => formatHHmm(v), hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', name: '单位/小时', nameTextStyle: { fontSize: 11 }, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [
      area('长效', COLORS.insulinBasal, series.map(p => p.basalUph)),
      {
        ...area('短效', COLORS.insulinBolus, series.map(p => p.bolusUph)),
        markLine: {
          silent: true, symbol: 'none', lineStyle: { color: COLORS.text3, type: 'solid' },
          label: { formatter: '现在', position: 'end', fontSize: 11, color: COLORS.text2 }, data: [{ xAxis: now }],
        },
      },
      ...(plannedSeries ? [area('计划中的这一针', COLORS.insulinBolus, extra, true)] : []),
    ],
  }
}
