import type { EpochMs } from '../engine/types'
import type { AppDB } from './db'
import {
  SCHEMA_VERSION,
  type BackupData, type BgReading, type DoseRecord, type Food, type MealRecord,
  type Meta, type ParamVersion, type Profile, type TrialRecord,
} from './schema'

export interface Repository {
  getProfile(): Promise<Profile | undefined>; saveProfile(p: Profile): Promise<void>
  addParamVersion(v: Omit<ParamVersion, 'id'>): Promise<ParamVersion>
  getParamVersion(id: string): Promise<ParamVersion | undefined>; listParamVersions(): Promise<ParamVersion[]> // 新→旧
  saveDose(d: DoseRecord): Promise<void>; deleteDose(id: string): Promise<void>; listDoses(from: EpochMs, to: EpochMs): Promise<DoseRecord[]>
  saveMeal(m: MealRecord): Promise<void>; deleteMeal(id: string): Promise<void>; listMeals(from: EpochMs, to: EpochMs): Promise<MealRecord[]>
  saveBg(b: BgReading): Promise<void>; deleteBg(id: string): Promise<void>; listBg(from: EpochMs, to: EpochMs): Promise<BgReading[]>
  saveTrial(t: TrialRecord): Promise<void>; getTrial(id: string): Promise<TrialRecord | undefined>
  listTrials(): Promise<TrialRecord[]>; listDueReviews(now: EpochMs): Promise<TrialRecord[]>
  listCustomFoods(): Promise<Food[]>; saveFood(f: Food): Promise<void>; deleteFood(id: string): Promise<void>
  getMeta(): Promise<Meta>; saveMeta(m: Meta): Promise<void>
  exportAll(): Promise<BackupData>; importAll(d: BackupData, mode: 'replace' | 'merge'): Promise<void>
  transaction<T>(fn: () => Promise<T>): Promise<T>
}

export const newId = (): string => crypto.randomUUID()

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null
const isStr = (x: unknown) => typeof x === 'string' && x.length > 0
const isNum = (x: unknown) => typeof x === 'number' && Number.isFinite(x)
const isOneOf = (x: unknown, xs: readonly string[]) => typeof x === 'string' && xs.includes(x)

const isDoseRecord = (x: unknown): x is DoseRecord =>
  isObj(x) && isStr(x.id) && isNum(x.time) && isStr(x.insulinId) && isNum(x.units)
  && isOneOf(x.role, ['bolus', 'basal']) && isOneOf(x.source, ['trial', 'manual'])
const isMealRecord = (x: unknown): x is MealRecord =>
  isObj(x) && isStr(x.id) && isNum(x.time) && Array.isArray(x.items) && isNum(x.totalCarbs) && isNum(x.absorptionMin)
const isBgReading = (x: unknown): x is BgReading =>
  isObj(x) && isStr(x.id) && isNum(x.time) && isNum(x.value) && isOneOf(x.source, ['trial', 'review', 'manual'])
const isParamVersion = (x: unknown): x is ParamVersion =>
  isObj(x) && isStr(x.id) && isNum(x.createdAt) && isNum(x.icr) && isNum(x.isf)
  && isOneOf(x.source, ['estimated', 'manual', 'calibrated'])
const isTrialRecord = (x: unknown): x is TrialRecord =>
  isObj(x) && isStr(x.id) && isNum(x.createdAt) && isObj(x.form) && isStr(x.paramVersionId)
  && isObj(x.targets) && Array.isArray(x.prediction) && Array.isArray(x.warnings)
  && (x.review === undefined || (isObj(x.review) && isNum(x.review.dueAt)))
const isFood = (x: unknown): x is Food =>
  isObj(x) && isStr(x.id) && isStr(x.name) && isNum(x.carbsPerPortion) && isNum(x.absorptionMin)
  && typeof x.builtin === 'boolean'
const isProfile = (x: unknown): x is Profile =>
  isObj(x) && x.id === 'me' && isNum(x.setupAt) && isStr(x.bolusInsulinId) && isObj(x.basalHabit)
  && isObj(x.bolusHabit) && isObj(x.targets) && isNum(x.maxBolus) && isNum(x.penStep)
  && Array.isArray(x.stapleFoodIds) && isStr(x.currentParamVersionId)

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

  async saveBg(b: BgReading) { await this.db.bgReadings.put(b) }
  deleteBg(id: string) { return this.db.bgReadings.delete(id) }
  listBg(from: EpochMs, to: EpochMs) { return this.db.bgReadings.where('time').between(from, to, true, true).toArray() }

  async saveTrial(t: TrialRecord) { await this.db.trials.put(t) }
  getTrial(id: string) { return this.db.trials.get(id) }
  listTrials() { return this.db.trials.orderBy('createdAt').reverse().toArray() }
  async listDueReviews(now: EpochMs) {
    const rows = await this.db.trials.where('review.dueAt').belowOrEqual(now).toArray()
    return rows.filter(t => t.review && t.review.actualBg === undefined)
  }

  listCustomFoods() { return this.db.foods.toArray() }
  async saveFood(f: Food) { await this.db.foods.put(f) }
  deleteFood(id: string) { return this.db.foods.delete(id) }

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
      if (d.profile !== undefined && !isProfile(d.profile)) throw new Error('备份数据无效：profile')
      if (mode === 'replace') await Promise.all(db.tables.map(t => t.clear()))
      if (d.profile) await db.profile.put(d.profile)
      await db.paramVersions.bulkPut(paramVersions)
      await db.doses.bulkPut(doses)
      await db.meals.bulkPut(meals)
      await db.bgReadings.bulkPut(bgReadings)
      await db.trials.bulkPut(trials)
      await db.foods.bulkPut(foods)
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
