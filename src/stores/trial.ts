import { defineStore } from 'pinia'
import { toRaw } from 'vue'
import type { EpochMs, InsulinId } from '../engine/types'
import { bolusIob } from '../engine/insulinCurve'
import { runTrial, type TrialContext, type TrialForm, type TrialResult } from '../engine/trial'
import { habitDoseFor } from '../engine/params'
import { INSULINS } from '../engine/insulins'
import { mealFromItems } from '../data/foods'
import { newId, useRepository } from '../data/repo'
import type { BgReading, DoseRecord, Food, MealRecord, TrialRecord } from '../data/schema'
import { useProfileStore } from './profile'
import { useRecordsStore } from './records'

const MIN = 60_000
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(toRaw(x))) as T

export interface MealItemInput { food: Food; portions: number }

export const useTrialStore = defineStore('trial', {
  state: () => ({
    now: Date.now() as EpochMs,
    form: { trend: 'flat', insulinId: 'aspart', units: 0, mealOffsetMin: 0, absorptionMin: 180 } as TrialForm,
    mealItems: [] as MealItemInput[],
    confirming: false,
    /** meta.basalReminderDismissedOn：今天点了「还没打」时，预测按漏打计算 */
    basalDismissedOn: undefined as string | undefined,
  }),
  getters: {
    /** 选了食物时，碳水和吸收时间由食物算出；否则用手填克数 */
    effectiveForm(s): TrialForm {
      if (s.mealItems.length === 0) return s.form
      const m = mealFromItems(s.mealItems.map(i => ({ food: toRaw(i.food), portions: i.portions })))
      return { ...s.form, carbs: m.totalCarbs, absorptionMin: m.absorptionMin }
    },
    context(s): TrialContext | undefined {
      const profile = useProfileStore()
      const records = useRecordsStore()
      if (!profile.profile || !profile.params) return undefined
      return {
        now: s.now, params: { icr: profile.params.icr, isf: profile.params.isf }, catalog: profile.catalog,
        targets: profile.targets, basalHabit: profile.profile.basalHabit,
        penStep: profile.profile.penStep, maxBolus: profile.profile.maxBolus, history: records.history,
        ...(s.basalDismissedOn !== undefined ? { basalDismissedOn: s.basalDismissedOn } : {}),
      }
    },
    result(): TrialResult {
      const ctx = this.context
      if (!ctx) return { status: 'needBg' }
      return runTrial(this.effectiveForm, ctx)
    },
    /** 当前短效剩余量（与是否填了血糖无关） */
    iobNow(s): number | undefined {
      const profile = useProfileStore()
      if (!profile.profile) return undefined
      const cat = profile.catalog
      const doses = useRecordsStore().history.doses.filter(d => cat[d.insulinId]?.role === 'bolus')
      return bolusIob(doses, cat, s.now)
    },
    /** 不含计划这一针的胰岛素作用曲线（用来和含计划的曲线做差，画虚线） */
    insulinSeriesWithoutPlan(): { t: EpochMs; basalUph: number; bolusUph: number }[] | undefined {
      const ctx = this.context
      if (!ctx || this.result.status !== 'ok') return undefined
      const r = runTrial({ ...this.effectiveForm, units: 0 }, ctx)
      return r.status === 'ok' ? r.insulinSeries : undefined
    },
  },
  actions: {
    tick(now: EpochMs) { this.now = now },
    /** 读取「还没打」标记；读取失败时按未标记处理（未记录的长效视为已打，偏向少打胰岛素） */
    async loadMeta() {
      try {
        this.basalDismissedOn = (await useRepository().getMeta()).basalReminderDismissedOn
      } catch {
        this.basalDismissedOn = undefined
      }
    },
    resetForm(now: EpochMs) {
      const profile = useProfileStore()
      this.now = now
      this.mealItems = []
      const p = profile.profile
      this.form = {
        trend: 'flat', insulinId: p?.bolusInsulinId ?? 'aspart',
        units: p ? habitDoseFor(now, p.bolusHabit) : 0,
        mealOffsetMin: p && INSULINS[p.bolusInsulinId].family === 'regular' ? 30 : 0, absorptionMin: 180,
      }
    },
    setInsulin(id: InsulinId) {
      const p = useProfileStore().profile
      const offset = INSULINS[id].family === 'regular' ? 30 : 0
      if (INSULINS[id].role === 'basal') {
        this.mealItems = []
        const { carbs: _c, ...rest } = this.form
        this.form = { ...rest, insulinId: id, mealOffsetMin: 0, units: p ? p.basalHabit.unitsPerDose : 0 }
      } else {
        this.form = { ...this.form, insulinId: id, mealOffsetMin: offset, units: p ? habitDoseFor(this.now, p.bolusHabit) : 0 }
      }
    },
    async confirm(now: EpochMs): Promise<string | undefined> {
      if (this.confirming) return undefined
      this.confirming = true // 必须在任何 await 之前同步置位
      try {
        this.now = now
        const result = this.result
        const profile = useProfileStore()
        const records = useRecordsStore()
        if (result.status !== 'ok' || !profile.profile || !profile.params) return undefined
        const eff = plain(this.effectiveForm)
        const role = profile.catalog[eff.insulinId].role
        const bg = eff.bg as number
        const units = Number.isFinite(eff.units) ? eff.units : 0
        const carbs = role === 'bolus' && eff.carbs !== undefined && Number.isFinite(eff.carbs) ? eff.carbs : 0
        const form: TrialForm = {
          bg, trend: eff.trend, insulinId: eff.insulinId, units, mealOffsetMin: eff.mealOffsetMin,
          absorptionMin: Number.isFinite(eff.absorptionMin) && eff.absorptionMin > 0 ? eff.absorptionMin : 180,
          ...(carbs > 0 ? { carbs } : {}),
        }
        const trialId = newId()
        const trial: TrialRecord = {
          id: trialId, createdAt: now, form, paramVersionId: profile.params.id, targets: plain(profile.targets),
          prediction: plain(result.prediction.points),
          warnings: result.warnings.map(w => w.code), bgId: newId(),
        }
        if (result.carbAdvice) trial.carbAdvice = plain(result.carbAdvice)
        if (result.doseAdvice) trial.doseAdvice = plain(result.doseAdvice)
        let dose: DoseRecord | undefined
        if (units > 0) {
          dose = { id: newId(), time: now, insulinId: form.insulinId, units, role, source: 'trial' }
          trial.doseId = dose.id
        }
        let meal: MealRecord | undefined
        if (carbs > 0) {
          const fromItems = this.mealItems.length > 0
            ? mealFromItems(this.mealItems.map(i => ({ food: toRaw(i.food), portions: i.portions }))) : undefined
          meal = {
            id: newId(), time: now + form.mealOffsetMin * MIN,
            items: fromItems ? fromItems.items : [{ name: '手动输入', portions: 1, carbs }],
            totalCarbs: fromItems ? fromItems.totalCarbs : carbs,
            absorptionMin: form.absorptionMin,
          }
          trial.mealId = meal.id
        }
        const reading: BgReading = { id: trial.bgId as string, time: now, value: bg, trend: form.trend, source: 'trial' }
        if (role === 'bolus') trial.review = { dueAt: now + profile.profile.reviewDelayMin * MIN }
        const repo = useRepository()
        await repo.transaction(async () => {
          if (dose) await repo.saveDose(plain(dose))
          if (meal) await repo.saveMeal(plain(meal))
          await repo.saveBg(plain(reading))
          await repo.saveTrial(plain(trial))
        })
        // 已提交：先重置表单，防止再次点击重复记录
        this.resetForm(now)
        try { await records.loadRecent(now) } catch { /* 刷新失败不影响已保存的记录 */ }
        return trialId
      } finally {
        this.confirming = false
      }
    },
  },
})
