import { defineStore } from 'pinia'
import type { DoseEvent, EpochMs, ExerciseEvent, MealEvent } from '../engine/types'
import { newId, useRepository } from '../data/repo'
import { validateInputs } from '../engine/safety'
import type { BgReading, DoseRecord, ExerciseRecord, MealRecord } from '../data/schema'

const HOUR = 3600_000
/** 只加载近 72 小时的记录 */
export const RECENT_MS = 72 * HOUR
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const FUTURE_TOLERANCE = 5 * 60_000
// 已确认的、计划在未来 15/30 分钟吃的餐也要出现在下一次试算的历史里
export const LOAD_AHEAD = 60 * 60_000

// 计划中的餐（确认后 15/30 分钟再吃）可以晚到 now + 60 分钟；打针和血糖只容许 5 分钟
function assertNotFuture(time: EpochMs, now: EpochMs, tolerance = FUTURE_TOLERANCE) {
  if (!(time <= now + tolerance)) throw new Error('时间不能晚于现在')
}
function assertFinite(...xs: number[]) {
  if (!xs.every(Number.isFinite)) throw new Error('数值无效')
}
function assertRange(i: { bg?: number; carbs?: number; units?: number }) {
  const errs = validateInputs(i)
  if (errs.length) throw new Error(errs[0])
}
function assertDose(units: number) {
  if (units <= 0) throw new Error('剂量应在 0–50 单位之间')
  assertRange({ units })
}
function assertMeal(m: Omit<MealRecord, 'id'>, now: EpochMs) {
  assertNotFuture(m.time, now, LOAD_AHEAD)
  assertFinite(m.totalCarbs, m.absorptionMin, ...m.items.flatMap(i => [i.portions, i.carbs, i.grams ?? 0]))
  if (m.items.some(i => i.portions < 0 || i.carbs < 0 || (i.grams ?? 0) < 0)) throw new Error('数值无效')
  assertRange({ carbs: m.totalCarbs })
}
function assertBg(b: Omit<BgReading, 'id'>, now: EpochMs) {
  assertNotFuture(b.time, now); assertFinite(b.value); assertRange({ bg: b.value })
}
function assertExercise(e: Omit<ExerciseRecord, 'id'>, now: EpochMs) {
  assertNotFuture(e.time, now, LOAD_AHEAD)
  assertFinite(e.durationMin)
  if (e.durationMin < 5 || e.durationMin > 180) throw new Error('运动时长应在 5–180 分钟之间')
}
let loadSeq = 0

