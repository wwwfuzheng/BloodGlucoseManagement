import { defineStore } from 'pinia'
import type { DoseEvent, EpochMs, MealEvent, Trend } from '../engine/types'
import {
  bgBlock, CALIB, calibrate, cautiousParams, interference, startBlocks, testDurationMin, unitOptions,
  type CalibBlock, type CalibKind, type CalibResult,
} from '../engine/calibrate'
import { basalDeviationEffect, basalReminderDue, withAssumedBasal } from '../engine/basal'
import { checkParams } from '../engine/bounds'
import { INSULINS } from '../engine/insulins'
import { validateInputs } from '../engine/safety'
import { localDateKey } from '../engine/time'
import { newId, useRepository } from '../data/repo'
import type { BgReading, CalibRecord, DoseRecord, MealRecord, ParamVersion } from '../data/schema'
import { useProfileStore } from './profile'
import { useRecordsStore } from './records'
import { BG_STALE_MS } from './trial'

const MIN = 60_000
const HOUR = 60 * MIN
/** 长效和按习惯打相比，测试这几个小时里差到这么多就不测（与试算页的长效提醒同一条线） */
const BASAL_OFF_MMOL = 1.0
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

export interface CalibStart { kind: CalibKind; bg: number; trend: Trend; bgAt: EpochMs; units?: number; carbs?: number }
export interface CalibFinish { endBg?: number; minBg?: number; maxBg?: number; interfered?: boolean }
/** 这次为什么不算数：记录里多了针、饭、运动；自己的记录被删或挪了时间；使用者说有干扰 */
export type CalibCause = 'dose' | 'meal' | 'exercise' | 'record' | 'user'

function assertBg(...xs: (number | undefined)[]) {
  for (const x of xs) {
    if (x === undefined || !Number.isFinite(x) || validateInputs({ bg: x }).length > 0) throw new Error('血糖应在 1.1–33.3 之间')
  }
}

