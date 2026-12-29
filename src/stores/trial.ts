import { defineStore } from 'pinia'
import { toRaw } from 'vue'
import type { DoseEvent, EpochMs, ExerciseKind, InsulinId } from '../engine/types'
import { bolusIob, durationMin } from '../engine/insulinCurve'
import { runTrial, type TrialContext, type TrialForm, type TrialResult } from '../engine/trial'
import { formatHHmm } from '../engine/time'
import { afternoonBasal } from '../engine/calibrate'
import { dawnLess } from '../engine/dawnTest'
import { habitDoseFor, paramsOf } from '../engine/params'
import { INSULINS } from '../engine/insulins'
import { mealFromItems, type PickedFood } from '../data/foods'
import { EXERCISE_LABEL } from '../ui/exerciseLabel'
import { newId, useRepository } from '../data/repo'
import type { BgReading, CalibRecord, DoseRecord, ExerciseRecord, MealRecord, TrialRecord } from '../data/schema'
import { candidateKey } from '../ui/candidate'
import { givesLess } from '../ui/dawn'
import { useProfileStore, validSource } from './profile'
import { useRecordsStore } from './records'
import { dawnReportFrom, readReviews } from './reviews'

export class OutdatedTrialError extends Error {}

const MIN = 60_000
const HOUR = 3_600_000
/** 血糖输入超过 15 分钟就过时，需要重新输入 */
export const BG_STALE_MS = 15 * MIN
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(toRaw(x))) as T

/** 已记录的运动里，计入预测的：结束不到 15 小时（含还没结束的） */
const EXERCISE_WINDOW_MS = 15 * HOUR
const exerciseEnd = (e: { time: EpochMs; durationMin: number }): EpochMs => e.time + e.durationMin * MIN


/** 历史里 role=bolus 的剂量（按当前胰岛素目录判断） */
function historyBolus(): DoseEvent[] {
  const cat = useProfileStore().catalog
  return useRecordsStore().history.doses.filter(d => cat[d.insulinId]?.role === 'bolus')
}

/** 短效预填：3 小时内打过短效或短效剩余 > 1 单位时为 0，否则按时段的习惯剂量 */
function bolusPrefill(now: EpochMs): number {
  const profile = useProfileStore()
  const p = profile.profile
  if (!p) return 0
  const bolus = historyBolus()
  if (bolus.some(d => d.time >= now - 3 * HOUR) || bolusIob(bolus, profile.catalog, now) > 1) return 0
  return habitDoseFor(now, p.bolusHabit)
}

/** 第几次读复盘的记录，和现在显示的是哪一次读的 */
let reviewSeq = 0, reviewShown = 0

