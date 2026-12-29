import { defineStore } from 'pinia'
import type { DoseEvent, EpochMs, ExerciseEvent, MealEvent, Trend } from '../engine/types'
import {
  afternoonBasal, bgBlock, CALIB, calibMealDelayMin, calibrate, cautiousParams, forRatio, inDawnHours, interference, startBlocks,
  steadyBasal, testDurationMin, unitOptions, type CalibBlock, type CalibKind, type CalibResult,
} from '../engine/calibrate'
import { dawnLess, dawnOutcome, wentLow } from '../engine/dawnTest'
import { basalDeviationEffect, basalReminderDue, withAssumedBasal } from '../engine/basal'
import { checkParams } from '../engine/bounds'
import type { BreakfastAdvice } from '../engine/breakfastIcr'
import { paramsOf } from '../engine/params'
import { validateInputs } from '../engine/safety'
import { localDateKey, localTimeOn } from '../engine/time'
import { newId, useRepository } from '../data/repo'
import type { BgReading, CalibRecord, Candidate, DoseRecord, MealRecord, ParamVersion } from '../data/schema'
import { breakfastChange } from '../ui/breakfast'
import { BACKFILL_INTERFERED, BACKFILL_WHY, bgHint } from '../ui/calibrate'
import { adoptionBlock, candidateKey, sourceTests, type Comparison } from '../ui/candidate'
import { compareCandidate } from '../ui/reviewInsights'
import { breakfastFrom, readReviewRows, readReviews } from './reviews'
import { useProfileStore, validSource, writeVersion } from './profile'
import { RECENT_MS, useRecordsStore } from './records'
import { BG_STALE_MS } from './trial'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** 补记最早的那天，再往前看 5 天的长效 */
const PAST_DAYS = CALIB.backfillDays + CALIB.steadyDays + 1
/** 长效和按习惯打相比，测试这几个小时里差到这么多就不测（与试算页的长效提醒同一条线） */
const BASAL_OFF_MMOL = 1.0
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

/** steady：使用者确认过今天和之前 5 天的长效都和设置里的一样，不打针的两种要有 */
export interface CalibStart { kind: CalibKind; bg: number; trend: Trend; bgAt: EpochMs; units?: number; carbs?: number; steady?: boolean }
/** readings：早上那一步，满 1、2、3、4 小时的血糖 */
export interface CalibFinish { endBg?: number; endBgId?: string; minBg?: number; maxBg?: number; readings?: number[]; interfered?: boolean }
/** 补记一个早上；readings 是开始时和满 1、2、3、4 小时的血糖 */
export interface DawnLog { startedAt: EpochMs; readings: number[]; steady: boolean }
/** 这次为什么不算数：记录里多了针、饭、运动；自己的记录被删或挪了时间；使用者说有干扰 */
export type CalibCause = 'dose' | 'meal' | 'exercise' | 'record' | 'user'

function assertBg(...xs: (number | undefined)[]) {
  for (const x of xs) {
    if (x === undefined || !Number.isFinite(x) || validateInputs({ bg: x }).length > 0) throw new Error('血糖应在 1.1–33.3 之间')
  }
}

/** 要正好 n 个 */
function assertReadings(xs: number[] | undefined, n: number): asserts xs is number[] {
  assertBg(...(xs?.length === n ? xs : [undefined]))
}
function assertSteady(steady: boolean | undefined) {
  if (!steady) throw new Error('请先确认长效这几天没有变过')
}

/** 记过的针、饭、运动、血糖，都是计算用的形状 */
interface CalibHistory { doses: DoseEvent[]; meals: MealEvent[]; exercises: ExerciseEvent[]; bg: { time: EpochMs; value: number }[] }
const toMeal = (m: MealRecord): MealEvent => ({ time: m.time, carbs: m.totalCarbs, absorptionMin: m.absorptionMin })
async function readHistory(from: EpochMs, to: EpochMs): Promise<CalibHistory> {
  const repo = useRepository()
  const [doses, meals, exercises, bg] = await Promise.all([
    repo.listDoses(from, to), repo.listMeals(from, to), repo.listExercises(from, to), repo.listBg(from, to),
  ])
  return { doses, meals: meals.map(toMeal), exercises, bg }
}

