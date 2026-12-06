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
export interface MealEvent { time: EpochMs; carbs: number; absorptionMin: number }
export type Trend = 'upFast' | 'up' | 'flat' | 'down' | 'downFast'
export interface Params { icr: number; isf: number }
export interface Targets { target: number; bandLow: number; bandHigh: number; hypo: number; safeLow: number; high: number }
export interface BasalHabit { insulinId: InsulinId; times: string[]; unitsPerDose: number }
export interface BolusHabit { breakfast: number; lunch: number; dinner: number }
export interface PredictionPoint { t: EpochMs; bg: number }
export interface Prediction { points: PredictionPoint[]; min: PredictionPoint; max: PredictionPoint; eventual: number; horizonMin: number }
export interface FoodPortion { name: string; unit: string; carbsPerPortion: number }
