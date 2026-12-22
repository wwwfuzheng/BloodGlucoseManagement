import type { EpochMs, PredictionPoint, Targets } from '../engine/types'
import type { TimelineSegment } from '../engine/timeline'
import { predictedAt } from '../engine/review'
import { fmtError, type CurveMarker } from './curve'
import { formatHHmm } from '../engine/time'
import { COLORS } from './colors'
import { CGM, type CgmPoint } from '../engine/cgm'

interface Row { t: EpochMs; basalUph: number; bolusUph: number }

// 模型值可以低于 2 甚至为负（建议计算依赖它），但显示时最低只到 2，标成 "<2"
const FLOOR = 2
const shown = (bg: number) => Math.max(FLOOR, bg)
const label = (bg: number) => (bg < FLOOR ? '<2' : bg.toFixed(1))

type ExerciseSpan = { from: EpochMs; to: EpochMs; label: string }

// 运动时段：浅色竖条；文字放在条内、顶边往下 16px，避开图顶的「现在」标签
function exerciseMarkAreas(exercises: ExerciseSpan[], x0: EpochMs | undefined, x1: EpochMs | undefined) {
  return x0 === undefined || x1 === undefined ? [] : exercises
    .filter(e => e.to > x0 && e.from < x1)
    .map(e => [
      { xAxis: Math.max(e.from, x0), name: e.label, itemStyle: { color: COLORS.exerciseFill }, label: { show: true, position: 'insideTop', distance: 16, fontSize: 14, color: COLORS.text2 } },
      { xAxis: Math.min(e.to, x1) },
    ])
}

function bandAreas(yMin: number, targets: Targets) {
  return [
    [{ yAxis: yMin, itemStyle: { color: 'rgba(229,72,77,0.12)' } }, { yAxis: targets.hypo }],
    [{ yAxis: targets.hypo, itemStyle: { color: 'rgba(47,158,68,0.10)' } }, { yAxis: targets.high }],
  ]
}

function safeLowLine(targets: Targets) {
  return {
    yAxis: targets.safeLow,
    lineStyle: { color: COLORS.low, type: 'dashed' },
    label: { formatter: `安全下限 ${targets.safeLow.toFixed(1)}`, position: 'insideStartTop', fontSize: 14, color: COLORS.lowText },
  }
}

