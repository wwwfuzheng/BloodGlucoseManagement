import { defineStore } from 'pinia'
import type { BasalHabit, BolusHabit, EpochMs, InsulinId, Params } from '../engine/types'
import { APP_DEFAULT_TARGETS, effectiveTargets, estimateParams, paramsOf } from '../engine/params'
import { EXERCISE_SCALE } from '../engine/exercise'
import { resolveCatalog } from '../engine/insulinCurve'
import { checkParams } from '../engine/bounds'
import { checkDawn } from '../engine/dawn'
import { sameHabit } from '../engine/basal'
import { CALIB, calibrate, forRatio, interference } from '../engine/calibrate'
import { candidateFits, sourceTests } from '../ui/candidate'
import { INSULINS } from '../engine/insulins'
import { BUILTIN_FOODS } from '../data/foods'
import { requestPersistentStorage } from '../data/backup'
import { useRepository } from '../data/repo'
import type { Candidate, Food, ParamVersion, Profile } from '../data/schema'

const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

const MIN = 60_000

/** 按创建时的专项测试重新核对。观察可能超过 14 天，不能让原测试随时间滑出窗口。 */
export async function validSource(p: Profile, candidate: Candidate): Promise<boolean> {
  if (!candidateFits(p, candidate) || checkParams(candidate.icr, candidate.isf)) return false
  const repo = useRepository()
  const [tests, versions] = await Promise.all([repo.listCalibTests(), repo.listParamVersions()])
  const current = versions.find(v => v.id === candidate.baseVersionId)
  const source = sourceTests(tests, candidate)
  if (!current || current.createdAt > candidate.createdAt || tests.some(t => t.status === 'running') || source.length !== candidate.testIds.length
      || source.some((t, i) => t.id !== candidate.testIds[i] || (t.finishedAt ?? t.dueAt) > candidate.createdAt)) return false
  const next = calibrate({ tests, current: paramsOf(current), versions, now: candidate.createdAt, insulinId: candidate.insulinId }).proposal
  if (!next?.changed || next.icr !== candidate.icr || next.isf !== candidate.isf) return false

  // 复核专项测试期间的干扰和关联记录。旧测试可能没有结束血糖的 id。
  const from = Math.min(...source.map(t => t.startedAt)), to = Math.max(...source.map(t => t.dueAt))
  const [bg, doses, meals, exercises] = await Promise.all([
    repo.listBg(from - CALIB.tailMin * MIN, to + MIN - 1), repo.listDoses(from, to), repo.listMeals(from, to),
    repo.listExercises(from - 180 * MIN, to),
  ])
  const catalog = resolveCatalog(p.curveOverrides)
  return source.every(t => {
    if (t.status !== 'done') return true
    if ([t.startBg, t.endBg, t.minBg, ...(t.readings ?? [])].some(v => v !== undefined && v < p.targets.hypo)
      || bg.some(b => b.time >= t.startedAt && b.time <= t.dueAt && b.value < p.targets.hypo)) return false
    if (t.startedAt >= t.dueAt || t.dueAt > (t.finishedAt ?? candidate.createdAt)) return false
    if (forRatio(t.kind) && !(t.units && t.units > 0 && catalog[t.insulinId].role === 'bolus')) return false
    if (t.kind === 'meal' && !(t.carbs && t.carbs >= CALIB.carbsMin && t.carbs <= CALIB.carbsMax)) return false
    if (t.bgId && !bg.some(b => b.id === t.bgId && b.value === t.startBg
      && b.time <= t.startedAt && b.time >= t.startedAt - CALIB.tailMin * MIN)) return false
    if (forRatio(t.kind) && (t.endBgId || t.bgId) && !bg.some(b =>
      (!t.endBgId || b.id === t.endBgId) && b.value === t.endBg && Math.floor(b.time / MIN) === Math.floor(t.dueAt / MIN))) return false
    if (t.doseId && !doses.some(d => d.id === t.doseId && d.units === t.units && d.insulinId === t.insulinId
      && d.time >= t.startedAt && d.time <= t.startedAt + CALIB.tailMin * MIN)) return false
    const mealAt = t.startedAt + (catalog[t.insulinId].family === 'regular' ? 30 : 0) * MIN
    if (t.mealId && !meals.some(m => m.id === t.mealId && m.totalCarbs === t.carbs
      && m.absorptionMin === CALIB.mealAbsorptionMin && Math.abs(m.time - mealAt) <= CALIB.tailMin * MIN)) return false
    return !interference(t, {
      doses: doses.filter(d => d.id !== t.doseId), exercises,
      meals: meals.filter(m => m.id !== t.mealId).map(m => ({ ...m, carbs: m.totalCarbs })),
    }, catalog)
  })
}

