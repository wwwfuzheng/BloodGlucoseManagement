import { describe, expect, it } from 'vitest'
import type { BgReading, TrialRecord } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { comparisonOption, comparisonRows, predictionText } from '../../src/ui/trialComparison'

const start = new Date(2026, 0, 5, 23, 0).getTime()
const hour = 3_600_000
const trial: TrialRecord = {
  id: 'trial', createdAt: start, paramVersionId: 'old', targets: DEFAULT_TARGETS,
  form: { bg: 8, trend: 'flat', insulinId: 'aspart', units: 3, mealOffsetMin: 0, carbs: 45, absorptionMin: 180 },
  prediction: [{ t: start, bg: 8 }, { t: start + 2 * hour, bg: -2 }], warnings: [], bgId: 'initial',
  shadow: { candidateId: 'other', prediction: [{ t: start, bg: 50 }] },
}
const reading = (id: string, time: number): BgReading => ({ id, time, source: 'manual', value: 1.8 })

describe('原预测曲线', () => {
  it('不采用候选曲线，不把起始、未来和曲线外的实测画进去，跨午夜仍按时间逐条对照', () => {
    const rows = comparisonRows(trial, [
      reading('initial', start + 60_000), reading('end', start + 2 * hour), reading('middle', start + hour),
      reading('early', start), reading('late', start + 2 * hour + 1),
    ], start + 3 * hour)
    expect(rows.map(r => [r.id, r.predicted])).toEqual([['middle', 3], ['end', -2]])
    expect(comparisonRows(trial, rows, start + hour)).toHaveLength(1)
    const { series, tooltip } = comparisonOption(trial, rows)
    expect(series[0]!.data).toEqual([[start, 8], [start + 2 * hour, 2]])
    expect(series[1]!.data).toEqual([[start + hour, 1.8], [start + 2 * hour, 1.8]])
    expect(predictionText(rows[1]!.predicted)).toBe('<2')
    expect(tooltip.formatter([{ seriesIndex: 0, dataIndex: 1, value: [start + 2 * hour, 2] }])).toBe('01:00　原预测约 <2')
  })
})
