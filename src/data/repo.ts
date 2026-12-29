import type { EpochMs } from '../engine/types'
import type { AppDB } from './db'
import { INSULINS } from '../engine/insulins'
import { checkParams } from '../engine/bounds'
import { checkDawn } from '../engine/dawn'
import { validateCurve } from '../engine/insulinCurve'
import type { CgmPoint } from '../engine/cgm'
import { EXERCISE } from '../engine/exercise'
import type { BasalHabit, CurveModel, DawnRise } from '../engine/types'
import {
  SCHEMA_VERSION,
  type BackupData, type BgReading, type CalibRecord, type DoseRecord, type ExerciseRecord, type Food, type MealRecord,
  type Meta, type ParamVersion, type Profile, type TrialRecord,
} from './schema'

type ReviewTarget = { id: string; dueAt: EpochMs }
export type ClearScope = 'records' | 'all'

export interface Repository {
  getProfile(): Promise<Profile | undefined>; saveProfile(p: Profile): Promise<void>
  addParamVersion(v: Omit<ParamVersion, 'id'>): Promise<ParamVersion>
  getParamVersion(id: string): Promise<ParamVersion | undefined>; listParamVersions(): Promise<ParamVersion[]> // 新→旧
  saveDose(d: DoseRecord): Promise<void>; deleteDose(id: string): Promise<void>; listDoses(from: EpochMs, to: EpochMs): Promise<DoseRecord[]>
  saveMeal(m: MealRecord): Promise<void>; deleteMeal(id: string): Promise<void>; listMeals(from: EpochMs, to: EpochMs): Promise<MealRecord[]>
  saveExercise(e: ExerciseRecord): Promise<void>; deleteExercise(id: string): Promise<void>
  listExercises(from: EpochMs, to: EpochMs): Promise<ExerciseRecord[]>
  saveBg(b: BgReading): Promise<void>; deleteBg(id: string): Promise<void>; listBg(from: EpochMs, to: EpochMs): Promise<BgReading[]>
  saveTrial(t: TrialRecord): Promise<void>; getTrial(id: string): Promise<TrialRecord | undefined>
  listTrials(): Promise<TrialRecord[]>; listDueReviews(now: EpochMs): Promise<TrialRecord[]>
  deleteDueReviews(targets: ReviewTarget[], now: EpochMs): Promise<number>
  clearLocalData(scope: ClearScope): Promise<void>
  listCustomFoods(): Promise<Food[]>; saveFood(f: Food): Promise<void>; deleteFood(id: string): Promise<void>
  putCgm(points: CgmPoint[]): Promise<number> // upsert by time; returns how many times were not stored before
  listCgm(from: EpochMs, to: EpochMs): Promise<CgmPoint[]> // inclusive, ascending
  deleteCgmBefore(t: EpochMs): Promise<void> // deletes time < t
  clearCgm(): Promise<void>
  saveCalibTest(t: CalibRecord): Promise<void>; deleteCalibTests(ids: string[]): Promise<void>
  listCalibTests(): Promise<CalibRecord[]> // 按开始时间升序
  getMeta(): Promise<Meta>; saveMeta(m: Meta): Promise<void>
  exportAll(): Promise<BackupData>; importAll(d: BackupData, mode: 'replace' | 'merge'): Promise<void>
  transaction<T>(fn: () => Promise<T>): Promise<T>
}

export const newId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // insecure contexts (http LAN testing) have no randomUUID: RFC4122 v4 via Math.random
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16)
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const isStr = (x: unknown) => typeof x === 'string' && x.length > 0
const isNum = (x: unknown) => typeof x === 'number' && Number.isFinite(x)
const isOneOf = (x: unknown, xs: readonly unknown[]) => xs.includes(x)
const isInsulinId = (x: unknown) => typeof x === 'string' && Object.prototype.hasOwnProperty.call(INSULINS, x)
const TRENDS = ['upFast', 'up', 'flat', 'down', 'downFast']
const isTrend = (x: unknown) => isOneOf(x, TRENDS)
const isOptId = (x: unknown) => x === undefined || isStr(x)
const isOptNum = (x: unknown) => x === undefined || isNum(x)
const isStrArray = (x: unknown) => Array.isArray(x) && x.every(s => typeof s === 'string')
const isTargets = (x: unknown) =>
  isObj(x) && ['target', 'bandLow', 'bandHigh', 'hypo', 'safeLow', 'high'].every(k => isNum(x[k]))

