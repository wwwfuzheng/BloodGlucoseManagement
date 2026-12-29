import { defineStore } from 'pinia'
import type { DoseEvent, EpochMs, MealEvent, Trend } from '../engine/types'
import {
  bgBlock, CALIB, calibMealDelayMin, calibrate, cautiousParams, interference, startBlocks, testDurationMin, unitOptions,
  type CalibBlock, type CalibKind, type CalibResult,
} from '../engine/calibrate'
import { basalDeviationEffect, basalReminderDue, withAssumedBasal } from '../engine/basal'
import { checkParams } from '../engine/bounds'
import type { BreakfastAdvice } from '../engine/breakfastIcr'
import { paramsOf } from '../engine/params'
import { validateInputs } from '../engine/safety'
import { localDateKey } from '../engine/time'
import { newId, useRepository } from '../data/repo'
import type { BgReading, CalibRecord, Candidate, DoseRecord, MealRecord, ParamVersion } from '../data/schema'
import { breakfastChange } from '../ui/breakfast'
import { adoptionBlock, candidateKey, sourceTests, type Comparison } from '../ui/candidate'
import { compareCandidate } from '../ui/reviewInsights'
import { breakfastFrom, readReviewRows, readReviews } from './reviews'
import { useProfileStore, validSource, writeVersion } from './profile'
import { useRecordsStore } from './records'
import { BG_STALE_MS } from './trial'

const MIN = 60_000
const HOUR = 60 * MIN
/** 长效和按习惯打相比，测试这几个小时里差到这么多就不测（与试算页的长效提醒同一条线） */
const BASAL_OFF_MMOL = 1.0
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