/** at 那一刻不能开始这一步的原因（不看血糖）；现在开始和补记共用。补记时 history 和 tests 只传那一刻以前的 */
function blocksAt(kind: CalibKind, at: EpochMs, a: { history: CalibHistory; tests: CalibRecord[]; basalDismissedOn?: string }): CalibBlock[] {
  const profile = useProfileStore()
  const p = profile.profile
  if (!p) return []
  const { catalog, params } = profile
  const basal = a.history.doses.filter(d => catalog[d.insulinId]?.role === 'basal')
  const missed = a.basalDismissedOn === localDateKey(at) && basalReminderDue(p.basalHabit, basal, at) !== null
  const to = at + testDurationMin(kind, catalog[p.bolusInsulinId].model) * MIN
  const drift = (doses: DoseEvent[]) => basalDeviationEffect(doses, p.basalHabit, catalog, params?.isf ?? 0, at, to)
  const off = drift(withAssumedBasal(basal, p.basalHabit, at, a.basalDismissedOn)) - drift(withAssumedBasal([], p.basalHabit, at))
  return startBlocks({
    kind, now: at, insulinId: p.bolusInsulinId, catalog, ...a.history, tests: a.tests,
    hypo: profile.targets.hypo, basalOff: missed || Math.abs(off) >= BASAL_OFF_MMOL,
    breakfastSet: params?.icrBreakfast !== undefined, habit: p.basalHabit, dawn: params?.dawn,
  })
}