export const useRecordsStore = defineStore('records', {
  state: () => ({
    doses: [] as DoseRecord[],
    meals: [] as MealRecord[],
    bg: [] as BgReading[],
    exercises: [] as ExerciseRecord[],
    lastNow: 0 as EpochMs,
  }),
  getters: {
    history: (s): { doses: DoseEvent[]; meals: MealEvent[]; exercises: ExerciseEvent[] } => ({
      doses: s.doses.map(d => ({ time: d.time, insulinId: d.insulinId, units: d.units })),
      meals: s.meals.map(m => ({ time: m.time, carbs: m.totalCarbs, absorptionMin: m.absorptionMin, forLow: m.forLow })),
      exercises: s.exercises.map(e => ({ time: e.time, kind: e.kind, durationMin: e.durationMin })),
    }),
  },
  actions: {
    async loadRecent(now: EpochMs) {
      const repo = useRepository()
      const seq = ++loadSeq
      const from = now - RECENT_MS, to = now + LOAD_AHEAD
      const [doses, meals, bg, exercises] = await Promise.all([
        repo.listDoses(from, to), repo.listMeals(from, to), repo.listBg(from, to), repo.listExercises(from, to),
      ])
      if (seq !== loadSeq) return // 已有更新的读取，丢弃旧结果
      this.doses = doses.sort((a, b) => a.time - b.time)
      this.meals = meals.sort((a, b) => a.time - b.time)
      this.bg = bg.sort((a, b) => a.time - b.time)
      this.exercises = exercises.sort((a, b) => a.time - b.time)
      this.lastNow = now
    },
    /** 刚提交的记录先放进本地状态（按 id 去重、按时间排序）；随后的 loadRecent 会整体替换 */
    remember(r: { dose?: DoseRecord; meal?: MealRecord; bg?: BgReading; exercise?: ExerciseRecord }) {
      const put = <T extends { id: string; time: EpochMs }>(xs: T[], x: T | undefined): T[] =>
        x ? [...xs.filter(o => o.id !== x.id), plain(x)].sort((a, b) => a.time - b.time) : xs
      this.doses = put(this.doses, r.dose)
      this.meals = put(this.meals, r.meal)
      this.bg = put(this.bg, r.bg)
      this.exercises = put(this.exercises, r.exercise)
    },
    /** 去掉本地状态里的一条记录（删除后、刷新前） */
    forget(id: string) {
      this.doses = this.doses.filter(o => o.id !== id)
      this.meals = this.meals.filter(o => o.id !== id)
      this.bg = this.bg.filter(o => o.id !== id)
      this.exercises = this.exercises.filter(o => o.id !== id)
    },
    /** 保存或删除之后刷新；刷新失败不抛错：记录已经存下，报错会让人再点一次、多记一条 */
    async refresh(now: EpochMs) {
      try { await this.loadRecent(now) } catch { /* 刷新失败不影响已保存的记录 */ }
    },
    async addDose(d: Omit<DoseRecord, 'id'>, now: EpochMs) {
      assertNotFuture(d.time, now); assertFinite(d.units); assertDose(d.units)
      const dose: DoseRecord = { ...plain(d), id: newId() }
      await useRepository().saveDose(dose)
      this.remember({ dose }); await this.refresh(now)
    },
    async updateDose(d: DoseRecord, now: EpochMs) {
      assertNotFuture(d.time, now); assertFinite(d.units); assertDose(d.units)
      await useRepository().saveDose(plain(d))
      this.remember({ dose: d }); await this.refresh(now)
    },
    async deleteDose(id: string) {
      await useRepository().deleteDose(id)
      this.forget(id); await this.refresh(Date.now())
    },
    async addMeal(m: Omit<MealRecord, 'id'>, now: EpochMs) {
      assertMeal(m, now)
      const meal: MealRecord = { ...plain(m), id: newId() }
      await useRepository().saveMeal(meal)
      this.remember({ meal }); await this.refresh(now)
    },
    async updateMeal(m: MealRecord, now: EpochMs) {
      assertMeal(m, now)
      await useRepository().saveMeal(plain(m))
      this.remember({ meal: m }); await this.refresh(now)
    },
    async deleteMeal(id: string) {
      await useRepository().deleteMeal(id)
      this.forget(id); await this.refresh(Date.now())
    },
    async addExercise(e: Omit<ExerciseRecord, 'id'>, now: EpochMs) {
      assertExercise(e, now)
      const exercise: ExerciseRecord = { ...plain(e), id: newId() }
      await useRepository().saveExercise(exercise)
      this.remember({ exercise }); await this.refresh(now)
    },
    async updateExercise(e: ExerciseRecord, now: EpochMs) {
      assertExercise(e, now)
      await useRepository().saveExercise(plain(e))
      this.remember({ exercise: e }); await this.refresh(now)
    },
    async deleteExercise(id: string) {
      await useRepository().deleteExercise(id)
      this.forget(id); await this.refresh(Date.now())
    },
    async addBg(b: Omit<BgReading, 'id'>, now: EpochMs) {
      assertBg(b, now)
      const bg: BgReading = { ...plain(b), id: newId() }
      await useRepository().saveBg(bg)
      this.remember({ bg }); await this.refresh(now)
    },
    /** 时间控件只显示到分钟。同分钟同值沿用已记的实测和趋势，不同值需确认。 */
    async addUniqueBg(b: Omit<BgReading, 'id'>, now: EpochMs, allowDifferent = false) {
      assertNotFuture(b.time, now, 0)
      assertBg(b, now)
      const repo = useRepository()
      const start = Math.floor(b.time / 60_000) * 60_000
      const result = await repo.transaction(async () => {
        const minute = await repo.listBg(start, Math.min(start + 59_999, now))
        const existing = minute.find(row => row.value === b.value)
        if (existing) return { status: 'exists' as const, bg: existing }
        if (minute.length && !allowDifferent) return { status: 'conflict' as const, bg: minute[0]! }
        const bg = { ...plain(b), id: newId() }
        await repo.saveBg(bg)
        return { status: 'added' as const, bg }
      })
      if (result.status !== 'conflict') {
        if (result.bg.time >= now - RECENT_MS) this.remember({ bg: result.bg })
        await this.refresh(now)
      }
      return result
    },
    /**
     * 低血糖时记下吃了什么（带上 forLow 标记），同时记下当前血糖：两条在一个事务里保存（要么都存下、要么都不存），
     * 存下后先放进本地历史，再尽量刷新；刷新失败不抛错，避免重试时重复记一餐。
     */
    async logTreatment(meal: Omit<MealRecord, 'id'>, bg: Omit<BgReading, 'id'>, now: EpochMs) {
      assertMeal(meal, now)
      assertBg(bg, now)
      const m: MealRecord = { ...plain(meal), id: newId(), forLow: true }
      const b: BgReading = { ...plain(bg), id: newId() }
      const repo = useRepository()
      await repo.transaction(async () => {
        await repo.saveMeal(m)
        await repo.saveBg(b)
      })
      this.remember({ meal: m, bg: b })
      await this.refresh(now)
    },
    async updateBg(b: BgReading, now: EpochMs) {
      assertBg(b, now)
      await useRepository().saveBg(plain(b))
      this.remember({ bg: b }); await this.refresh(now)
    },
    async deleteBg(id: string) {
      await useRepository().deleteBg(id)
      this.forget(id); await this.refresh(Date.now())
    },
  },
})
