import { defineStore } from 'pinia'
import type { DoseEvent, EpochMs, ExerciseEvent, MealEvent } from '../engine/types'
import { newId, useRepository } from '../data/repo'
import { validateInputs } from '../engine/safety'
import type { BgReading, DoseRecord, ExerciseRecord, MealRecord } from '../data/schema'

const HOUR = 3600_000
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const FUTURE_TOLERANCE = 5 * 60_000
// 已确认的、计划在未来 15/30 分钟吃的餐也要出现在下一次试算的历史里
const LOAD_AHEAD = 60 * 60_000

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
  assertFinite(m.totalCarbs, m.absorptionMin, ...m.items.flatMap(i => [i.portions, i.carbs]))
  if (m.items.some(i => i.portions < 0 || i.carbs < 0)) throw new Error('数值无效')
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
      meals: s.meals.map(m => ({ time: m.time, carbs: m.totalCarbs, absorptionMin: m.absorptionMin })),
      exercises: s.exercises.map(e => ({ time: e.time, kind: e.kind, durationMin: e.durationMin })),
    }),
  },
  actions: {
    async loadRecent(now: EpochMs) {
      const repo = useRepository()
      const seq = ++loadSeq
      const from = now - 72 * HOUR, to = now + LOAD_AHEAD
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
    async addDose(d: Omit<DoseRecord, 'id'>, now: EpochMs) {
      assertNotFuture(d.time, now); assertFinite(d.units); assertDose(d.units)
      await useRepository().saveDose({ ...plain(d), id: newId() })
      await this.loadRecent(now)
    },
    async updateDose(d: DoseRecord, now: EpochMs) {
      assertNotFuture(d.time, now); assertFinite(d.units); assertDose(d.units)
      await useRepository().saveDose(plain(d))
      await this.loadRecent(now)
    },
    async deleteDose(id: string) {
      await useRepository().deleteDose(id)
      await this.loadRecent(Date.now())
    },
    async addMeal(m: Omit<MealRecord, 'id'>, now: EpochMs) {
      assertMeal(m, now)
      await useRepository().saveMeal({ ...plain(m), id: newId() })
      await this.loadRecent(now)
    },
    async updateMeal(m: MealRecord, now: EpochMs) {
      assertMeal(m, now)
      await useRepository().saveMeal(plain(m))
      await this.loadRecent(now)
    },
    async deleteMeal(id: string) {
      await useRepository().deleteMeal(id)
      await this.loadRecent(Date.now())
    },
    async addExercise(e: Omit<ExerciseRecord, 'id'>, now: EpochMs) {
      assertExercise(e, now)
      await useRepository().saveExercise({ ...plain(e), id: newId() })
      await this.loadRecent(now)
    },
    async updateExercise(e: ExerciseRecord, now: EpochMs) {
      assertExercise(e, now)
      await useRepository().saveExercise(plain(e))
      await this.loadRecent(now)
    },
    async deleteExercise(id: string) {
      await useRepository().deleteExercise(id)
      await this.loadRecent(Date.now())
    },
    async addBg(b: Omit<BgReading, 'id'>, now: EpochMs) {
      assertBg(b, now)
      await useRepository().saveBg({ ...plain(b), id: newId() })
      await this.loadRecent(now)
    },
    /**
     * 低血糖时记下吃了什么，同时记下当前血糖：两条在一个事务里保存（要么都存下、要么都不存），
     * 存下后先放进本地历史，再尽量刷新；刷新失败不抛错，避免重试时重复记一餐。
     */
    async logTreatment(meal: Omit<MealRecord, 'id'>, bg: Omit<BgReading, 'id'>, now: EpochMs) {
      assertMeal(meal, now)
      assertBg(bg, now)
      const m: MealRecord = { ...plain(meal), id: newId() }
      const b: BgReading = { ...plain(bg), id: newId() }
      const repo = useRepository()
      await repo.transaction(async () => {
        await repo.saveMeal(m)
        await repo.saveBg(b)
      })
      this.remember({ meal: m, bg: b })
      try { await this.loadRecent(now) } catch { /* 刷新失败不影响已保存的记录 */ }
    },
    async updateBg(b: BgReading, now: EpochMs) {
      assertBg(b, now)
      await useRepository().saveBg(plain(b))
      await this.loadRecent(now)
    },
    async deleteBg(id: string) {
      await useRepository().deleteBg(id)
      await this.loadRecent(Date.now())
    },
  },
})