const isDoseRecord = (x: unknown): x is DoseRecord =>
  isObj(x) && isStr(x.id) && isNum(x.time) && isInsulinId(x.insulinId) && isNum(x.units)
  && isOneOf(x.role, ['bolus', 'basal']) && isOneOf(x.source, ['trial', 'manual'])
const isExerciseKind = (x: unknown) => isOneOf(x, Object.keys(EXERCISE.during))
const isExerciseRecord = (x: unknown): x is ExerciseRecord =>
  isObj(x) && isStr(x.id) && isNum(x.time) && isExerciseKind(x.kind)
  && isNum(x.durationMin) && (x.durationMin as number) >= 5 && (x.durationMin as number) <= 180
  && isOneOf(x.source, ['trial', 'manual']) && (x.note === undefined || typeof x.note === 'string')
const isTrialExercise = (x: unknown) =>
  x === undefined || (isObj(x) && isExerciseKind(x.kind) && isNum(x.durationMin) && isOneOf(x.offsetMin, [0, 30, 60]))
const isMealItem = (x: unknown) =>
  isObj(x) && typeof x.name === 'string' && isNum(x.portions) && isNum(x.carbs)
  && (x.foodId === undefined || typeof x.foodId === 'string')
  && (x.grams === undefined || (isNum(x.grams) && (x.grams as number) >= 0))
const isMealRecord = (x: unknown): x is MealRecord =>
  isObj(x) && isStr(x.id) && isNum(x.time) && Array.isArray(x.items) && x.items.every(isMealItem)
  && isNum(x.totalCarbs) && isNum(x.absorptionMin) && isOneOf(x.forLow, [undefined, true])
const isBgReading = (x: unknown): x is BgReading =>
  isObj(x) && isStr(x.id) && isNum(x.time) && isNum(x.value) && isOneOf(x.source, ['trial', 'review', 'manual'])
  && (x.trend === undefined || isTrend(x.trend))
// 先把结构查全，checkDawn 只查数值
const isDawn = (x: unknown): x is DawnRise =>
  isObj(x) && Array.isArray(x.points) && x.points.every(p => isObj(p) && isNum(p.min) && isNum(p.left))
  && isBasalHabit(x.basal)
const isParamVersion = (x: unknown): x is ParamVersion =>
  isObj(x) && isStr(x.id) && isNum(x.createdAt) && isNum(x.icr) && isNum(x.isf) && isOptNum(x.icrBreakfast)
  && checkParams(x.icr as number, x.isf as number, x.icrBreakfast as number | undefined) === null
  && (x.dawn === undefined || (isDawn(x.dawn) && checkDawn(x.dawn, x.icrBreakfast as number | undefined) === null))
  && isOneOf(x.source, ['estimated', 'manual', 'calibrated']) && isOptId(x.restoredFrom) && isOptId(x.candidateId)
const isPredPoint = (x: unknown) => isObj(x) && isNum(x.t) && isNum(x.bg)
const isTrialRecord = (x: unknown): x is TrialRecord =>
  isObj(x) && isStr(x.id) && isNum(x.createdAt) && isStr(x.paramVersionId)
  && isObj(x.form) && isInsulinId(x.form.insulinId) && isTrend(x.form.trend) && isTrialExercise(x.form.exercise)
  && (x.exerciseId === undefined || typeof x.exerciseId === 'string')
  && isTargets(x.targets) && Array.isArray(x.prediction) && x.prediction.every(isPredPoint)
  && Array.isArray(x.warnings)
  && [x.doseId, x.mealId, x.bgId].every(isOptId)
  && (x.review === undefined || (isObj(x.review) && isNum(x.review.dueAt)
    && isOptNum(x.review.actualBg) && isOptNum(x.review.measuredAt) && isOptId(x.review.bgId) && isOptNum(x.review.filledAt)
    && (x.review.interfered === undefined || typeof x.review.interfered === 'boolean')
    && isOneOf(x.review.change, [undefined, 'meal', 'dose', 'other'])))
  && (x.shadow === undefined || (isObj(x.shadow) && isStr(x.shadow.candidateId)
    && Array.isArray(x.shadow.prediction) && x.shadow.prediction.length > 0 && x.shadow.prediction.every(isPredPoint)))
  && (x.context === undefined || isTrialContext(x.context))
