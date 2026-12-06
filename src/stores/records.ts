import { defineStore } from 'pinia'
import type { DoseEvent, EpochMs, MealEvent } from '../engine/types'
import { useRepository } from '../data/repo'
import type { BgReading, DoseRecord, MealRecord } from '../data/schema'

const HOUR = 3600_000
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const FUTURE_TOLERANCE = 5 * 60_000
// 已确认的、计划在未来 15/30 分钟吃的餐也要出现在下一次试算的历史里
const LOAD_AHEAD = 60 * 60_000

function assertNotFuture(time: EpochMs, now: EpochMs) {
  if (!(time <= now + FUTURE_TOLERANCE)) throw new Error('时间不能晚于现在')
}

export const useRecordsStore = defineStore('records', {
  state: () => ({
    doses: [] as DoseRecord[],
    meals: [] as MealRecord[],
    bg: [] as BgReading[],
    lastNow: 0 as EpochMs,
  }),
  getters: {
    history: (s): { doses: DoseEvent[]; meals: MealEvent[] } => ({
      doses: s.doses.map(d => ({ time: d.time, insulinId: d.insulinId, units: d.units })),
      meals: s.meals.map(m => ({ time: m.time, carbs: m.totalCarbs, absorptionMin: m.absorptionMin })),
    }),
  },
  actions: {
    async loadRecent(now: EpochMs) {
      const repo = useRepository()
      const from = now - 72 * HOUR, to = now + LOAD_AHEAD
      const [doses, meals, bg] = await Promise.all([repo.listDoses(from, to), repo.listMeals(from, to), repo.listBg(from, to)])
      this.doses = doses.sort((a, b) => a.time - b.time)
      this.meals = meals.sort((a, b) => a.time - b.time)
      this.bg = bg.sort((a, b) => a.time - b.time)
      this.lastNow = now
    },
    async addDose(d: Omit<DoseRecord, 'id'>, now: EpochMs) {
      assertNotFuture(d.time, now)
      await useRepository().saveDose({ ...plain(d), id: crypto.randomUUID() })
      await this.loadRecent(now)
    },
    async updateDose(d: DoseRecord, now: EpochMs) {
      assertNotFuture(d.time, now)
      await useRepository().saveDose(plain(d))
      await this.loadRecent(now)
    },
    async deleteDose(id: string) {
      await useRepository().deleteDose(id)
      await this.loadRecent(this.lastNow || Date.now())
    },
    async addMeal(m: Omit<MealRecord, 'id'>, now: EpochMs) {
      assertNotFuture(m.time, now)
      await useRepository().saveMeal({ ...plain(m), id: crypto.randomUUID() })
      await this.loadRecent(now)
    },
    async updateMeal(m: MealRecord, now: EpochMs) {
      assertNotFuture(m.time, now)
      await useRepository().saveMeal(plain(m))
      await this.loadRecent(now)
    },
    async deleteMeal(id: string) {
      await useRepository().deleteMeal(id)
      await this.loadRecent(this.lastNow || Date.now())
    },
    async addBg(b: Omit<BgReading, 'id'>, now: EpochMs) {
      assertNotFuture(b.time, now)
      await useRepository().saveBg({ ...plain(b), id: crypto.randomUUID() })
      await this.loadRecent(now)
    },
    async updateBg(b: BgReading, now: EpochMs) {
      assertNotFuture(b.time, now)
      await useRepository().saveBg(plain(b))
      await this.loadRecent(now)
    },
    async deleteBg(id: string) {
      await useRepository().deleteBg(id)
      await this.loadRecent(this.lastNow || Date.now())
    },
  },
})
