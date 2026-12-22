import type { CalibRecord, Candidate, Profile } from '../data/schema'
import { recentTests } from '../engine/calibrate'
import { INSULINS } from '../engine/insulins'
import { estimateParams } from '../engine/params'
import type { compareCandidate } from './reviewInsights'

/** 仅对照相同的模型与用药设置，提醒时间、备份、常吃食物等不影响对照。 */
export function candidateKey(p: Profile): string {
  const { bolusInsulinId, basalHabit, bolusHabit, weightKg, penStep, maxBolus, targets, calibrationMode,
    curveOverrides, exerciseLevel = 'normal' } = p
  return JSON.stringify({ bolusInsulinId, basalHabit, bolusHabit, weightKg, penStep, maxBolus, targets,
    calibrationMode, curveOverrides, exerciseLevel })
}

export function candidateFits(p: Profile, c: Candidate): boolean {
  return c.baseVersionId === p.currentParamVersionId && c.insulinId === p.bolusInsulinId && c.contextKey === candidateKey(p)
}

export function sourceTests(tests: CalibRecord[], c: Pick<Candidate, 'createdAt' | 'insulinId'>): CalibRecord[] {
  return recentTests(tests, c.createdAt, c.insulinId)
    .filter(t => t.status === 'done' || t.voidReason === 'low')
}

export function habitEstimate(p: Profile) {
  return estimateParams({
    bolusHabit: p.bolusHabit, basalHabit: p.basalHabit, weightKg: p.weightKg,
    bolusFamily: INSULINS[p.bolusInsulinId].family === 'regular' ? 'regular' : 'rapid',
  })
}

export type Comparison = ReturnType<typeof compareCandidate>

/** 最少 3 次只是显示比较的门槛，不能证明安全。 */
export function adoptionBlock(report: Comparison): string | undefined {
  if (report.candidateMisses > 0) return '候选漏掉过低血糖，暂不能启用。请和医生核对。'
  if (report.count < 3) return '资料不足，至少要有 3 次可核对的独立复盘。'
  if (!(report.candidateMae <= report.currentMae)) return '候选的平均误差更大，暂不能启用。请和医生核对。'
}
