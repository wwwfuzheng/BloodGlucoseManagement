import type { BgReading, TrialRecord } from '../data/schema'
import { predictedAt } from '../engine/review'
import { formatHHmm, localTimeOn } from '../engine/time'
import { COLORS } from './colors'

export const PERIODS = ['今天', '昨天', '近 7 天'] as const
export type Period = typeof PERIODS[number]

/** 按本地日期选试算，不按复盘到期日，也不把今天折算成过去 24 小时。 */
export function periodStart(now: number, period: Period): number {
  const date = new Date(localTimeOn(now, '00:00'))
  return date.setDate(date.getDate() - (period === '今天' ? 0 : period === '昨天' ? 1 : 6))
}

export function comparisonRows(trial: TrialRecord, readings: BgReading[], now: number) {
  const { prediction } = trial
  const first = prediction[0], last = prediction.at(-1)
  if (!first || !last) return []
  // 禁止 predictedAt 在曲线之外取端点。起始血糖是试算输入，不能用来验证自己。
  return readings.filter(b => b.time > first.t && b.time <= last.t && b.time <= now && b.id !== trial.bgId)
    .sort((a, b) => a.time - b.time)
    .map(b => ({ ...b, predicted: predictedAt(prediction, b.time) }))
}

export const predictionText = (n: number) => n < 2 ? '<2' : n.toFixed(1)

export function comparisonOption(trial: TrialRecord, rows: ReturnType<typeof comparisonRows>) {
  const points = trial.prediction
  return {
    animation: false,
    grid: { left: 34, right: 26, top: 10, bottom: 34 },
    tooltip: {
      trigger: 'axis', confine: true,
      formatter: (items: { seriesIndex: number; dataIndex: number; value: [number, number] }[]) =>
        items.map(p => {
          const label = p.seriesIndex === 0 ? '原预测约 ' + predictionText(points[p.dataIndex]!.bg) : '手记 ' + p.value[1]
          return formatHHmm(p.value[0]) + '　' + label
        }).join('<br>'),
    },
    xAxis: {
      type: 'time', min: points[0]?.t, max: points.at(-1)?.t, splitNumber: 4,
      axisLabel: { formatter: (v: number) => formatHHmm(v), fontSize: 14, hideOverlap: true },
    },
    yAxis: { type: 'value', axisLabel: { fontSize: 14 }, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [
      {
        name: '原预测', type: 'line', showSymbol: false, lineStyle: { color: COLORS.primary, width: 3 },
        data: points.map(p => [p.t, Math.max(2, p.bg)]),
      },
      {
        name: '手记', type: 'scatter', symbolSize: 12, z: 4,
        itemStyle: { color: COLORS.measured, borderColor: '#fff', borderWidth: 1.5 },
        data: rows.map(b => [b.time, b.value]),
      },
    ],
  }
}
