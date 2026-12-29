export type EpochMs = number
export type InsulinId = 'aspart' | 'lispro' | 'glulisine' | 'fasterAspart' | 'regular'
  | 'nph' | 'detemir' | 'glargineU100' | 'glargineU300' | 'degludec'
export type CurveModel =
  | { type: 'exponential'; tp: number; td: number }
  | { type: 'trapezoid'; r: number; p: number; e: number }
export interface InsulinDef {
  id: InsulinId; name: string; brands: string
  role: 'bolus' | 'basal'; family: 'rapid' | 'regular' | 'intermediate' | 'long'
  model: CurveModel
}
export type InsulinCatalog = Record<InsulinId, InsulinDef>
export interface DoseEvent { time: EpochMs; insulinId: InsulinId; units: number }
/** forLow：低血糖时为了升血糖吃的，见 mealIcr */
export interface MealEvent { time: EpochMs; carbs: number; absorptionMin: number; forLow?: true }
export type Trend = 'upFast' | 'up' | 'flat' | 'down' | 'downFast'
/** min：本地时刻从 0 点起的整分钟；left：从那时到测完还会升多少 */
export interface DawnPoint { min: number; left: number }
/** 早上会升：不吃不打时每天早上自己升多少。basal 是测的时候用的长效习惯 */
export interface DawnRise { points: DawnPoint[]; basal: BasalHabit }
/**
 * icrBreakfast：早餐单独的碳水系数，没设时早餐也用 icr。dawn：早上会升，没启用时不算。
 * 两个都是必填键，漏传会让类型检查报错
 */
export interface Params { icr: number; isf: number; icrBreakfast: number | undefined; dawn: DawnRise | undefined }
export interface Targets { target: number; bandLow: number; bandHigh: number; hypo: number; safeLow: number; high: number }
export interface BasalHabit { insulinId: InsulinId; times: string[]; unitsPerDose: number }
export interface BolusHabit { breakfast: number; lunch: number; dinner: number }
export interface PredictionPoint { t: EpochMs; bg: number }
export type ExerciseKind = 'walk' | 'jog' | 'mop' | 'elliptical'
export interface ExerciseEvent { time: EpochMs; kind: ExerciseKind; durationMin: number }   // time = 开始
export interface Prediction {
  points: PredictionPoint[]; min: PredictionPoint; max: PredictionPoint; eventual: number; horizonMin: number
  /** 运动在 eventual 时刻的累计影响（≤ 0）；没传运动时不出现 */
  exerciseDelta?: number
  /** 早上会升到 eventual 时刻累计升多少；没启用时不出现 */
  dawnDelta?: number
  /** 按「今早没升」算的曲线，低血糖校验用；和含这一项的曲线一样时不出现 */
  withoutDawn?: { points: PredictionPoint[]; min: PredictionPoint; eventual: number }
}
export interface FoodPortion { name: string; unit: string; carbsPerPortion: number }
