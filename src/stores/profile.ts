import { defineStore } from 'pinia'
import type { BasalHabit, BolusHabit, EpochMs, InsulinId } from '../engine/types'
import { DEFAULT_TARGETS, effectiveTargets, estimateParams } from '../engine/params'
import { EXERCISE_SCALE } from '../engine/exercise'
import { resolveCatalog } from '../engine/insulinCurve'
import { INSULINS } from '../engine/insulins'
import { BUILTIN_FOODS } from '../data/foods'
import { requestPersistentStorage } from '../data/backup'
import { useRepository } from '../data/repo'
import type { Food, ParamVersion, Profile } from '../data/schema'

const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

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
    targets: (s) => effectiveTargets(s.profile?.targets ?? { ...DEFAULT_TARGETS, safeLow: 5.0 }, s.profile?.calibrationMode ?? true),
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
      const pv = await repo.addParamVersion({ createdAt: now, icr, isf, source })
      const existing = this.profile ?? await repo.getProfile()
      const prev = existing ? plain(existing) : undefined
      const profile: Profile = {
        // re-running the wizard keeps everything the user already tuned
        ...(prev ?? {
          id: 'me' as const, setupAt: now, disclaimerAcceptedAt: now,
          maxBolus: 15, targets: { ...DEFAULT_TARGETS, safeLow: 5.0 },
          calibrationMode: true, stapleFoodIds: ['rice', 'mantou'], reviewDelayMin: 180, backupIntervalDays: 7,
          curveOverrides: {},
        }),
        bolusInsulinId: input.bolusInsulinId, basalHabit: plain(input.basalHabit), bolusHabit: plain(input.bolusHabit),
        penStep: input.penStep, currentParamVersionId: pv.id,
      } as Profile
      if (input.weightKg !== undefined) profile.weightKg = input.weightKg
      else delete profile.weightKg
      await repo.saveProfile(profile)
      this.profile = profile
      this.params = pv
      this.loaded = true
      await requestPersistentStorage()
    },
    async updateProfile(patch: Partial<Profile>) {
      if (!this.profile) throw new Error('尚未完成设置')
      const next: Profile = plain({ ...this.profile, ...patch, id: 'me' as const })
      await useRepository().saveProfile(next)
      this.profile = next
    },
    async setParams(icr: number, isf: number, source: ParamVersion['source'], now: EpochMs) {
      if (!this.profile) throw new Error('尚未完成设置')
      const repo = useRepository()
      const pv = await repo.addParamVersion({ createdAt: now, icr, isf, source })
      const next: Profile = plain({ ...this.profile, currentParamVersionId: pv.id })
      await repo.saveProfile(next)
      this.profile = next
      this.params = pv
    },
  },
})
