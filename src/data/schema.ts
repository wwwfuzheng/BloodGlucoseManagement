import type {
  BasalHabit, BolusHabit, CurveModel, DawnRise, DoseEvent, EpochMs, ExerciseEvent, FoodPortion, InsulinId,
  PredictionPoint, Targets, Trend,
} from '../engine/types'
import type { TrialForm } from '../engine/trial'
import type { CarbAdvice, DoseAdvice } from '../engine/advise'
import type { WarningCode } from '../engine/safety'
import type { ExerciseEffectLevel } from '../engine/exercise'
import type { CalibTest } from '../engine/calibrate'

export const SCHEMA_VERSION = 6

export interface Candidate {
  id: string; createdAt: EpochMs; baseVersionId: string; icr: number; isf: number
  insulinId: InsulinId; contextKey: string; testIds: string[]
}

export interface Profile {
  id: 'me'; setupAt: EpochMs; disclaimerAcceptedAt: EpochMs
  bolusInsulinId: InsulinId; basalHabit: BasalHabit; bolusHabit: BolusHabit; weightKg?: number
  penStep: 1 | 0.5; maxBolus: number; targets: Targets; calibrationMode: boolean
  stapleFoodIds: string[]; reviewDelayMin: number; backupIntervalDays: number
  curveOverrides: Partial<Record<InsulinId, CurveModel>>; currentParamVersionId: string
  exerciseLevel?: ExerciseEffectLevel
  candidate?: Candidate
}
export interface ParamVersion { id: string; createdAt: EpochMs; icr: number; isf: number; icrBreakfast?: number; dawn?: DawnRise; source: 'estimated' | 'manual' | 'calibrated'; restoredFrom?: string; candidateId?: string }
export interface DoseRecord extends DoseEvent { id: string; role: 'bolus' | 'basal'; source: 'trial' | 'manual'; note?: string }
export interface ExerciseRecord extends ExerciseEvent { id: string; source: 'trial' | 'manual'; note?: string }
/** grams：按克重填的食物，用户填的克数；portions 始终是换算好的份数 */
export interface MealItem { foodId?: string; name: string; portions: number; carbs: number; grams?: number }
/** forLow：在「记一下吃了什么」里记的，低血糖时吃的 */
export interface MealRecord { id: string; time: EpochMs; items: MealItem[]; totalCarbs: number; absorptionMin: number; note?: string; forLow?: true }
export interface BgReading { id: string; time: EpochMs; value: number; trend?: Trend; source: 'trial' | 'review' | 'manual' }
export interface TrialRecord {
  id: string; createdAt: EpochMs; form: TrialForm; paramVersionId: string; targets: Targets
  prediction: PredictionPoint[]; carbAdvice?: CarbAdvice; doseAdvice?: DoseAdvice; warnings: WarningCode[]
  doseId?: string; mealId?: string; bgId?: string; exerciseId?: string
  review?: {
    dueAt: EpochMs; actualBg?: number; interfered?: boolean; filledAt?: EpochMs
    bgId?: string; measuredAt?: EpochMs; change?: 'meal' | 'dose' | 'other'
  }
  context?: {
    durationMin: number; iob: number; curveOverrides: Profile['curveOverrides']; basalHabit: BasalHabit
    exerciseScale: number; basalDismissedOn?: string; contextKey: string
    priorMeal?: boolean; recentExercise?: boolean
  }
  shadow?: { candidateId: string; prediction: PredictionPoint[] }
}
/** 专项校准的一次测试；doseId / mealId / bgId 是开始时一起记下的那几条记录 */
export interface CalibRecord extends CalibTest { id: string; endBgId?: string; doseId?: string; mealId?: string; bgId?: string }
export type FoodCategory = '快速升糖' | '主食' | '菜' | '水果' | '奶' | '零食' | '调料'
export interface Food extends FoodPortion {
  id: string; portionDesc: string; absorptionMin: 60 | 120 | 180 | 270; builtin: boolean; source?: string
  category?: FoodCategory; rich?: boolean; hint?: string
  aliases?: string[] // 其他叫法与菜里的主要原料，仅用于搜索
  gramsPerPortion?: number // 每份多少克；没有就只能按份填
  weighNote?: string // 按克填时称的是什么（生重还是熟重、去不去皮），填错会差几倍
}
export interface Meta { key: 'meta'; schemaVersion: number; lastBackupAt?: EpochMs; basalReminderDismissedOn?: string }
export interface BackupData {
  profile?: Profile; paramVersions: ParamVersion[]; doses: DoseRecord[]; meals: MealRecord[]
  bgReadings: BgReading[]; trials: TrialRecord[]; foods: Food[]
  exercises?: ExerciseRecord[] // 第 1 版备份没有
  calibTests?: CalibRecord[] // 第 1、2 版备份没有
}