const isFood = (x: unknown): x is Food =>
  isObj(x) && isStr(x.id) && isStr(x.name) && typeof x.unit === 'string' && typeof x.portionDesc === 'string'
  && isOneOf(x.absorptionMin, [60, 120, 180, 270]) && isNum(x.carbsPerPortion) && (x.carbsPerPortion as number) > 0
  && x.builtin === false
  && (x.category === undefined || isOneOf(x.category, ['快速升糖', '主食', '菜', '水果', '奶', '零食', '调料']))
  && (x.rich === undefined || typeof x.rich === 'boolean') && (x.hint === undefined || typeof x.hint === 'string')
  && (x.aliases === undefined || isStrArray(x.aliases))
  && (x.gramsPerPortion === undefined || (isNum(x.gramsPerPortion) && (x.gramsPerPortion as number) > 0))
  && (x.weighNote === undefined || typeof x.weighNote === 'string')
const isFinished = (x: Record<string, unknown>) => {
  if (x.kind === 'basal') return isNum(x.minBg) && isNum(x.maxBg)
  if (x.kind === 'dawn') return (x.readings as unknown[] | undefined)?.length === 4 && x.basal !== undefined
  return isNum(x.endBg)
}
// 做完的必须有算结果要用的数，作废的必须有原因。以前的第 1 步没有存长效习惯，也能导入
const isCalibRecord = (x: unknown): x is CalibRecord =>
  isObj(x) && isStr(x.id) && isOneOf(x.kind, ['basal', 'dawn', 'meal', 'correction']) && isInsulinId(x.insulinId)
  && isNum(x.startedAt) && isNum(x.dueAt) && isNum(x.startBg)
  && (isOneOf(x.kind, ['meal', 'correction']) ? isNum(x.units) : isOptNum(x.units))
  && (x.kind === 'meal' ? isNum(x.carbs) : isOptNum(x.carbs))
  && isOneOf(x.status, ['running', 'done', 'void'])
  && (x.status === 'void' ? isOneOf(x.voidReason, ['low', 'interfered', 'cancelled']) : x.voidReason === undefined)
  && isOptNum(x.finishedAt) && isOptNum(x.endBg) && isOptNum(x.minBg) && isOptNum(x.maxBg)
  && (x.readings === undefined || (Array.isArray(x.readings) && x.readings.every(isNum)))
  && (x.basal === undefined || isBasalHabit(x.basal))
  && (x.status !== 'done' || isFinished(x))
  && [x.doseId, x.mealId, x.bgId, x.endBgId].every(id => id === undefined || typeof id === 'string')
// 'HH:mm'，00:00–23:59
const isHabitTime = (x: unknown) => typeof x === 'string' && /^\d{2}:\d{2}$/.test(x)
  && Number(x.slice(0, 2)) <= 23 && Number(x.slice(3)) <= 59
const isHabitTimes = (x: unknown) => Array.isArray(x) && x.length > 0 && x.every(isHabitTime)
const isBasalHabit = (x: unknown): x is BasalHabit =>
  isObj(x) && isInsulinId(x.insulinId) && isHabitTimes(x.times) && isNum(x.unitsPerDose)
// 每条曲线微调：已知胰岛素、与该胰岛素默认模型同类型、数值合法并通过 validateCurve
const isCurveModel = (x: unknown): x is CurveModel =>
  isObj(x) && ((x.type === 'exponential' && isNum(x.tp) && isNum(x.td))
    || (x.type === 'trapezoid' && isNum(x.r) && isNum(x.p) && isNum(x.e)))
const isCurveOverrides = (x: unknown) => isObj(x) && Object.entries(x).every(([id, m]) =>
  isInsulinId(id) && isCurveModel(m) && m.type === INSULINS[id as keyof typeof INSULINS].model.type
  && validateCurve(m) === null)
const isTrialContext = (x: unknown) => isObj(x) && isStr(x.contextKey)
  && (x.priorMeal === undefined || typeof x.priorMeal === 'boolean')
  && (x.recentExercise === undefined || typeof x.recentExercise === 'boolean')
  && isNum(x.durationMin) && (x.durationMin as number) > 0 && isNum(x.iob)
  && isCurveOverrides(x.curveOverrides) && isNum(x.exerciseScale) && isOptId(x.basalDismissedOn)
  && isBasalHabit(x.basalHabit)
const isCandidate = (x: unknown) => isObj(x) && isStr(x.id) && isNum(x.createdAt)
  && isStr(x.contextKey) && isStr(x.baseVersionId) && isInsulinId(x.insulinId)
  && Array.isArray(x.testIds) && x.testIds.length > 0 && x.testIds.every(isStr)
  && checkParams(x.icr as number, x.isf as number) === null