export const useCalibrateStore = defineStore('calibrate', {
  state: () => ({
    tests: [] as CalibRecord[],
    versions: [] as ParamVersion[],
    /** load 时读的近 13 天记录 */
    past: { doses: [], meals: [], exercises: [], bg: [] } as CalibHistory,
    basalDismissedOn: undefined as string | undefined,
    busy: false,
  }),
  getters: {
    running: (s): CalibRecord | undefined => s.tests.filter(t => t.status === 'running').pop(),
    /** 近 72 小时用 records 里的，刚记下、刚删掉的马上算数；更早的用 load 时读的 */
    history(s): CalibHistory {
      const records = useRecordsStore(), recent = records.history
      const older = <T extends { time: EpochMs }>(xs: T[]) => xs.filter(x => x.time < records.lastNow - RECENT_MS)
      return {
        doses: [...older(s.past.doses), ...recent.doses], meals: [...older(s.past.meals), ...recent.meals],
        exercises: [...older(s.past.exercises), ...recent.exercises], bg: [...older(s.past.bg), ...records.bg],
      }
    },
    /** 现在不能开始这一步的原因（不看血糖） */
    blocks(s): (kind: CalibKind, now: EpochMs) => CalibBlock[] {
      return (kind, now) => blocksAt(kind, now, { history: this.history, tests: s.tests, basalDismissedOn: s.basalDismissedOn })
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
      const [tests, versions, meta, past] = await Promise.all([
        repo.listCalibTests(), repo.listParamVersions(), repo.getMeta(), readHistory(now - PAST_DAYS * DAY, now),
        useRecordsStore().loadRecent(now),
      ])
      this.tests = tests
      this.versions = versions
      this.past = past
      this.basalDismissedOn = meta.basalReminderDismissedOn
    },
    /** 存下以后重新读；读取失败不抛错：已经存下了，报错会让人再点一次 */
    async refresh(now: EpochMs) {
      try { await this.load(now) } catch { /* 刷新失败不影响已保存的测试 */ }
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
        if (!forRatio(i.kind)) assertSteady(i.steady)
        if (this.blocks(i.kind, now).length > 0) throw new Error('现在还不能开始，请看页面上的原因')
        assertBg(i.bg)
        if (now - i.bgAt > BG_STALE_MS) throw new Error('血糖填了超过 15 分钟，请重新填')
        if (bgBlock(i.kind, i.bg, i.trend, profile.targets)) throw new Error('现在的血糖不适合开始')
        const test: CalibRecord = {
          id: newId(), kind: i.kind, insulinId: p.bolusInsulinId, startedAt: now, startBg: i.bg, status: 'running',
          dueAt: now + testDurationMin(i.kind, profile.catalog[p.bolusInsulinId].model) * MIN,
        }
        if (!forRatio(i.kind)) test.basal = plain(p.basalHabit)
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
        await this.refresh(now)
      })
    },
    /** 到时间后填结果。期间记过别的针、饭、运动，或自己的记录被删被挪，这次作废。早上那一步偏低过的，存成中途偏低，cause 是 null */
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
        } else if (t.kind === 'dawn') {
          assertReadings(i.readings, 4)
          next.readings = [...i.readings]
        } else {
          assertBg(i.endBg)
          next.endBg = i.endBg
        }
        const [doses, meals, exercises, bg] = await Promise.all([
          repo.listDoses(t.startedAt, t.dueAt), repo.listMeals(t.startedAt, t.dueAt), repo.listExercises(t.startedAt - 3 * HOUR, t.dueAt),
          repo.listBg(t.startedAt, t.dueAt),
        ])
        const profile = useProfileStore()
        let cause: CalibCause | null = i.interfered ? 'user' : interference(t, {
          doses: doses.filter(d => d.id !== t.doseId),
          meals: meals.filter(m => m.id !== t.mealId).map(toMeal),
          exercises,
        }, profile.catalog)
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
        if (next.readings) {
          Object.assign(next, dawnOutcome(t, next.readings, { bg, hypo: profile.targets.hypo, interfered: cause !== null, now }))
          if (wentLow(next)) cause = null
        }
        await repo.transaction(async () => {
          const current = (await repo.listCalibTests()).find(item => item.id === t.id)
          if (current?.status !== 'running' || current.dueAt !== t.dueAt) throw new Error('测试已变化，请重新打开')
          if (next.endBg !== undefined && forRatio(t.kind)) {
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
        useRecordsStore().remember({ bg: reading })
        await this.refresh(now)
        return { test: next, cause }
      })
    },
    /**
     * 补记 7 天内没在应用里开始的一个早上。开始条件和干扰照样从记录里查，不合格就说明原因，什么都不存；
     * 偏低过的存成中途偏低。读数只存在测试里，不写进血糖记录。
     */
    async logDawn(i: DawnLog, now: EpochMs): Promise<CalibRecord> {
      return this.exclusive(async () => {
        const profile = useProfileStore()
        const p = profile.profile
        if (!p) throw new Error('尚未完成设置')
        const { startedAt } = i, dueAt = startedAt + CALIB.basalMin * MIN
        assertSteady(i.steady)
        if (!(startedAt >= now - CALIB.backfillDays * DAY && dueAt <= now)) {
          throw new Error(`只能补记 ${CALIB.backfillDays} 天内、已经满 4 小时的早上`)
        }
        if (!inDawnHours(startedAt)) throw new Error(BACKFILL_WHY.dawnHours)
        assertReadings(i.readings, 5)
        const [startBg, ...readings] = i.readings as [number, ...number[]]

        await this.load(now)
        if (this.running) throw new Error('已经有一个测试在进行')
        if (p.candidate) throw new Error('已有候选系数在观察，请先处理候选')
        const { targets, catalog } = profile
        // 说的是那天的起点，不是现在：低于低血糖线时也不写「马上补糖」
        const hint = bgHint('dawn', Math.max(startBg, targets.hypo), 'flat', targets)
        if (hint) throw new Error(hint)

        const past = this.past, day = localDateKey(startedAt)
        const basal = past.doses.filter(d => catalog[d.insulinId]?.role === 'basal')
        // 那天点过「还没打」，测完以前该打的后来也没记，就是漏打（过了习惯时间 2 小时才算到期，所以多看 2 小时）
        if (this.basalDismissedOn === day && basalReminderDue(p.basalHabit, basal, dueAt + 2 * HOUR) !== null) throw new Error(BACKFILL_WHY.basalOff)
        const before = <T extends { time: EpochMs }>(xs: T[]) => xs.filter(x => x.time <= startedAt)
        const [block] = blocksAt('dawn', startedAt, {
          history: { doses: before(past.doses), meals: before(past.meals), exercises: before(past.exercises), bg: before(past.bg) },
          // 后来的偏低不挡；这天测过的早上都要看，不管几点结束
          tests: this.tests.filter(t => (t.kind === 'dawn' && localDateKey(t.startedAt) === day) || (t.finishedAt ?? t.startedAt) <= startedAt),
        })
        if (block) throw new Error(BACKFILL_WHY[block.code])
        // 开始以后打的长效也要对得上
        if (!steadyBasal(past.doses, p.basalHabit, catalog, startedAt, localTimeOn(startedAt, '24:00') - 1)) throw new Error(BACKFILL_WHY.basalChanged)

        const cause = interference({ startedAt, dueAt }, past, catalog)
        const test: CalibRecord = {
          id: newId(), kind: 'dawn', insulinId: p.bolusInsulinId, startedAt, dueAt, startBg, basal: plain(p.basalHabit),
          ...dawnOutcome({ startedAt, dueAt }, readings, { bg: past.bg, hypo: targets.hypo, interfered: cause !== null, now }),
        }
        if (cause && !wentLow(test)) throw new Error(BACKFILL_INTERFERED[cause])
        await useRepository().saveCalibTest(test)
        this.replace(test)
        return test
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
    /**
     * 重新开始：删掉之前的测试结果。24 小时内的偏低中止要留着，否则会绕过「低血糖后先歇一天」；
     * 早上测试偏低停过的留 14 天，否则会绕过启用条件。该改小或停用「早上会升」时要先处理，不能靠删掉测试跳过
     */
    async restart(now: EpochMs) {
      await this.exclusive(async () => {
        const keep = (t: CalibRecord) => t.status === 'running'
          || (wentLow(t) && (t.finishedAt ?? t.startedAt) > now - (t.kind === 'dawn' ? CALIB.keepDays * DAY : CALIB.lowGapMin * MIN))
        const repo = useRepository()
        const saved = await repo.transaction(async () => {
          const tests = await repo.listCalibTests()
          const p = await repo.getProfile()
          const current = p && (await repo.getParamVersion(p.currentParamVersionId))?.dawn
          if (current && dawnLess({ tests, now, habit: p.basalHabit, current, afternoon: afternoonBasal(tests, now, p.basalHabit) })) {
            throw new Error('请先处理「早上会升」的提示')
          }
          await repo.deleteCalibTests(tests.filter(t => !keep(t)).map(t => t.id))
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
