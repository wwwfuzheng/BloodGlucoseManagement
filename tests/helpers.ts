import { AppDB } from '../src/data/db'
import { DexieRepository, type Repository } from '../src/data/repo'
import type { BackupData, DoseRecord, ParamVersion, Profile } from '../src/data/schema'
import type { BasalHabit, DawnRise } from '../src/engine/types'
import { candidateKey } from '../src/ui/candidate'

export function freshRepo(): DexieRepository {
  return new DexieRepository(new AppDB('t-' + crypto.randomUUID()))
}

export function dose(id: string, time = 1000): DoseRecord {
  return { id, time, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }
}

export const emptyData: BackupData = {
  paramVersions: [], doses: [], meals: [], bgReadings: [], trials: [], foods: [], exercises: [], calibTests: [],
}

/** 存一次能和预计比较的正餐：打针、吃饭、起始血糖 8，预计一直是 8，3 小时后复盘，实测是 8 + error */
export async function saveReviewedMeal(repo: Repository, profile: Profile, start: number, error = 0): Promise<void> {
  const MIN = 60_000, measured = start + 180 * MIN, insulinId = profile.bolusInsulinId
  const [doseId, mealId, bgId, reviewId] = ['d', 'm', 'b', 'r'].map(x => x + start) as [string, string, string, string]
  await repo.saveDose({ id: doseId, time: start, insulinId, units: 4, role: 'bolus', source: 'trial' })
  await repo.saveMeal({ id: mealId, time: start, totalCarbs: 45, absorptionMin: 180, items: [] })
  await repo.saveBg({ id: bgId, time: start, value: 8, trend: 'flat', source: 'trial' })
  await repo.saveBg({ id: reviewId, time: measured, value: 8 + error, source: 'review' })
  await repo.saveTrial({
    id: 't' + start, createdAt: start, paramVersionId: profile.currentParamVersionId, targets: { ...profile.targets }, warnings: [],
    form: { bg: 8, trend: 'flat', insulinId, units: 4, carbs: 45, mealOffsetMin: 0, absorptionMin: 180 },
    prediction: [{ t: start, bg: 8 }, { t: start + 360 * MIN, bg: 8 }], doseId, mealId, bgId,
    review: { dueAt: measured, actualBg: 8 + error, measuredAt: measured, bgId: reviewId, filledAt: measured },
    context: {
      iob: 0, durationMin: 300, curveOverrides: {}, exerciseScale: 1,
      contextKey: candidateKey(profile), basalHabit: { ...profile.basalHabit, times: [...profile.basalHabit.times] },
    },
  })
}

export const DAWN_HABIT: BasalHabit = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 7 }
/** 设计第 1 节的例子 */
export const DAWN: DawnRise = { basal: DAWN_HABIT, points: [
  { min: 480, left: 3.7 }, { min: 540, left: 3.1 }, { min: 600, left: 2.7 }, { min: 660, left: 0.4 }, { min: 720, left: 0 },
] }
/** 碳水系数 12.5、敏感系数 2.5，加上早上会升，存成现在用的版本。页面上只能从专项校准启用。之后要重新读 profile store */
export async function saveDawnVersion(repo: Repository, dawn: DawnRise, createdAt: number): Promise<ParamVersion> {
  const v = await repo.addParamVersion({ createdAt, icr: 12.5, isf: 2.5, dawn, source: 'calibrated' })
  await repo.saveProfile({ ...(await repo.getProfile())!, currentParamVersionId: v.id })
  return v
}