const isProfile = (x: unknown): x is Profile =>
  isObj(x) && x.id === 'me' && isNum(x.setupAt) && isNum(x.disclaimerAcceptedAt)
  && isInsulinId(x.bolusInsulinId)
  && isBasalHabit(x.basalHabit)
  && isObj(x.bolusHabit) && ['breakfast', 'lunch', 'dinner'].every(k => isNum((x.bolusHabit as Record<string, unknown>)[k]))
  && isOptNum(x.weightKg) && isOneOf(x.penStep, [1, 0.5]) && isNum(x.maxBolus) && isTargets(x.targets)
  && typeof x.calibrationMode === 'boolean' && isStrArray(x.stapleFoodIds)
  && isNum(x.reviewDelayMin) && isNum(x.backupIntervalDays)
  && isCurveOverrides(x.curveOverrides) && isStr(x.currentParamVersionId)
  && (x.candidate === undefined || isCandidate(x.candidate))
  && (x.exerciseLevel === undefined || isOneOf(x.exerciseLevel, ['low', 'normal', 'high']))

function checkAll<T>(rows: unknown, guard: (x: unknown) => x is T, label: string): T[] {
  if (!Array.isArray(rows)) throw new Error(`备份数据无效：${label} 不是数组`)
  rows.forEach((r, i) => {
    if (!guard(r)) throw new Error(`备份数据无效：${label}[${i}]`)
  })
  return rows as T[]
}

export class DexieRepository implements Repository {
  private db: AppDB
  constructor(db: AppDB) { this.db = db }

  getProfile() { return this.db.profile.get('me') }
  async saveProfile(p: Profile) { await this.db.profile.put(p) }

  async addParamVersion(v: Omit<ParamVersion, 'id'>) {
    const pv: ParamVersion = { ...v, id: newId() }
    await this.db.paramVersions.add(pv)
    return pv
  }
  getParamVersion(id: string) { return this.db.paramVersions.get(id) }
  listParamVersions() { return this.db.paramVersions.orderBy('createdAt').reverse().toArray() }

  async saveDose(d: DoseRecord) { await this.db.doses.put(d) }
  deleteDose(id: string) { return this.db.doses.delete(id) }
  listDoses(from: EpochMs, to: EpochMs) { return this.db.doses.where('time').between(from, to, true, true).toArray() }

  async saveMeal(m: MealRecord) { await this.db.meals.put(m) }
  deleteMeal(id: string) { return this.db.meals.delete(id) }
  listMeals(from: EpochMs, to: EpochMs) { return this.db.meals.where('time').between(from, to, true, true).toArray() }

  async saveExercise(e: ExerciseRecord) { await this.db.exercises.put(e) }
  deleteExercise(id: string) { return this.db.exercises.delete(id) }
  listExercises(from: EpochMs, to: EpochMs) { return this.db.exercises.where('time').between(from, to, true, true).toArray() }

  async saveBg(b: BgReading) { await this.db.bgReadings.put(b) }
  deleteBg(id: string) { return this.db.bgReadings.delete(id) }
  listBg(from: EpochMs, to: EpochMs) { return this.db.bgReadings.where('time').between(from, to, true, true).toArray() }

  async saveTrial(t: TrialRecord) { await this.db.trials.put(t) }
  getTrial(id: string) { return this.db.trials.get(id) }
  listTrials() { return this.db.trials.orderBy('createdAt').reverse().toArray() }
  async listDueReviews(now: EpochMs) {
    const rows = await this.db.trials.where('review.dueAt').belowOrEqual(now).reverse().toArray()
    return rows.filter(t => t.review && t.review.actualBg === undefined)
  }

  deleteDueReviews(targets: ReviewTarget[], now: EpochMs) {
    // 确认期间可能已在其他页面填写或重新导入。只修改仍与确认清单一致的待办。
    const selected = new Map(targets.map(t => [t.id, t.dueAt]))
    return this.db.transaction('rw', this.db.trials, async () => {
      const rows = await this.db.trials.bulkGet([...selected.keys()])
      const changed: TrialRecord[] = []
      for (const t of rows) {
        const r = t?.review
        if (t && r && r.actualBg === undefined && r.dueAt <= now && r.dueAt === selected.get(t.id)) {
          delete t.review
          changed.push(t)
        }
      }
      await this.db.trials.bulkPut(changed)
      return changed.length
    })
  }

  async clearLocalData(scope: ClearScope) {
    const db = this.db
    await this.transaction(async () => {
      const tables = scope === 'all' ? db.tables
        : [db.doses, db.meals, db.exercises, db.bgReadings, db.trials, db.calibTests, db.cgm]
      await Promise.all(tables.map(t => t.clear()))
      if (scope === 'records') {
        await db.meta.update('meta', { basalReminderDismissedOn: undefined })
        await db.profile.update('me', { candidate: undefined })
      }
    })
  }

