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
/** icrBreakfast：早餐单独的碳水系数，没设时早餐也用 icr。必填键，漏传会让类型检查报错 */
export interface Params { icr: number; isf: number; icrBreakfast: number | undefined }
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
}
export interface FoodPortion { name: string; unit: string; carbsPerPortion: number }
