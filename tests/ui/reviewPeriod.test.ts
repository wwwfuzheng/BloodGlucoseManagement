import { expect, it } from 'vitest'
import { periodFacts } from '../../src/ui/reviewPeriod'
import type { BgReading, Profile, TrialRecord } from '../../src/data/schema'

const at = (d: number, hour = 10) => new Date(2026, 11, d, hour).getTime()
const now = at(23, 15)
const profile = { currentParamVersionId: 'v', bolusInsulinId: 'aspart' } as Profile
const trial = (d: number, more: Partial<TrialRecord> = {}) => ({
  id: 't'+d, createdAt: at(d), paramVersionId: 'v', targets: { hypo:3.9 },
  form: { insulinId:'aspart', units: 2 }, ...more,
} as TrialRecord)
const bg = (time: number, value = 3.6): BgReading => ({ id: String(time), value, time, source: 'manual' })

it('含当天、排除未来，试算计数只看现用版本和短效或进餐，清理待办不抹掉原试算', () => {
  const trials = [trial(23), trial(17, { createdAt: at(17,0) }), trial(19, { paramVersionId:'old' }),
    trial(21, { form:{ insulinId:'aspart', units:0 } as TrialRecord['form'] }), trial(16), trial(24),
    trial(18,{ form:{ insulinId:'aspart', units:0, carbs:10 } as TrialRecord['form'] })]
  expect(periodFacts(trials, [], profile, 3.9, now, 7).trials).toBe(3)
})
it('手记仍按当时较高的低血糖线检查，清掉待办、换版本都不抹掉这次风险', () => {
  const t = trial(19, { paramVersionId:'old', targets: {hypo:4.5} as TrialRecord['targets'] })
  const before = trial(12, { targets:t.targets, review:{dueAt:at(12,13)} })
  const readings = [bg(at(12,12),4.2), bg(at(19,12),4.2), bg(at(19,19),4.2)]
  expect(periodFacts([t,before], readings, profile, 3.9, now, 7)).toMatchObject({
    lowCount:1, lastLowAt:at(19,12), previousLow:true, trials:0,
  })
  expect(periodFacts([t,before], readings, profile, 4.3, now, 7).lowCount).toBe(2)
})
it('两段按本地午夜划分，独立手记也查低血糖，同一测量时间去重，不计入未来读数', () => {
  const hand = [bg(at(9)), bg(at(10,0)), bg(at(17,0)), bg(at(17,0)), bg(at(19),3.9), bg(at(20)), bg(at(23,16))]
  expect(periodFacts([], hand, profile, 3.9, now, 7)).toMatchObject({
    lowCount: 2, lastLowAt: at(20), previousLow: true,
  })
  expect(periodFacts([], [bg(at(9))], profile, 3.9, now, 7)).toMatchObject({ lowCount:0, previousLow:false })
})