export function bgChartOption(
  points: PredictionPoint[], targets: Targets, min: PredictionPoint,
  exercises: { from: EpochMs; to: EpochMs; label: string }[] = [],
) {
  const x0 = points[0]?.t, x1 = points[points.length - 1]?.t
  const exerciseAreas = exerciseMarkAreas(exercises, x0, x1)
  const minShown = shown(min.bg)
  const yMin = Math.max(0, Math.floor(Math.min(minShown, targets.hypo) - 1))
  const yMax = Math.ceil(Math.max(targets.high, ...points.map(p => p.bg)) + 1)
  return {
    animation: false,
    grid: { left: 40, right: 20, top: 48, bottom: 28 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (p: { value: [number, number]; dataIndex: number }[]) => {
        const raw = points[p[0].dataIndex]?.bg ?? p[0].value[1]
        return `${formatHHmm(p[0].value[0])}　预计 ${label(raw)}`
      },
    },
    xAxis: { type: 'time', splitNumber: 4, axisLabel: { fontSize: 14, formatter: (v: number) => formatHHmm(v), hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', axisLabel: { fontSize: 14 }, name: 'mmol/L', nameGap: 30, nameTextStyle: { fontSize: 14 }, min: yMin, max: yMax, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [{
      type: 'line', showSymbol: false, smooth: true, smoothMonotone: 'x', lineStyle: { width: 2.5, color: COLORS.primary },
      data: points.map(p => [p.t, Math.round(shown(p.bg) * 100) / 100]),
      markArea: {
        silent: true,
        data: [
          ...bandAreas(yMin, targets),
          ...exerciseAreas,
        ],
      },
      markLine: {
        silent: true, symbol: 'none',
        data: [
          safeLowLine(targets),
          {
            xAxis: points[0]?.t,
            lineStyle: { color: COLORS.text3, type: 'solid' },
            label: { formatter: '现在', position: 'end', fontSize: 14, color: COLORS.text2 },
          },
        ],
      },
      markPoint: {
        silent: true, symbolSize: 44,
        data: [{ coord: [min.t, minShown], value: label(min.bg), itemStyle: { color: min.bg < targets.hypo ? COLORS.hypo : COLORS.primary } }],
        label: { fontSize: 14 },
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
    grid: { left: 40, right: 20, top: 48, bottom: 56 },
    legend: { bottom: 0, icon: 'roundRect', itemWidth: 14, textStyle: { fontSize: 14 } },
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
    xAxis: { type: 'time', splitNumber: 4, axisLabel: { fontSize: 14, formatter: (v: number) => formatHHmm(v), hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', axisLabel: { fontSize: 14 }, name: '单位/小时', nameGap: 30, nameTextStyle: { fontSize: 14 }, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [
      area('长效', COLORS.insulinBasal, series.map(p => p.basalUph)),
      {
        ...area('短效', COLORS.insulinBolus, series.map(p => p.bolusUph)),
        markLine: {
          silent: true, symbol: 'none', lineStyle: { color: COLORS.text3, type: 'solid' },
          label: { formatter: '现在', position: 'end', fontSize: 14, color: COLORS.text2 }, data: [{ xAxis: now }],
        },
      },
      ...(plannedSeries ? [area('计划中的这一针', COLORS.insulinBolus, extra, true)] : []),
    ],
  }
}

// 事件标签：两排；挨得近的放到上面一排，两排都放不下才交给 hideOverlap 藏掉
const MARKER_FONT = 14
const MARKER_ROW_DISTANCE = [2, 20] as const
// 手机竖屏（375 宽）时绘图区约 250px；屏幕更宽时只会错开得保守一点
const MARKER_PLOT_PX = 250
const MARKER_GAP_PX = 6

/** 估算标签宽度（px）：中文按一个字号宽，其余按 0.6 个字号 */
export function markerTextWidth(text: string): number {
  let w = 0
  for (const ch of text) w += ch.charCodeAt(0) >= 0x2e80 ? MARKER_FONT : MARKER_FONT * 0.6
  return w
}

/** 每个标签放第几排（0 = 贴着横轴，1 = 上面一排）；标记须按时间排好 */
export function markerRows(markers: CurveMarker[], from: EpochMs, to: EpochMs): (0 | 1)[] {
  const pxPerMs = MARKER_PLOT_PX / (to - from)
  const end = [-Infinity, -Infinity]
  return markers.map(m => {
    const half = markerTextWidth(m.text) / 2
    const x = (m.t - from) * pxPerMs
    const row = x - half >= end[0]! + MARKER_GAP_PX ? 0 : x - half >= end[1]! + MARKER_GAP_PX ? 1 : 0
    end[row] = Math.max(end[row]!, x + half)
    return row
  })
}

export function curveChartOption(a: {
  segments: TimelineSegment[]; now: EpochMs; from: EpochMs; to: EpochMs; targets: Targets
  exercises: ExerciseSpan[]; markers: CurveMarker[]; cgm?: CgmPoint[]
}) {
  const { segments, now, from, to, targets } = a
  const r2 = (x: number) => Math.round(x * 100) / 100
  const inWin = (t: EpochMs) => t >= from && t <= to
  const toData = (pts: { t: EpochMs; bg: number }[]) => pts.map(p => [p.t, r2(shown(p.bg))])
  const lastIdx = segments.length - 1

  // 线：每段一条实线（t ≤ now），最后一段再加一条虚线（t ≥ now）；窗口外的点裁掉
  const lineDefs: { name: string; dashed: boolean; pts: { t: EpochMs; bg: number }[] }[] = []
  segments.forEach((s, i) => {
    const at = (t: EpochMs) => ({ t, bg: predictedAt(s.points, t) })
    const win = s.points.filter(p => inWin(p.t))
    const first = s.points[0]!, last = s.points[s.points.length - 1]!
    // 段从窗口左边之前开始：补一个正好在 from 的点；段跨过现在：在 now 处补点，实线虚线无缝相接
    if (first.t < from && last.t >= from && !win.some(p => p.t === from)) win.unshift(at(from))
    if (first.t < now && last.t > now && inWin(now) && !win.some(p => p.t === now)) {
      win.push(at(now)); win.sort((x, y) => x.t - y.t)
    }
    const past = win.filter(p => p.t <= now)
    if (past.length) lineDefs.push({ name: '推算', dashed: false, pts: past })
    if (i === lastIdx) {
      const future = win.filter(p => p.t >= now)
      if (future.length) lineDefs.push({ name: '推算（未来）', dashed: true, pts: future })
    }
  })

  // 窗口内的实测点；dataIndex → 段下标
  const anchorSeg: number[] = []
  segments.forEach((s, i) => { if (inWin(s.anchor.time)) anchorSeg.push(i) })
  const anchorData = anchorSeg.map(i => {
    const an = segments[i]!.anchor
    const xy = [an.time, r2(shown(an.value))]
    return an.cgm ? { value: xy, itemStyle: { color: COLORS.cgm } } : xy
  })

  // 血糖仪曲线：窗口内、不晚于现在；相邻两点隔得太久就断开
  const cgmMs = CGM.lineGapMin * 60000
  const cgmPts = (a.cgm ?? []).filter(p => p.time >= from && p.time <= now).sort((x, y) => x.time - y.time)
  const cgmData: (number | null)[][] = []
  cgmPts.forEach((p, i) => {
    const prev = cgmPts[i - 1]
    if (prev && p.time - prev.time > cgmMs) cgmData.push([(prev.time + p.time) / 2, null])
    cgmData.push([p.time, r2(shown(p.value))])
  })

  const vals = [...lineDefs.flatMap(l => l.pts.map(p => shown(p.bg))), ...anchorSeg.map(i => shown(segments[i]!.anchor.value)), ...cgmPts.map(p => shown(p.value))]
  const yMin = Math.max(0, Math.floor(Math.min(...vals, targets.hypo) - 1))
  const yMax = Math.ceil(Math.max(targets.high, ...vals) + 1)

  const marks = {
    markArea: {
      silent: true,
      data: [
        ...bandAreas(yMin, targets),
        ...exerciseMarkAreas(a.exercises, from, to),
      ],
    },
    markLine: {
      silent: true, symbol: 'none',
      data: [
        safeLowLine(targets),
        {
          xAxis: now,
          lineStyle: { color: COLORS.text3, type: 'solid' },
          label: { formatter: '现在', position: 'end', fontSize: 14, color: COLORS.text2 },
        },
      ],
    },
  }

  const lineSeries = lineDefs.map((l, i) => ({
    name: l.name, type: 'line', showSymbol: false, smooth: true, smoothMonotone: 'x',
    lineStyle: { width: 2.5, color: COLORS.primary, type: l.dashed ? 'dashed' : 'solid' },
    itemStyle: { color: COLORS.primary },
    data: toData(l.pts),
    ...(i === 0 ? marks : {}),
  }))
  const prevLabeled = (segIdx: number) => {
    const n = segments[segIdx - 1]?.next
    return n && n.labeled ? n : undefined
  }
  const anchorSeries = {
    name: '实测', type: 'scatter', symbolSize: 9, itemStyle: { color: COLORS.measured },
    data: anchorData,
    label: {
      show: true, position: 'top', fontSize: 14, color: COLORS.text2,
      formatter: (p: { dataIndex: number }) => {
        const n = prevLabeled(anchorSeg[p.dataIndex] ?? -1)
        return n ? fmtError(n.error) : ''
      },
    },
    ...(lineSeries.length === 0 ? marks : {}),
  }
  const cgmSeries: any[] = cgmPts.length ? [{
    name: '血糖仪', type: 'line', showSymbol: false, smooth: false,
    lineStyle: { width: 1.5, color: COLORS.cgm }, itemStyle: { color: COLORS.cgm },
    data: cgmData,
  }] : []
  // 前后 15 分钟内都没有邻居的读数连不成线，单独画成小圆点（同名，图例仍是一项）
  const lonePts = cgmPts.filter((p, i) => {
    const prev = cgmPts[i - 1], next = cgmPts[i + 1]
    return (!prev || p.time - prev.time > cgmMs) && (!next || next.time - p.time > cgmMs)
  })
  if (lonePts.length) cgmSeries.push({
    name: '血糖仪', type: 'scatter', symbol: 'circle', symbolSize: 5, itemStyle: { color: COLORS.cgm },
    data: lonePts.map(p => [p.time, r2(shown(p.value))]),
  } as any)
  const shownMarkers = a.markers.filter(m => inWin(m.t))
  const rows = markerRows(shownMarkers, from, to)
  const markerSeries = {
    name: '事件', type: 'scatter', symbol: 'triangle', symbolSize: 8, itemStyle: { color: COLORS.text2 },
    data: shownMarkers.map((m, i) => ({ value: [m.t, yMin], label: { distance: MARKER_ROW_DISTANCE[rows[i]!] } })),
    label: {
      show: true, position: 'top', distance: MARKER_ROW_DISTANCE[0], fontSize: MARKER_FONT, color: COLORS.text2,
      formatter: (p: { dataIndex: number }) => shownMarkers[p.dataIndex]?.text ?? '',
    },
    labelLayout: { hideOverlap: true },
  }

  // 提示按鼠标所在的时间算：贴近实测点（5 分钟内）显示实际值，否则显示所在段在该时刻的预测。
  // 手机上几分钟只差零点几个像素，点不准是哪个点，所以 5 分钟内的实测点按时间先后全列出来
  const tooltipFormatter = (items: { axisValue?: number; value: [number, number] }[]) => {
    const t = items?.[0]?.axisValue ?? items?.[0]?.value?.[0]
    if (t === undefined || !Number.isFinite(t)) return ''
    const near = anchorSeg.filter(si => Math.abs(segments[si]!.anchor.time - t) <= CGM.matchMin * 60000)
    if (near.length) {
      return near.map(si => {
        const seg = segments[si]!
        const n = prevLabeled(si)
        const tail = n ? `（预测 ${label(n.predicted)}，差 ${fmtError(n.error)}）` : ''
        return `${formatHHmm(seg.anchor.time)}　${seg.anchor.cgm ? '血糖仪' : '实际'} ${seg.anchor.value.toFixed(1)}${tail}`
      }).join('<br/>')
    }
    let cover: TimelineSegment | undefined
    for (const s of segments) if (s.anchor.time <= t && t <= s.end) cover = s
    let c: CgmPoint | undefined
    for (const p of a.cgm ?? []) {
      if (p.time > now || Math.abs(p.time - t) > CGM.matchMin * 60000) continue
      if (!c || Math.abs(p.time - t) < Math.abs(c.time - t)) c = p
    }
    if (c) {
      // 时间、所在段、推算都按这条读数的时刻，而不是鼠标的时刻
      let cc: TimelineSegment | undefined
      for (const s of segments) if (s.anchor.time <= c.time && c.time <= s.end) cc = s
      const head = `${formatHHmm(c.time)}　血糖仪 ${c.value.toFixed(1)}`
      return cc ? `${head} · 推算约 ${label(predictedAt(cc.points, c.time))}` : head
    }
    if (!cover) return ''
    return `${formatHHmm(t)}　约 ${label(predictedAt(cover.points, t))}`
  }

  return {
    animation: false,
    grid: { left: 40, right: 20, top: 30, bottom: cgmPts.length ? 48 : 28 },
    ...(cgmPts.length ? {
      legend: {
        bottom: 0, data: ['血糖仪', '推算', '实测'], selectedMode: false, icon: 'roundRect', itemWidth: 14,
        textStyle: { fontSize: 14 }, formatter: (n: string) => (n === '实测' ? '记的血糖' : n),
      },
    } : {}),
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: tooltipFormatter,
    },
    xAxis: { type: 'time', min: from, max: to, axisLabel: { fontSize: 14, formatter: (v: number) => formatHHmm(v), hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', axisLabel: { fontSize: 14 }, name: 'mmol/L', nameTextStyle: { fontSize: 14 }, min: yMin, max: yMax, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [...lineSeries, ...cgmSeries, anchorSeries, markerSeries],
  }
}