  listCustomFoods() { return this.db.foods.toArray() }
  async saveFood(f: Food) { await this.db.foods.put(f) }
  deleteFood(id: string) { return this.db.foods.delete(id) }

  putCgm(points: CgmPoint[]): Promise<number> {
    return this.db.transaction('rw', this.db.cgm, async () => {
      const old = await this.db.cgm.bulkGet(points.map(p => p.time))
      await this.db.cgm.bulkPut(points)
      return old.filter(o => o === undefined).length
    })
  }
  listCgm(from: EpochMs, to: EpochMs) { return this.db.cgm.where('time').between(from, to, true, true).toArray() }
  async deleteCgmBefore(t: EpochMs) { await this.db.cgm.where('time').below(t).delete() }
  clearCgm() { return this.db.cgm.clear() }

  async saveCalibTest(t: CalibRecord) { await this.db.calibTests.put(t) }
  deleteCalibTests(ids: string[]) { return this.db.calibTests.bulkDelete(ids) }
  listCalibTests() { return this.db.calibTests.orderBy('startedAt').toArray() }

  async getMeta(): Promise<Meta> {
    return (await this.db.meta.get('meta')) ?? { key: 'meta', schemaVersion: SCHEMA_VERSION }
  }
  async saveMeta(m: Meta) { await this.db.meta.put(m) }

  async exportAll(): Promise<BackupData> {
    return this.db.transaction('r', this.db.tables, async () => ({
      profile: await this.db.profile.get('me'),
      paramVersions: await this.db.paramVersions.toArray(),
      doses: await this.db.doses.toArray(),
      meals: await this.db.meals.toArray(),
      bgReadings: await this.db.bgReadings.toArray(),
      trials: await this.db.trials.toArray(),
      foods: await this.db.foods.toArray(),
      exercises: await this.db.exercises.toArray(),
      calibTests: await this.db.calibTests.toArray(),
    }))
  }

  async importAll(d: BackupData, mode: 'replace' | 'merge') {
    const db = this.db
    await db.transaction('rw', db.tables, async () => {
      const paramVersions = checkAll(d.paramVersions, isParamVersion, 'paramVersions')
      const doses = checkAll(d.doses, isDoseRecord, 'doses')
      const meals = checkAll(d.meals, isMealRecord, 'meals')
      const bgReadings = checkAll(d.bgReadings, isBgReading, 'bgReadings')
      const trials = checkAll(d.trials, isTrialRecord, 'trials')
      const foods = checkAll(d.foods, isFood, 'foods')
      const exercises = checkAll(d.exercises ?? [], isExerciseRecord, 'exercises')
      const calibTests = checkAll(d.calibTests ?? [], isCalibRecord, 'calibTests')
      if (d.profile !== undefined && !isProfile(d.profile)) throw new Error('备份数据无效：profile')
      if (d.profile) {
        // 当前系数版本必须存在：覆盖时在备份里，合并时在备份或本地已有的版本里
        const ids = new Set(paramVersions.map(v => v.id))
        if (mode === 'merge') for (const id of await db.paramVersions.toCollection().primaryKeys()) ids.add(id)
        if (!ids.has(d.profile.currentParamVersionId)) throw new Error('备份数据无效：profile.currentParamVersionId')
      }
      // 合并时保留本地已有的个人设置，只在本地没有时用备份里的
      const keepLocalProfile = mode === 'merge' && (await db.profile.get('me')) !== undefined
      if (mode === 'replace') await Promise.all([db.profile, db.paramVersions, db.doses, db.meals, db.bgReadings, db.trials, db.foods, db.exercises, db.calibTests].map(t => t.clear()))
      if (d.profile && !keepLocalProfile) await db.profile.put(d.profile)
      await db.paramVersions.bulkPut(paramVersions)
      await db.doses.bulkPut(doses)
      await db.meals.bulkPut(meals)
      await db.bgReadings.bulkPut(bgReadings)
      await db.trials.bulkPut(trials)
      await db.foods.bulkPut(foods)
      await db.exercises.bulkPut(exercises)
      await db.calibTests.bulkPut(calibTests)
    })
  }

  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.transaction('rw', this.db.tables, fn)
  }
}

let current: Repository | undefined
export function setRepository(r: Repository): void { current = r }
export function useRepository(): Repository {
  if (!current) throw new Error('Repository 尚未初始化：请先调用 setRepository()')
  return current
}