export const useCalibrateStore = defineStore('calibrate', {
  state: () => ({
    tests: [] as CalibRecord[],
    versions: [] as ParamVersion[],
    basalDismissedOn: undefined as string | undefined,
    busy: false,
  }),
  getters: {
    running: (s): CalibRecord | undefined => s.tests.filter(t => t.status === 'running').pop(),
    /** 现在不能开始这一步的原因（不看血糖） */
    blocks(s): (kind: CalibKind, now: EpochMs) => CalibBlock[] {
      return (kind, now) => {
        const profile = useProfileStore(), records = useRecordsStore()
        const p = profile.profile
        if (!p) return []
        const catalog = profile.catalog
        const basal = records.history.doses.filter(d => catalog[d.insulinId]?.role === 'basal')
        const missed = s.basalDismissedOn === localDateKey(now) && basalReminderDue(p.basalHabit, basal, now) !== null
        const to = now + testDurationMin(kind, catalog[p.bolusInsulinId].model) * MIN
        const drift = (doses: DoseEvent[]) =>
          basalDeviationEffect(doses, p.basalHabit, catalog, profile.params?.isf ?? 0, now, to)
        const off = drift(withAssumedBasal(basal, p.basalHabit, now, s.basalDismissedOn)) - drift(withAssumedBasal([], p.basalHabit, now))
        return startBlocks({
          kind, now, insulinId: p.bolusInsulinId, catalog, ...records.history, bg: records.bg, tests: s.tests,
          hypo: profile.targets.hypo, basalOff: missed || Math.abs(off) >= BASAL_OFF_MMOL,
        })
      }
    },
    /** 这次可以选的剂量；空数组 = 不适合测 */
    options(s): (kind: 'meal' | 'correction', bg: number, carbs: number | undefined, now: EpochMs) => number[] {
      return (kind, bg, carbs, now) => {
        const profile = useProfileStore(), records = useRecordsStore()
        const p = profile.profile
        if (!p || !profile.params) return []
        const catalog = profile.catalog, h = records.history
        const basal = withAssumedBasal(
          h.doses.filter(d => catalog[d.insulinId]?.role === 'basal'), p.basalHabit, now, s.basalDismissedOn)
        const current = { icr: profile.params.icr, isf: profile.params.isf }
        const safeLow = profile.targets.safeLow
        const meal: MealEvent | undefined = kind === 'meal'
          ? { time: now + mealDelayMin() * MIN, carbs: carbs ?? 0, absorptionMin: CALIB.mealAbsorptionMin } : undefined
        return unitOptions({
          kind, insulinId: p.bolusInsulinId, penStep: p.penStep, maxBolus: p.maxBolus, safeLow, meal,
          base: {
            now, bg, trend: 'flat', catalog, doses: h.doses.filter(d => catalog[d.insulinId]?.role === 'bolus'), meals: h.meals,
            params: cautiousParams({ tests: s.tests, now, insulinId: p.bolusInsulinId, current, safeLow }),
            basal: { habit: p.basalHabit, doses: basal },
            exercise: { events: h.exercises, scale: profile.exerciseScale },
          },
        })
      }
    },
    result(s): (now: EpochMs) => CalibResult | undefined {
      return now => {
        const profile = useProfileStore()
        if (!profile.profile || !profile.params) return undefined
        return calibrate({
          tests: s.tests, now, insulinId: profile.profile.bolusInsulinId, versions: s.versions,
          current: { icr: profile.params.icr, isf: profile.params.isf },
        })
      }
    },
  },
  actions: {
    async load(now: EpochMs) {
      const repo = useRepository()
      const [tests, versions, meta] = await Promise.all([
        repo.listCalibTests(), repo.listParamVersions(), repo.getMeta(), useRecordsStore().loadRecent(now),
      ])
      this.tests = tests
      this.versions = versions
      this.basalDismissedOn = meta.basalReminderDismissedOn
    },
    /** 同一时间只做一件事：连点两下时第二下直接报错，不会记两针 */
    async exclusive<T>(fn: () => Promise<T>): Promise<T> {
      if (this.busy) throw new Error('正在保存，请稍等')
      this.busy = true // 必须在任何 await 之前同步置位
      try { return await fn() } finally { this.busy = false }
    },
    replace(t: CalibRecord) {
      this.tests = [...this.tests.filter(o => o.id !== t.id), t].sort((a, b) => a.startedAt - b.startedAt)
    },
    /** 开始一次测试：血糖、打的针、吃的饭和测试本身在一个事务里记下 */
    async start(i: CalibStart, now: EpochMs) {
      await this.exclusive(async () => {
        const profile = useProfileStore(), records = useRecordsStore()
        const p = profile.profile
        if (!p || !profile.params) throw new Error('尚未完成设置')
        await this.load(now) // 页面开着的时候可能在别处又记了东西
        if (this.running) throw new Error('已经有一个测试在进行')
        if (this.blocks(i.kind, now).length > 0) throw new Error('现在还不能开始，请看页面上的原因')
        assertBg(i.bg)
        if (now - i.bgAt > BG_STALE_MS) throw new Error('血糖填了超过 15 分钟，请重新填')
        if (bgBlock(i.kind, i.bg, i.trend, profile.targets)) throw new Error('现在的血糖不适合开始')
        const test: CalibRecord = {
          id: newId(), kind: i.kind, insulinId: p.bolusInsulinId, startedAt: now, startBg: i.bg, status: 'running',
          dueAt: now + testDurationMin(i.kind, profile.catalog[p.bolusInsulinId].model) * MIN,
        }
        const reading: BgReading = { id: newId(), time: Math.min(i.bgAt, now), value: i.bg, trend: i.trend, source: 'manual' }
        test.bgId = reading.id
        let dose: DoseRecord | undefined, meal: MealRecord | undefined
        if (i.kind !== 'basal') {
          if (i.kind === 'meal') {
            const carbs = i.carbs ?? NaN
            if (!(carbs >= CALIB.carbsMin && carbs <= CALIB.carbsMax)) throw new Error(`碳水应在 ${CALIB.carbsMin}–${CALIB.carbsMax} 克之间`)
            meal = {
              id: newId(), time: now + mealDelayMin() * MIN, items: [{ name: '定量餐', portions: 1, carbs }],
              totalCarbs: carbs, absorptionMin: CALIB.mealAbsorptionMin, note: '快速校准',
            }
            test.carbs = carbs
            test.mealId = meal.id
          }
          const units = this.options(i.kind, i.bg, i.carbs, now).find(u => Math.abs(u - (i.units ?? NaN)) < 1e-6)
          if (units === undefined) throw new Error('这个剂量不在可选范围里')
          dose = { id: newId(), time: now, insulinId: p.bolusInsulinId, units, role: 'bolus', source: 'manual', note: '快速校准' }
          test.units = units
          test.doseId = dose.id
        }
        const repo = useRepository()
        await repo.transaction(async () => {
          await repo.saveBg(reading)
          if (dose) await repo.saveDose(dose)
          if (meal) await repo.saveMeal(meal)
          await repo.saveCalibTest(test)
        })
        this.replace(test)
        records.remember({ bg: reading, dose, meal })
        await records.refresh(now)
      })
    },
    /** 到时间后填结果。期间记过别的针、饭、运动，或自己的记录被删被挪，这次作废 */
    async finish(i: CalibFinish, now: EpochMs): Promise<{ test: CalibRecord; cause: CalibCause | null }> {
      return this.exclusive(async () => {
        const t = this.running
        if (!t) throw new Error('没有进行中的测试')
        if (now < t.dueAt) throw new Error('还没到时间')
        const repo = useRepository()
        const next: CalibRecord = { ...plain(t), status: 'done', finishedAt: now }
        let reading: BgReading | undefined
        if (t.kind === 'basal') {
          assertBg(i.minBg, i.maxBg)
          next.minBg = Math.min(i.minBg as number, i.maxBg as number, t.startBg)
          next.maxBg = Math.max(i.minBg as number, i.maxBg as number, t.startBg)
        } else {
          assertBg(i.endBg)
          next.endBg = i.endBg
          reading = { id: newId(), time: t.dueAt, value: i.endBg as number, source: 'manual' }
        }
        const [doses, meals, exercises] = await Promise.all([
          repo.listDoses(t.startedAt, t.dueAt), repo.listMeals(t.startedAt, t.dueAt), repo.listExercises(t.startedAt - 3 * HOUR, t.dueAt),
        ])
        let cause: CalibCause | null = i.interfered ? 'user' : interference(t, {
          doses: doses.filter(d => d.id !== t.doseId),
          meals: meals.filter(m => m.id !== t.mealId).map(m => ({ time: m.time, carbs: m.totalCarbs, absorptionMin: m.absorptionMin })),
          exercises,
        }, useProfileStore().catalog)
        // 剂量、克数以记录页里现在的为准（记错了可以改）；删掉、换了胰岛素或挪了时间就没法算
        const near = (time: EpochMs, want: EpochMs) => Math.abs(time - want) <= CALIB.tailMin * MIN
        if (t.doseId !== undefined) {
          const own = doses.find(d => d.id === t.doseId)
          if (own && own.insulinId === t.insulinId && near(own.time, t.startedAt)) next.units = own.units
          else cause ??= 'record'
        }
        if (t.mealId !== undefined) {
          const own = meals.find(m => m.id === t.mealId)
          const delay = INSULINS[t.insulinId].family === 'regular' ? 30 : 0
          if (own && near(own.time, t.startedAt + delay * MIN)) next.carbs = own.totalCarbs
          else cause ??= 'record'
        }
        if (cause) { next.status = 'void'; next.voidReason = 'interfered' }
        await repo.transaction(async () => {
          if (reading) await repo.saveBg(reading)
          await repo.saveCalibTest(next)
        })
        this.replace(next)
        const records = useRecordsStore()
        records.remember({ bg: reading })
        await records.refresh(now)
        return { test: next, cause }
      })
    },
    /** 偏低中止或取消；已经记下的针、饭、血糖都是真的，不删 */
    async abort(reason: 'low' | 'cancelled', now: EpochMs) {
      await this.exclusive(async () => {
        const t = this.running
        if (!t) return
        const next: CalibRecord = { ...plain(t), status: 'void', voidReason: reason, finishedAt: now }
        await useRepository().saveCalibTest(next)
        this.replace(next)
      })
    },
    /** 重新开始：删掉之前的测试结果。24 小时内的偏低中止要留着，否则会绕过「低血糖后先歇一天」 */
    async restart(now: EpochMs) {
      await this.exclusive(async () => {
        const keep = (t: CalibRecord) => t.status === 'running'
          || (t.voidReason === 'low' && (t.finishedAt ?? t.startedAt) > now - CALIB.lowGapMin * MIN)
        await useRepository().deleteCalibTests(this.tests.filter(t => !keep(t)).map(t => t.id))
        this.tests = this.tests.filter(keep)
      })
    },
    /** 使用者确认后，把建议的系数存成新版本 */
    async save(now: EpochMs) {
      await this.exclusive(async () => {
        const next = this.result(now)?.proposal
        if (!next?.changed) throw new Error('没有要保存的改动')
        const err = checkParams(next.icr, next.isf)
        if (err) throw new Error(err)
        await useProfileStore().setParams(next.icr, next.isf, 'calibrated', now)
        this.versions = await useRepository().listParamVersions()
      })
    },
  },
})

/** 常规胰岛素 R 打完 30 分钟再吃，速效马上吃（与试算页的默认一致） */
function mealDelayMin(): number {
  const p = useProfileStore().profile
  return p && INSULINS[p.bolusInsulinId].family === 'regular' ? 30 : 0
}