export const useTrialStore = defineStore('trial', {
  state: () => ({
    now: Date.now() as EpochMs,
    form: { trend: 'flat', insulinId: 'aspart', units: 0, mealOffsetMin: 0, absorptionMin: 180 } as TrialForm,
    mealItems: [] as PickedFood[],
    confirming: false,
    /** meta.basalReminderDismissedOn：今天点了「还没打」时，预测按漏打计算 */
    basalDismissedOn: undefined as string | undefined,
    /** 专项校准的测试，看现在用的「早上会升」还对不对；从没读到过时为空 */
    calibTests: [] as CalibRecord[],
    /** 上次读到时，复盘里「早上会升」那张卡片是不是说要改小或停用；用的时候看 dawnTooMuch */
    reviewSaysLess: false,
    /** 当前血糖是什么时候填的（过时检查用） */
    bgEnteredAt: undefined as EpochMs | undefined,
    /** resetForm 预填的短效剂量；用户没改过时，历史加载后可重新预填 */
    prefilledUnits: 0,
    /** 按建议记录的碳水克数（记录时餐名写「按建议」） */
    suggestedCarbs: undefined as number | undefined,
  }),
  getters: {
    /** 选了的食物里份数大于 0 的；减到 0 的留在列表里，但按没吃算（不算碳水、不拖慢吸收、不写进记录） */
    eatenItems(s): PickedFood[] {
      return s.mealItems.filter(i => i.portions > 0)
    },
    /** 选了食物时，碳水和吸收时间由食物算出；否则用手填克数 */
    effectiveForm(s): TrialForm {
      const items = this.eatenItems
      if (items.length === 0) return s.form
      const m = mealFromItems(items.map(i => ({ ...i, food: toRaw(i.food) })))
      return { ...s.form, carbs: m.totalCarbs, absorptionMin: m.absorptionMin }
    },
    context(s): TrialContext | undefined {
      const profile = useProfileStore()
      const records = useRecordsStore()
      if (!profile.profile || !profile.params) return undefined
      return {
        now: s.now, params: paramsOf(profile.params), catalog: profile.catalog,
        targets: profile.targets, basalHabit: profile.profile.basalHabit,
        penStep: profile.profile.penStep, maxBolus: profile.profile.maxBolus, history: records.history, exerciseScale: profile.exerciseScale,
        ...(s.basalDismissedOn !== undefined ? { basalDismissedOn: s.basalDismissedOn } : {}),
      }
    },
    result(): TrialResult {
      const ctx = this.context
      if (!ctx) return { status: 'needBg' }
      return runTrial(this.effectiveForm, ctx)
    },
    /** 表单里计划的运动（开始时间 = 现在 + 偏移） */
    plannedExercise(s): { from: EpochMs; to: EpochMs; kind: ExerciseKind; durationMin: number } | undefined {
      const e = s.form.exercise
      if (!e || !Number.isFinite(e.durationMin)) return undefined
      const from = s.now + e.offsetMin * MIN
      return { from, to: from + e.durationMin * MIN, kind: e.kind, durationMin: e.durationMin }
    },
    /** 还没开始、正在进行或 3 小时内刚结束的已记录运动，按开始时间升序 */
    recentExercises(s): ExerciseRecord[] {
      return [...useRecordsStore().exercises]
        .filter(e => exerciseEnd(e) >= s.now - 3 * HOUR)
        .sort((a, b) => a.time - b.time)
    },
    /** 表单里的运动与某条已记录运动时间重叠（半开区间） */
    exerciseOverlap(): ExerciseRecord | undefined {
      const p = this.plannedExercise
      if (!p) return undefined
      return useRecordsStore().exercises.find(e => p.from < exerciseEnd(e) && e.time < p.to)
    },
    /** 已记录的、计入预测的运动：15 小时内结束或还没结束，按开始时间升序 */
    countedExercises(s): ExerciseRecord[] {
      return [...useRecordsStore().exercises]
        .filter(e => exerciseEnd(e) >= s.now - EXERCISE_WINDOW_MS)
        .sort((a, b) => a.time - b.time)
    },
    exerciseNames(): string[] {
      const p = this.plannedExercise
      return [
        ...(p ? [`这次${EXERCISE_LABEL[p.kind]} ${p.durationMin} 分钟`] : []),
        ...this.countedExercises.map(e => `${formatHHmm(e.time)} ${EXERCISE_LABEL[e.kind]} ${e.durationMin} 分钟`),
      ]
    },
    exerciseSpans(): { from: EpochMs; to: EpochMs; label: string }[] {
      const p = this.plannedExercise
      return [
        ...(p ? [{ from: p.from, to: p.to, label: EXERCISE_LABEL[p.kind] }] : []),
        ...this.countedExercises.map(e => ({ from: e.time, to: exerciseEnd(e), label: EXERCISE_LABEL[e.kind] })),
      ]
    },
    /** 交给 summarizePlan 的运动参数（单一来源）；recent = 15 小时内记过运动（含正在进行、还没开始的） */
    planExercise(): { names: string[]; recent: boolean } {
      return { names: this.exerciseNames, recent: this.countedExercises.length > 0 }
    },
    /** 刚按建议填了运动前补糖：选了运动、不打短效（空着按 0）、克数就是建议的克数（不是自己填的或选的食物） */
    snackApplied(s): boolean {
      return !!s.form.exercise && !(s.form.units > 0) && s.mealItems.length === 0
        && s.suggestedCarbs !== undefined && s.suggestedCarbs === s.form.carbs
    },
    /** 启用了「早上会升」，而最近的测试说明该改小或停用；处理之前一直是 true */
    dawnOutdated({ now, calibTests: tests }): boolean {
      const { profile, params } = useProfileStore()
      if (!profile || !params?.dawn) return false
      const habit = profile.basalHabit
      return dawnLess({ tests, now, habit, current: params.dawn, afternoon: afternoonBasal(tests, now, habit) }) !== undefined
    },
    /** 启用了「早上会升」，而复盘里那张卡片说该改小或停用 */
    dawnTooMuch(s): boolean {
      return !!useProfileStore().params?.dawn && s.reviewSaysLess
    },
    /** 当前短效剩余量（与是否填了血糖无关） */
    iobNow(s): number | undefined {
      const profile = useProfileStore()
      if (!profile.profile) return undefined
      return bolusIob(historyBolus(), profile.catalog, s.now)
    },
    /** 距最近一次（已发生的）短效多少小时；历史里没有短效时为 undefined */
    lastBolusHoursAgo(s): number | undefined {
      if (!useProfileStore().profile) return undefined
      const past = historyBolus().filter(d => d.time <= s.now)
      if (past.length === 0) return undefined
      return (s.now - Math.max(...past.map(d => d.time))) / HOUR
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
    /** 更新时间；血糖填了超过 15 分钟时清空整张表并返回 true（页面提示重新输入） */
    tick(now: EpochMs): boolean {
      this.now = now
      if (this.form.bg === undefined) return false
      if (this.bgEnteredAt === undefined) { this.bgEnteredAt = now; return false }
      if (now - this.bgEnteredAt <= BG_STALE_MS) return false
      this.resetForm(now)
      return true
    },
    setBg(bg: number | undefined, now: EpochMs) {
      this.form = { ...this.form, bg }
      this.bgEnteredAt = bg === undefined ? undefined : now
    },
    /**
     * 读取「还没打」标记和专项校准的测试，各读各的，一个失败不影响另一个。读取失败时留着上次读到的。
     * 从没读到过时，标记按没点过算（没记录的长效视为已打，偏向少打胰岛素），也不提醒「早上会升」要核对。
     */
    async loadMeta() {
      const repo = useRepository()
      await Promise.all([
        repo.getMeta().then(meta => { this.basalDismissedOn = meta.basalReminderDismissedOn }, () => {}),
        repo.listCalibTests().then(tests => { this.calibTests = tests }, () => {}),
      ])
    },
    /**
     * 看复盘里「早上会升」那张卡片是不是说要改小或停用，和它用同一个判断。没启用时不读。
     * 要读全部试算，比较慢：不要等它，计划卡片先出来，提醒后到。读取失败时留着上次的；先开始的后读完，不盖掉更新的。
     */
    async loadReviews(now: EpochMs) {
      if (!useProfileStore().params?.dawn) return
      const seq = ++reviewSeq
      try {
        const [data, versions] = await Promise.all([readReviews(now), useRepository().listParamVersions()])
        if (seq < reviewShown) return
        const report = dawnReportFrom(data, versions, now)
        this.reviewSaysLess = !!report && givesLess(report.advice)
        reviewShown = seq
      } catch { /* 留着上次的 */ }
    },
    resetForm(now: EpochMs) {
      const profile = useProfileStore()
      this.now = now
      this.mealItems = []
      this.bgEnteredAt = undefined
      this.suggestedCarbs = undefined
      const p = profile.profile
      this.prefilledUnits = bolusPrefill(now)
      this.form = {
        trend: 'flat', insulinId: p?.bolusInsulinId ?? 'aspart',
        units: this.prefilledUnits,
        mealOffsetMin: p && INSULINS[p.bolusInsulinId].family === 'regular' ? 30 : 0, absorptionMin: 180,
      }
    },
    /** 历史加载完后重新预填短效剂量；只改用户还没动过的剂量 */
    refreshPrefill(now: EpochMs) {
      const p = useProfileStore().profile
      if (!p || this.form.insulinId !== p.bolusInsulinId || this.form.units !== this.prefilledUnits) return
      this.prefilledUnits = bolusPrefill(now)
      this.form = { ...this.form, units: this.prefilledUnits }
    },
    /**
     * 按建议的克数记一餐（没选食物时吸收 180 分钟；调整已选食物的克数时沿用原吸收时间）。
     * 运动前补糖按"现在吃快糖"算的，传入它的吸收时间和吃饭时间 0，重算出的卡片才与建议一致。
     */
    applySuggestedCarbs(carbs: number, absorptionMin = 180, mealOffsetMin?: TrialForm['mealOffsetMin']) {
      this.mealItems = []
      this.form = { ...this.form, carbs, absorptionMin, ...(mealOffsetMin !== undefined ? { mealOffsetMin } : {}) }
      this.suggestedCarbs = carbs
    },
    /** 选择 / 取消计划运动；时长只存 5–180 的有限数（非法值沿用之前的时长，没有则 30） */
    setExercise(ex: TrialForm['exercise'] | undefined) {
      if (!ex) {
        const { exercise: _e, ...rest } = this.form
        this.form = rest
        return
      }
      const prev = this.form.exercise?.durationMin
      const raw = Number.isFinite(ex.durationMin) ? ex.durationMin : (prev !== undefined && Number.isFinite(prev) ? prev : 30)
      this.form = { ...this.form, exercise: { kind: ex.kind, offsetMin: ex.offsetMin, durationMin: Math.min(180, Math.max(5, raw)) } }
    },
    /** 删除已记录的运动；records 重新加载后预测随之重算 */
    async deleteExercise(id: string) {
      await useRecordsStore().deleteExercise(id)
    },
    setUnits(units: number) {
      this.form = { ...this.form, units }
    },
    setInsulin(id: InsulinId) {
      const p = useProfileStore().profile
      const offset = INSULINS[id].family === 'regular' ? 30 : 0
      if (INSULINS[id].role === 'basal') {
        this.mealItems = []
        const { carbs: _c, ...rest } = this.form
        this.form = { ...rest, insulinId: id, mealOffsetMin: 0, units: p ? p.basalHabit.unitsPerDose : 0 }
      } else {
        this.form = { ...this.form, insulinId: id, mealOffsetMin: offset, units: p ? bolusPrefill(this.now) : 0 }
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
          ...(eff.exercise ? { exercise: { kind: eff.exercise.kind, durationMin: eff.exercise.durationMin, offsetMin: eff.exercise.offsetMin } } : {}),
        }
        const p = profile.profile
        const ctx = this.context!
        const contextKey = candidateKey(p)
        const trialId = newId()
        const trial: TrialRecord = {
          id: trialId, createdAt: now, form, paramVersionId: profile.params.id, targets: plain(profile.targets),
          prediction: plain(result.prediction.points),
          context: {
            durationMin: durationMin(ctx.catalog[form.insulinId].model), iob: result.iob,
            curveOverrides: plain(p.curveOverrides), basalHabit: plain(p.basalHabit), exerciseScale: profile.exerciseScale,
            basalDismissedOn: ctx.basalDismissedOn, contextKey,
            // 原预测包含的前餐和运动，之后修改历史也不能消除它们对原预测的影响。
            priorMeal: ctx.history.meals.some(m => m.carbs > 0 && m.time + m.absorptionMin * MIN > now),
            recentExercise: this.countedExercises.length > 0,
          },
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
          const fromItems = this.eatenItems.length > 0
            ? mealFromItems(this.eatenItems.map(i => ({ ...i, food: toRaw(i.food) }))) : undefined
          meal = {
            id: newId(), time: now + form.mealOffsetMin * MIN,
            items: fromItems
              ? fromItems.items
              : [{ name: this.suggestedCarbs === carbs ? '按建议' : '手动输入', portions: 1, carbs }],
            totalCarbs: fromItems ? fromItems.totalCarbs : carbs,
            absorptionMin: form.absorptionMin,
          }
          trial.mealId = meal.id
        }
        let exercise: ExerciseRecord | undefined
        if (form.exercise) {
          exercise = {
            id: newId(), time: now + form.exercise.offsetMin * MIN, kind: form.exercise.kind,
            durationMin: form.exercise.durationMin, source: 'trial',
          }
          trial.exerciseId = exercise.id
        }
        // 血糖记在填的那一刻（最多早 15 分钟），不是点确认的时刻：曲线页拿它和动态血糖仪对比
        const bgAt = this.bgEnteredAt !== undefined && this.bgEnteredAt <= now ? this.bgEnteredAt : now
        const reading: BgReading = { id: trial.bgId as string, time: bgAt, value: bg, trend: form.trend, source: 'trial' }
        if (role === 'bolus' && (units > 0 || carbs > 0)) trial.review = { dueAt: now + p.reviewDelayMin * MIN }
        const repo = useRepository()
        await repo.transaction(async () => {
          const stored = await repo.getProfile()
          const version = await repo.getParamVersion(trial.paramVersionId)
          if (!stored || stored.currentParamVersionId !== trial.paramVersionId || candidateKey(stored) !== contextKey
            || version?.icr !== ctx.params.icr || version.isf !== ctx.params.isf
            || version.icrBreakfast !== ctx.params.icrBreakfast
            || JSON.stringify(version.dawn) !== JSON.stringify(ctx.params.dawn)) {
            throw new OutdatedTrialError('设置已变化，请重新打开后再试算')
          }
          // 只在确认时用同一份输入多算一遍。候选结果只留预测点，不进入建议或表单。
          if (trial.review && p.candidate) {
            const c = stored.candidate
            if (c && c.id === p.candidate.id && c.createdAt < now && c.insulinId === form.insulinId
                && c.baseVersionId === trial.paramVersionId && c.contextKey === contextKey && await validSource(stored, c)) {
              // 候选不含早餐系数和早上会升，沿用原试算用的
              const params = { icr: c.icr, isf: c.isf, icrBreakfast: ctx.params.icrBreakfast, dawn: ctx.params.dawn }
              const shadow = runTrial(eff, { ...ctx, params })
              if (shadow.status === 'ok') trial.shadow = { candidateId: c.id, prediction: shadow.prediction.points }
            }
          }
          if (dose) await repo.saveDose(plain(dose))
          if (meal) await repo.saveMeal(plain(meal))
          if (exercise) await repo.saveExercise(plain(exercise))
          await repo.saveBg(plain(reading))
          await repo.saveTrial(plain(trial))
        })
        // 已提交：先把这次的记录放进本地历史（重新读取失败时预填和短效剩余也不会漏掉这一针），
        // 再重置表单，防止再次点击重复记录
        records.remember({ dose, meal, bg: reading, exercise })
        this.resetForm(now)
        try { await records.loadRecent(now) } catch { /* 刷新失败不影响已保存的记录 */ }
        return trialId
      } finally {
        this.confirming = false
      }
    },
  },
})