export interface CalibStart { kind: CalibKind; bg: number; trend: Trend; bgAt: EpochMs; units?: number; carbs?: number }
export interface CalibFinish { endBg?: number; endBgId?: string; minBg?: number; maxBg?: number; interfered?: boolean }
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
          breakfastSet: profile.params?.icrBreakfast !== undefined,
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
        const current = paramsOf(profile.params)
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
          current: paramsOf(profile.params),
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
        if (p.candidate) throw new Error('已有候选系数在观察，请先处理候选')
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
        if (i.kind === 'meal' || i.kind === 'correction') {
          if (i.kind === 'meal') {
            const carbs = i.carbs ?? NaN
            if (!(carbs >= CALIB.carbsMin && carbs <= CALIB.carbsMax)) throw new Error(`碳水应在 ${CALIB.carbsMin}–${CALIB.carbsMax} 克之间`)
            meal = {
              id: newId(), time: now + mealDelayMin() * MIN, items: [{ name: '专项校准用餐', portions: 1, carbs }],
              totalCarbs: carbs, absorptionMin: CALIB.mealAbsorptionMin, note: '专项校准',
            }
            test.carbs = carbs
            test.mealId = meal.id
          }
          const units = this.options(i.kind, i.bg, i.carbs, now).find(u => Math.abs(u - (i.units ?? NaN)) < 1e-6)
          if (units === undefined) throw new Error('这个剂量不在可选范围里')
          dose = { id: newId(), time: now, insulinId: p.bolusInsulinId, units, role: 'bolus', source: 'manual', note: '专项校准' }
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
          if (own && near(own.time, t.startedAt + calibMealDelayMin(t.insulinId) * MIN)) next.carbs = own.totalCarbs
          else cause ??= 'record'
        }
        if (cause) { next.status = 'void'; next.voidReason = 'interfered' }
        await repo.transaction(async () => {
          const current = (await repo.listCalibTests()).find(item => item.id === t.id)
          if (current?.status !== 'running' || current.dueAt !== t.dueAt) throw new Error('测试已变化，请重新打开')
          if (next.endBg !== undefined && t.kind !== 'basal') {
            const minute = Math.floor(t.dueAt / MIN) * MIN
            const existing = await repo.listBg(minute, Math.min(now, minute + MIN - 1))
            reading = existing.find(b => b.value === next.endBg && (!i.endBgId || b.id === i.endBgId))
            if (i.endBgId && !reading) throw new Error('已记的血糖已变化，请重新核对')
            if (!i.endBgId && existing.length && (!reading || existing.length > 1)) {
              throw new Error('同一分钟已有其他读数，请先核对已有血糖')
            }
            if (!reading) {
              reading = { id: newId(), time: t.dueAt, value: next.endBg, source: 'manual' }
              await repo.saveBg(reading)
            }
            next.endBgId = reading.id
          }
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
        const repo = useRepository()
        const saved = await repo.transaction(async () => {
          const tests = await repo.listCalibTests()
          await repo.deleteCalibTests(tests.filter(t => !keep(t)).map(t => t.id))
          const p = await repo.getProfile()
          if (p?.candidate) {
            delete p.candidate
            await repo.saveProfile(p)
          }
          return { tests: tests.filter(keep), profile: p }
        })
        this.tests = saved.tests
        useProfileStore().profile = saved.profile
      })
    },
    /** 只保存候选，试算的生效参数不动。 */
    async observe(now: EpochMs) {
      await this.exclusive(async () => {
        const profile = useProfileStore()
        const p = profile.profile, next = this.result(now)?.proposal
        if (!next?.changed || !p || this.running) throw new Error('没有可观察的候选系数')
        if (p.candidate) throw new Error('已有候选系数在观察')
        const err = checkParams(next.icr, next.isf)
        if (err) throw new Error(err)
        const candidate: Candidate = {
          id: newId(), createdAt: now, baseVersionId: p.currentParamVersionId,
          icr: next.icr, isf: next.isf, insulinId: p.bolusInsulinId, contextKey: candidateKey(p),
          testIds: sourceTests(this.tests, { createdAt: now, insulinId: p.bolusInsulinId }).map(t => t.id),
        }
        const repo = useRepository()
        profile.profile = await repo.transaction(async () => {
          const stored = await repo.getProfile()
          if (!stored || stored.candidate || !await validSource(stored, candidate)) throw new Error('设置或专项记录已变化，请重新核对')
          stored.candidate = candidate
          await repo.saveProfile(stored)
          return stored
        })
      })
    },
    async discard(id: string) {
      await this.exclusive(async () => {
        const repo = useRepository()
        useProfileStore().profile = await repo.transaction(async () => {
          const p = await repo.getProfile()
          if (p?.candidate?.id !== id) throw new Error('候选已变化，请重新核对')
          delete p.candidate
          await repo.saveProfile(p)
          return p
        })
      })
    },
    /** 在同一事务里按最新手记重算，对照变化时不使用之前的确认。 */
    async adopt(candidate: Candidate, checked: boolean, reviewed: Comparison, now: EpochMs) {
      await this.exclusive(async () => {
        if (!checked) throw new Error('请先与医生核对')
        const repo = useRepository()
        const profile = useProfileStore()
        const saved = await repo.transaction(async () => {
          const p = await repo.getProfile()
          const c = p?.candidate
          if (!p || !c || c.id !== candidate.id || c.icr !== candidate.icr || c.isf !== candidate.isf
              || c.baseVersionId !== profile.params?.id || !await validSource(p, c)) throw new Error('候选或专项记录已变化，请重新核对')
          const report = compareCandidate(await readReviewRows(now), c, paramsOf(profile.params))
          const block = adoptionBlock(report)
          if (block) throw new Error(block)
          if (JSON.stringify(reviewed) !== JSON.stringify(report)) throw new Error('对照结果已变化，请重新核对')
          return writeVersion(p, {
            createdAt: now, icr: c.icr, isf: c.isf, icrBreakfast: profile.params.icrBreakfast,
            dawn: profile.params.dawn,
            source: 'calibrated', candidateId: c.id,
          })
        })
        profile.profile = saved.profile
        profile.params = saved.params
      })
    },
    /** 保存复盘页上的早餐系数建议。shown 是他看着确认的那条，在同一事务里按最新记录重算，不一样就不保存。 */
    async adoptBreakfast(shown: BreakfastAdvice, now: EpochMs) {
      await this.exclusive(async () => {
        const repo = useRepository()
        const profile = useProfileStore()
        const saved = await repo.transaction(async () => {
          const p = await repo.getProfile()
          const advice = breakfastFrom(await readReviews(now), await repo.listParamVersions(), now)?.advice
          const next = profile.params && advice && breakfastChange(advice, paramsOf(profile.params))
          // 设置整份比：换了版本、改了目标、别处开始了候选观察，都和确认时看到的不一样
          if (!p || !next || JSON.stringify(p) !== JSON.stringify(profile.profile)
              || JSON.stringify(advice) !== JSON.stringify(shown)) throw new Error('记录已变化，请重新核对')
          const byRecords = advice.kind === 'tighten' || advice.kind === 'loosen'
          return writeVersion(p, { createdAt: now, ...next, source: byRecords ? 'calibrated' : 'manual' })
        })
        profile.profile = saved.profile
        profile.params = saved.params
      })
    },
  },
})

/** 常规胰岛素 R 打完 30 分钟再吃，速效马上吃（与试算页的默认一致） */
function mealDelayMin(): number {
  const p = useProfileStore().profile
  return p ? calibMealDelayMin(p.bolusInsulinId) : 0
}