/** 在调用方事务内同时保存版本与指针。提交后调用方再一起更新内存。 */
// icrBreakfast 和 dawn 是必填键：漏传会让类型检查报错，免得新版本悄悄丢掉它们
export async function writeVersion(
  p: Omit<Profile, 'currentParamVersionId'>,
  value: Omit<ParamVersion, 'id' | 'icrBreakfast' | 'dawn'> & Pick<Params, 'icrBreakfast' | 'dawn'>,
) {
  const err = checkParams(value.icr, value.isf, value.icrBreakfast)
    ?? (value.dawn ? checkDawn(value.dawn, value.icrBreakfast) : null)
  if (err) throw new Error(err)
  const repo = useRepository()
  // dawn 可能是 store 里的响应式对象，IndexedDB 存不了
  const params = await repo.addParamVersion({ ...value, dawn: value.dawn && plain(value.dawn) })
  const profile = { ...p, currentParamVersionId: params.id }
  delete profile.candidate
  await repo.saveProfile(profile)
  return { params, profile }
}

export interface SetupInput {
  bolusInsulinId: InsulinId; basalHabit: BasalHabit; bolusHabit: BolusHabit
  weightKg?: number; penStep: 1 | 0.5; icr?: number; isf?: number
}

export const useProfileStore = defineStore('profile', {
  state: () => ({
    profile: undefined as Profile | undefined,
    params: undefined as ParamVersion | undefined,
    customFoods: [] as Food[],
    loaded: false,
  }),
  getters: {
    isSetup: (s): boolean => s.profile !== undefined && s.params !== undefined,
    catalog: (s) => resolveCatalog(s.profile?.curveOverrides),
    targets: (s) => effectiveTargets(s.profile?.targets ?? APP_DEFAULT_TARGETS, s.profile?.calibrationMode ?? true),
    exerciseScale: (s): number => EXERCISE_SCALE[s.profile?.exerciseLevel ?? 'normal'],
    allFoods: (s): Food[] => [...BUILTIN_FOODS, ...s.customFoods],
    staples(): Food[] {
      const all = this.allFoods
      return (this.profile?.stapleFoodIds ?? [])
        .map(id => all.find(f => f.id === id))
        .filter((f): f is Food => f !== undefined)
    },
  },
  actions: {
    async load() {
      const repo = useRepository()
      const profile = await repo.getProfile()
      this.profile = profile
      this.params = profile ? await repo.getParamVersion(profile.currentParamVersionId) : undefined
      this.customFoods = await repo.listCustomFoods()
      this.loaded = true
    },
    async reloadFoods() {
      this.customFoods = await useRepository().listCustomFoods()
    },
    async completeSetup(input: SetupInput, now: EpochMs) {
      const repo = useRepository()
      let icr: number, isf: number, source: ParamVersion['source']
      if (input.icr !== undefined && input.isf !== undefined) {
        icr = input.icr; isf = input.isf; source = 'manual'
      } else {
        const family = INSULINS[input.bolusInsulinId].family === 'regular' ? 'regular' : 'rapid'
        const est = estimateParams({
          bolusHabit: input.bolusHabit, basalHabit: input.basalHabit, weightKg: input.weightKg, bolusFamily: family,
        })
        if (!est) throw new Error('无法估算系数，请填写习惯剂量或体重')
        icr = est.icr; isf = est.isf; source = 'estimated'
      }
      const existing = this.profile ?? await repo.getProfile()
      const prev = existing ? plain(existing) : undefined
      const profile: Omit<Profile, 'currentParamVersionId'> = {
        // re-running the wizard keeps everything the user already tuned
        ...(prev ?? {
          id: 'me' as const, setupAt: now, disclaimerAcceptedAt: now,
          maxBolus: 15, targets: { ...APP_DEFAULT_TARGETS },
          calibrationMode: true, stapleFoodIds: ['rice', 'mantou'], reviewDelayMin: 180, backupIntervalDays: 7,
          curveOverrides: {},
        }),
        bolusInsulinId: input.bolusInsulinId, basalHabit: plain(input.basalHabit), bolusHabit: plain(input.bolusHabit),
        penStep: input.penStep,
      }
      if (input.weightKg !== undefined) profile.weightKg = input.weightKg
      else delete profile.weightKg
      const saved = await repo.transaction(() => writeVersion(profile, {
        createdAt: now, icr, isf, icrBreakfast: undefined, dawn: undefined, source, // 重新设置会清掉早餐系数和早上会升
      }))
      this.profile = saved.profile
      this.params = saved.params
      this.loaded = true
      await requestPersistentStorage()
    },
    async updateProfile(patch: Partial<Omit<Profile, 'candidate' | 'currentParamVersionId'>>, now: EpochMs = Date.now()) {
      if (!this.profile) throw new Error('尚未完成设置')
      const repo = useRepository()
      const saved = await repo.transaction(async () => {
        const p = await repo.getProfile()
        if (!p || p.currentParamVersionId !== this.params?.id) throw new Error('设置已改变，请重新打开')
        const next: Profile = plain({ ...p, ...patch, id: 'me' as const })
        if (next.candidate && !candidateFits(next, next.candidate)) delete next.candidate
        // 早上会升是在当时的长效习惯下测的，习惯改了就停用
        const current = await repo.getParamVersion(p.currentParamVersionId)
        if (current?.dawn && patch.basalHabit && !sameHabit(patch.basalHabit, current.dawn.basal)) {
          const { icr, isf, icrBreakfast } = current
          return writeVersion(next, { createdAt: now, icr, isf, icrBreakfast, dawn: undefined, source: 'manual' })
        }
        await repo.saveProfile(next)
        return { profile: next, params: undefined }
      })
      this.profile = saved.profile
      if (saved.params) this.params = saved.params
    },
    async setParams(params: Params, now: EpochMs, opts?: { restoredFrom?: string }) {
      if (!this.profile) throw new Error('尚未完成设置')
      const { icr, isf, icrBreakfast } = params
      const restoredFrom = opts?.restoredFrom
      const repo = useRepository()
      const saved = await repo.transaction(async () => {
        const p = await repo.getProfile()
        if (!p || p.currentParamVersionId !== this.params?.id) throw new Error('设置已改变，请重新打开')
        if (restoredFrom) {
          const old = await repo.getParamVersion(restoredFrom)
          if (!old || old.id === p.currentParamVersionId || old.icr !== icr || old.isf !== isf
              || old.icrBreakfast !== icrBreakfast) throw new Error('原版本已改变，请重新核对')
        }
        // 早上会升是测出来的：这里只能原样带着或停用，恢复旧版本也不带回
        const dawn = restoredFrom ? undefined : params.dawn
        if (dawn && JSON.stringify(dawn) !== JSON.stringify((await repo.getParamVersion(p.currentParamVersionId))?.dawn)) {
          throw new Error('「早上会升」只能在专项校准里改')
        }
        return writeVersion(p, {
          createdAt: now, icr, isf, icrBreakfast, dawn, source: 'manual', ...(restoredFrom ? { restoredFrom } : {}),
        })
      })
      this.profile = saved.profile
      this.params = saved.params
    },
  },
})
