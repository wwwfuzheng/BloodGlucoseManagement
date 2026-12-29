import { describe, it, expect, vi } from 'vitest'
import { freshRepo, dose, emptyData, DAWN, DAWN_HABIT } from '../helpers'
import { DexieRepository, useRepository, setRepository } from '../../src/data/repo'
import { AppDB } from '../../src/data/db'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import type { BackupData, CalibRecord, ExerciseRecord, Food, MealRecord, Profile, TrialRecord } from '../../src/data/schema'

function trial(id: string, createdAt: number, review?: TrialRecord['review']): TrialRecord {
  return {
    id, createdAt, form: {} as any, paramVersionId: 'pv', targets: DEFAULT_TARGETS,
    prediction: [], warnings: [], review,
  }
}

describe('DexieRepository', () => {
  it('lists doses in a time range, ascending', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('c', 3000)); await repo.saveDose(dose('a', 1000)); await repo.saveDose(dose('b', 2000))
    expect((await repo.listDoses(1500, 3000)).map(d => d.id)).toEqual(['b', 'c'])
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['a', 'b', 'c'])
  })
  it('param versions newest first', async () => {
    const repo = freshRepo()
    const v1 = await repo.addParamVersion({ createdAt: 100, icr: 10, isf: 2, source: 'estimated' })
    const v2 = await repo.addParamVersion({ createdAt: 200, icr: 9, isf: 2, source: 'manual' })
    expect((await repo.listParamVersions()).map(v => v.id)).toEqual([v2.id, v1.id])
    expect((await repo.getParamVersion(v1.id))!.icr).toBe(10)
  })
  it('listDueReviews returns only due and unfilled', async () => {
    const repo = freshRepo()
    await repo.saveTrial(trial('due', 1, { dueAt: 500 }))
    await repo.saveTrial(trial('filled', 2, { dueAt: 400, actualBg: 6 }))
    await repo.saveTrial(trial('future', 3, { dueAt: 5000 }))
    await repo.saveTrial(trial('none', 4))
    expect((await repo.listDueReviews(1000)).map(t => t.id)).toEqual(['due'])
    expect((await repo.listTrials()).map(t => t.id)).toEqual(['none', 'future', 'filled', 'due'])
  })
  it('getMeta defaults and persists', async () => {
    const repo = freshRepo()
    expect(await repo.getMeta()).toEqual({ key: 'meta', schemaVersion: 6 })
    await repo.saveMeta({ key: 'meta', schemaVersion: 1, lastBackupAt: 7 })
    expect((await repo.getMeta()).lastBackupAt).toBe(7)
  })
  it('importAll merge dedups by id; replace clears first', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('a')); await repo.saveDose(dose('b'))
    await repo.importAll({ ...emptyData, doses: [{ ...dose('b'), units: 9 }, dose('c')] }, 'merge')
    const merged = await repo.listDoses(0, Infinity)
    expect(merged.map(d => d.id).sort()).toEqual(['a', 'b', 'c']); expect(merged.find(d => d.id === 'b')!.units).toBe(9)
    await repo.importAll({ ...emptyData, doses: [dose('c')] }, 'replace')
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['c'])
  })
  it('importAll is atomic', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('a'))
    const bad = { ...emptyData, doses: [dose('b'), { id: 'c' } as any] }
    await expect(repo.importAll(bad, 'replace')).rejects.toThrow()
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['a'])
  })
  it('exportAll round-trips', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('a')); await repo.saveFood({ id: 'f', name: 'x', unit: 'g', carbsPerPortion: 10, portionDesc: '1', absorptionMin: 120, builtin: false })
    const data = await repo.exportAll()
    expect(data.profile).toBeUndefined()
    expect(data.doses.map(d => d.id)).toEqual(['a'])
    expect(data.foods.map(f => f.id)).toEqual(['f'])
    const other = freshRepo()
    await other.importAll(data, 'replace')
    expect((await other.listCustomFoods()).map(f => f.id)).toEqual(['f'])
  })
  it('useRepository throws until set', () => {
    const repo = freshRepo()
    setRepository(repo)
    expect(useRepository()).toBe(repo)
  })

  it('replace import keeps meta', async () => {
    const repo = freshRepo()
    await repo.saveMeta({ key: 'meta', schemaVersion: 1, lastBackupAt: 123 })
    await repo.importAll({ ...emptyData, doses: [dose('x')] }, 'replace')
    expect((await repo.getMeta()).lastBackupAt).toBe(123)
  })

  const targets = { target: 6.5, bandLow: 5.5, bandHigh: 7.8, hypo: 3.9, safeLow: 5, high: 10 }
  const profile: Profile = {
    id: 'me', setupAt: 1, disclaimerAcceptedAt: 2, bolusInsulinId: 'aspart',
    basalHabit: { insulinId: 'glargineU100', times: ['22:00'], unitsPerDose: 10 },
    bolusHabit: { breakfast: 4, lunch: 4, dinner: 4 }, penStep: 1, maxBolus: 15, targets,
    calibrationMode: false, stapleFoodIds: ['rice'], reviewDelayMin: 180, backupIntervalDays: 7,
    curveOverrides: {}, currentParamVersionId: 'pv',
  }
  const meal: MealRecord = {
    id: 'm', time: 1, items: [{ name: 'rice', portions: 1, carbs: 25 }], totalCarbs: 25, absorptionMin: 180,
  }
  const food: Food = {
    id: 'f', name: 'x', unit: 'g', carbsPerPortion: 10, portionDesc: '1', absorptionMin: 120, builtin: false,
  }
  const goodTrial: TrialRecord = {
    ...trial('t', 5, { dueAt: 9 }),
    form: { trend: 'flat', insulinId: 'aspart', units: 2, mealOffsetMin: 0, absorptionMin: 180 },
    prediction: [{ t: 1, bg: 6 }],
  }
  const full: BackupData = {
    profile,
    paramVersions: [{ id: 'pv', createdAt: 1, icr: 10, isf: 2, source: 'manual' }],
    doses: [dose('d')], meals: [meal],
    bgReadings: [{ id: 'b', time: 1, value: 6, trend: 'up', source: 'manual' }],
    trials: [goodTrial], foods: [food], exercises: [], calibTests: [],
  }

  it('评估记录和候选版本可往返，清记录时移除候选并保留已生效的系数', async () => {
    const candidate = { id: 'x', createdAt: 2, baseVersionId: 'pv', icr: 13, isf: 2, insulinId: 'aspart', contextKey: 'ctx', testIds: ['test'] } as const
    const record: TrialRecord = { ...goodTrial,
      review: { dueAt: 9, bgId: 'b', measuredAt: 9, actualBg: 8, change: 'meal', interfered: true },
      context: { durationMin: 300, iob: 0, curveOverrides: {}, basalHabit: profile.basalHabit, exerciseScale: 1, contextKey: 'ctx', priorMeal:true, recentExercise:false },
      shadow: { candidateId: 'x', prediction: [{ t: 1, bg: 6 }] } }
    const file = { ...full, profile: { ...profile, candidate: { ...candidate, testIds: ['test'] } }, trials: [record] }
    const repo = freshRepo()
    await repo.importAll(file, 'replace')
    expect(await repo.exportAll()).toEqual(file)
    for (const patch of [
      { trials: [{ ...record, shadow: { candidateId: 'x', prediction: [{ t: 1, bg: 'bad' }] } }] },
      { trials: [{ ...record, context: { ...record.context, durationMin: -60 } }] },
      { trials: [{ ...record, context: { ...record.context, priorMeal:'yes' } }] },
      { trials: [{ ...record, context: { ...record.context, recentExercise:0 } }] },
      { trials: [{ ...record, review: { ...record.review, measuredAt: 'xyz' } }] },
      { trials: [{ ...record, review: { ...record.review, bgId: false } }] },
      { profile: { ...profile, candidate: { ...candidate, isf: -3 } } },
      { paramVersions: [{ ...full.paramVersions[0], restoredFrom: false }] },
      { paramVersions: [{ ...full.paramVersions[0], isf: -3 }] },
    ]) await expect(repo.importAll({ ...file, ...patch } as BackupData, 'replace')).rejects.toThrow()
    expect(await repo.exportAll()).toEqual(file)
    await repo.clearLocalData('records')
    expect(await repo.getProfile()).toEqual(profile)
  })

  it('按克重记的餐和食物可往返，旧备份没有这些字段也能导入，坏的克数拒绝', async () => {
    const repo = freshRepo()
    const file: BackupData = { ...full,
      meals: [{ ...meal, items: [{ name: 'rice', portions: 1.5, carbs: 25, grams: 120 }] }],
      foods: [{ ...food, gramsPerPortion: 80, weighNote: '填煮熟后的重量' }] }
    await repo.importAll(full, 'replace')
    await repo.importAll(file, 'replace')
    expect(await repo.exportAll()).toEqual(file)
    for (const bad of [
      { meals: [{ ...meal, items: [{ ...meal.items[0], grams: 'x' }] }] },
      { meals: [{ ...meal, items: [{ ...meal.items[0], grams: -1 }] }] },
      { foods: [{ ...food, gramsPerPortion: 0 }] },
      { foods: [{ ...food, gramsPerPortion: '80' }] },
      { foods: [{ ...food, weighNote: 1 }] },
    ]) await expect(repo.importAll({ ...file, ...bad } as BackupData, 'replace')).rejects.toThrow()
    expect(await repo.exportAll()).toEqual(file)
  })

  describe('本机清理', () => {
    const linked = { ...goodTrial, doseId: 'd', mealId: 'm', exerciseId: 'e', bgId: 'b' }
    const history: BackupData = {
      ...full,
      trials: [linked],
      exercises: [{ id: 'e', time: 1, kind: 'walk', durationMin: 30, source: 'trial' }],
      calibTests: [{ id: 'c', kind: 'basal', insulinId: 'aspart', startedAt: 1, dueAt: 2, startBg: 6, status: 'running' }],
    }
    const meta = { key: 'meta' as const, schemaVersion: 3, lastBackupAt: 8, basalReminderDismissedOn: '2026-12-21' }
    const cgm = [{ time: 1, value: 6 }]

    async function populate(repo: DexieRepository) {
      await repo.importAll(history, 'replace')
      await repo.saveMeta(meta)
      await repo.putCgm(cgm)
    }

    it('只删确认过且到期时间没有变化的待复盘，关联数据、试算和已填复盘都保留', async () => {
      const repo = freshRepo()
      await populate(repo)
      const others = [
        trial('filled', 2, { dueAt: 7, actualBg: 6 }),
        trial('future', 3, { dueAt: 10 }),
        trial('changed', 4, { dueAt: 6 }),
        trial('notSelected', 6, { dueAt: 8 }),
        trial('none', 7),
      ]
      for (const t of [...others, trial('old', 1, { dueAt: 2 })]) await repo.saveTrial(t)
      expect((await repo.listDueReviews(9)).map(t => t.id)).toEqual(['t', 'notSelected', 'changed', 'old'])
      const selection = [
        { id: 't', dueAt: 9 }, { id: 'old', dueAt: 2 }, { id: 'missing', dueAt: 4 },
        { id: 'changed', dueAt: 5 }, { id: 'future', dueAt: 10 }, { id: 'filled', dueAt: 7 }, { id: 'none', dueAt: 1 },
      ]
      expect(await repo.deleteDueReviews(selection, 9)).toBe(2)
      expect(await repo.deleteDueReviews(selection, 9)).toBe(0)
      const { review: _, ...snapshot } = linked
      expect(await repo.getTrial('t')).toStrictEqual(snapshot)
      expect(await repo.getTrial('old')).not.toHaveProperty('review')
      for (const t of others) expect(await repo.getTrial(t.id)).toEqual(t)
      expect(await repo.exportAll()).toEqual({ ...history, trials: expect.any(Array) })
      expect(await repo.listCgm(0, Infinity)).toEqual(cgm)
      expect(await repo.getMeta()).toEqual(meta)
    })

    it('清记录也清血糖仪读数和长效状态，保留设置、系数、自定义食物与上次备份时间', async () => {
      const repo = freshRepo()
      await populate(repo)
      await repo.clearLocalData('records')
      expect(await repo.exportAll()).toEqual({ ...emptyData, profile, paramVersions: full.paramVersions, foods: [food] })
      expect(await repo.listCgm(0, Infinity)).toEqual([])
      expect(await repo.getMeta()).toEqual({ key: 'meta', schemaVersion: 3, lastBackupAt: 8 })
    })

    it('全部清空后所有表都为空', async () => {
      const db = new AppDB('t-' + crypto.randomUUID())
      const repo = new DexieRepository(db)
      await populate(repo)
      await repo.clearLocalData('all')
      for (const table of db.tables) expect(await table.count(), table.name).toBe(0)
    })

    it('清理中途写入失败，所有表都回滚', async () => {
      const db = new AppDB('t-' + crypto.randomUUID())
      const repo = new DexieRepository(db)
      await populate(repo)
      db.meta.hook('updating', () => { throw new Error('写入失败') })
      await expect(repo.clearLocalData('records')).rejects.toThrow('写入失败')
      expect(await repo.exportAll()).toEqual(history)
      expect(await repo.getMeta()).toEqual(meta)
      expect(await repo.listCgm(0, Infinity)).toEqual(cgm)
    })
  })

  it('valid full backup round-trips', async () => {
    const repo = freshRepo()
    await repo.importAll(full, 'replace')
    expect(await repo.exportAll()).toEqual(full)
  })

  it('old custom foods without the new fields import fine; new fields round-trip', async () => {
    const repo = freshRepo()
    const withNew = { ...food, id: 'g', category: '菜' as const, rich: true, hint: '偏甜' }
    await repo.importAll({ ...full, foods: [food, withNew] }, 'replace')
    const got = await repo.exportAll()
    expect(got.foods.find(f => f.id === 'f')!.category).toBeUndefined()
    expect(got.foods.find(f => f.id === 'g')).toMatchObject({ category: '菜', rich: true, hint: '偏甜' })
  })

  it('custom quick sugar: 60-minute absorption and the 快速升糖 category import fine', async () => {
    const repo = freshRepo()
    const quick = { ...food, id: 'q', absorptionMin: 60 as const, category: '快速升糖' as const }
    await repo.importAll({ ...full, foods: [quick] }, 'replace')
    expect((await repo.exportAll()).foods).toEqual([quick])
  })

  it('aliases: optional, string array round-trips', async () => {
    const repo = freshRepo()
    await repo.importAll({ ...full, foods: [food, { ...food, id: 'h', aliases: ['土豆', '茄子'] }] }, 'replace')
    const got = await repo.exportAll()
    expect(got.foods.find(f => f.id === 'f')!.aliases).toBeUndefined()
    expect(got.foods.find(f => f.id === 'h')!.aliases).toEqual(['土豆', '茄子'])
  })

  const bad: [string, BackupData][] = [
    ['food aliases not array', { ...full, foods: [{ ...food, aliases: '土豆' as any }] }],
    ['food aliases non-string', { ...full, foods: [{ ...food, aliases: [1] as any }] }],
    ['dose unknown insulin', { ...full, doses: [{ ...dose('d'), insulinId: 'nope' as any }] }],
    ['meal bad item', { ...full, meals: [{ ...meal, items: [{ name: 'r', portions: NaN, carbs: 1 }] }] }],
    ['bg bad trend', { ...full, bgReadings: [{ ...full.bgReadings[0], trend: 'sideways' as any }] }],
    ['trial bad prediction', { ...full, trials: [{ ...goodTrial, prediction: [{ t: 1, bg: NaN }] }] }],
    ['trial unknown insulin', { ...full, trials: [{ ...goodTrial, form: { ...goodTrial.form, insulinId: 'x' as any } }] }],
    ['food builtin', { ...full, foods: [{ ...food, builtin: true }] }],
    ['food bad category', { ...full, foods: [{ ...food, category: 'x' as any }] }],
    ['food bad rich', { ...full, foods: [{ ...food, rich: 'yes' as any }] }],
    ['food bad hint', { ...full, foods: [{ ...food, hint: 1 as any }] }],
    ['food bad absorption', { ...full, foods: [{ ...food, absorptionMin: 100 as any }] }],
    ['food absorption 90', { ...full, foods: [{ ...food, absorptionMin: 90 as any }] }],
    ['profile bad penStep', { ...full, profile: { ...profile, penStep: 2 as any } }],
    ['profile bad targets', { ...full, profile: { ...profile, targets: { ...targets, high: undefined as any } } }],
    ['profile bad basal insulin', { ...full, profile: { ...profile, basalHabit: { ...profile.basalHabit, insulinId: 'z' as any } } }],
    // M4
    ['profile curve fails validateCurve', { ...full, profile: { ...profile, curveOverrides: { aspart: { type: 'exponential', tp: 200, td: 300 } } } }],
    ['profile curve unknown insulin', { ...full, profile: { ...profile, curveOverrides: { nope: { type: 'exponential', tp: 70, td: 300 } } as any } }],
    ['profile curve string numbers', { ...full, profile: { ...profile, curveOverrides: { aspart: { type: 'exponential', tp: '70', td: '300' } } as any } }],
    ['profile curve wrong model type', { ...full, profile: { ...profile, curveOverrides: { glargineU300: { type: 'exponential', tp: 70, td: 300 } } } }],
    ['profile curve not an object', { ...full, profile: { ...profile, curveOverrides: { aspart: null } as any } }],
    ['profile basal time 8:00', { ...full, profile: { ...profile, basalHabit: { ...profile.basalHabit, times: ['8:00'] } } }],
    ['profile basal time 24:00', { ...full, profile: { ...profile, basalHabit: { ...profile.basalHabit, times: ['24:00'] } } }],
    ['profile basal time 07:60', { ...full, profile: { ...profile, basalHabit: { ...profile.basalHabit, times: ['22:00', '07:60'] } } }],
    ['profile basal times empty', { ...full, profile: { ...profile, basalHabit: { ...profile.basalHabit, times: [] } } }],
    ['profile current param version missing', { ...full, profile: { ...profile, currentParamVersionId: 'gone' } }],
  ]
  it.each(bad)('rejects %s and keeps existing data', async (_n, data) => {
    const repo = freshRepo()
    await repo.saveDose(dose('keep'))
    await expect(repo.importAll(data, 'replace')).rejects.toThrow()
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['keep'])
  })
  it('M4 accepts valid curve overrides and HH:mm basal times', async () => {
    const repo = freshRepo()
    const p: Profile = {
      ...profile, basalHabit: { ...profile.basalHabit, times: ['00:00', '23:59'] },
      curveOverrides: { aspart: { type: 'exponential', tp: 70, td: 300 }, glargineU100: { type: 'trapezoid', r: 200, p: 1440, e: 1640 } },
    }
    await repo.importAll({ ...full, profile: p }, 'replace')
    expect(await repo.getProfile()).toEqual(p)
  })

  it('M4 merge: the current param version may come from the existing data', async () => {
    const repo = freshRepo()
    await repo.importAll({ ...full, profile: undefined }, 'replace')
    const other = { ...emptyData, profile: { ...profile, currentParamVersionId: 'pv' } }
    await repo.importAll(other, 'merge') // 'pv' only exists locally
    await expect(repo.importAll({ ...emptyData, profile: { ...profile, currentParamVersionId: 'none' } }, 'merge')).rejects.toThrow()
    await expect(repo.importAll({ ...emptyData, profile }, 'replace')).rejects.toThrow() // replace: must be in the backup
  })

  it('M5 merge keeps an existing local profile, still merges param versions', async () => {
    const repo = freshRepo()
    await repo.importAll(full, 'replace')
    const incoming: BackupData = {
      ...emptyData,
      profile: { ...profile, maxBolus: 30, currentParamVersionId: 'pv2' },
      paramVersions: [{ id: 'pv2', createdAt: 2, icr: 8, isf: 3, source: 'manual' }],
    }
    await repo.importAll(incoming, 'merge')
    expect(await repo.getProfile()).toEqual(profile)
    expect((await repo.listParamVersions()).map(v => v.id).sort()).toEqual(['pv', 'pv2'])
  })

  it('M5 merge fills the profile when there is none locally', async () => {
    const repo = freshRepo()
    await repo.importAll(full, 'merge')
    expect(await repo.getProfile()).toEqual(profile)
  })
  describe('exercises', () => {
    const ex = (id: string, time = 1000): ExerciseRecord => ({ id, time, kind: 'walk', durationMin: 30, source: 'manual' })
    it('accepts every exercise kind in a backup', async () => {
      const repo = freshRepo()
      const kinds = ['walk', 'jog', 'mop', 'elliptical'] as const
      await repo.importAll({ ...full, exercises: kinds.map((kind, i) => ({ ...ex(`k${i}`, 1000 + i), kind })) }, 'replace')
      expect((await repo.listExercises(0, Infinity)).map(e => e.kind)).toEqual([...kinds])
    })
    it('saves, lists by time range and deletes exercises', async () => {
      const repo = freshRepo()
      await repo.saveExercise(ex('c', 3000)); await repo.saveExercise(ex('a', 1000)); await repo.saveExercise(ex('b', 2000))
      expect((await repo.listExercises(1500, 3000)).map(e => e.id)).toEqual(['b', 'c'])
      await repo.deleteExercise('b')
      expect((await repo.listExercises(0, Infinity)).map(e => e.id)).toEqual(['a', 'c'])
    })
    it('exportAll includes exercises; importAll validates them', async () => {
      const repo = freshRepo()
      await repo.saveExercise(ex('e1'))
      expect((await repo.exportAll()).exercises!.map(e => e.id)).toEqual(['e1'])
      for (const badEx of [{ ...ex('x'), durationMin: 0 }, { ...ex('x'), kind: 'run' as any }, { ...ex('x'), durationMin: 181 }, { ...ex('x'), source: 'auto' as any }, { ...ex('x'), note: 1 as any }]) {
        await expect(repo.importAll({ ...full, exercises: [badEx] }, 'replace')).rejects.toThrow()
      }
      expect(await repo.getProfile()).toBeUndefined()
      expect((await repo.listExercises(0, Infinity)).map(e => e.id)).toEqual(['e1'])
    })
    it('a schemaVersion-1 backup without exercises imports in both modes', async () => {
      const { exercises: _e, ...v1 } = full
      const repo = freshRepo()
      await repo.saveExercise(ex('local'))
      await repo.importAll(v1 as BackupData, 'merge')
      expect((await repo.listExercises(0, Infinity)).map(e => e.id)).toEqual(['local'])
      await repo.importAll(v1 as BackupData, 'replace')
      expect(await repo.listExercises(0, Infinity)).toEqual([])
    })
    it('replace import clears exercises', async () => {
      const repo = freshRepo()
      await repo.saveExercise(ex('old'))
      await repo.importAll({ ...full, exercises: [ex('new')] }, 'replace')
      expect((await repo.listExercises(0, Infinity)).map(e => e.id)).toEqual(['new'])
    })
    it('trial exerciseId / form.exercise and profile.exerciseLevel round-trip; bad values rejected', async () => {
      const repo = freshRepo()
      const t: TrialRecord = { ...goodTrial, exerciseId: 'e1', form: { ...goodTrial.form, exercise: { kind: 'jog', durationMin: 30, offsetMin: 30 } } }
      const p: Profile = { ...profile, exerciseLevel: 'high' }
      await repo.importAll({ ...full, trials: [t], profile: p }, 'replace')
      const got = await repo.exportAll()
      expect(got.trials[0]).toMatchObject({ exerciseId: 'e1', form: { exercise: { kind: 'jog', durationMin: 30, offsetMin: 30 } } })
      expect(got.profile!.exerciseLevel).toBe('high')
      const badOnes: BackupData[] = [
        { ...full, trials: [{ ...goodTrial, exerciseId: 5 as any }] },
        { ...full, trials: [{ ...goodTrial, form: { ...goodTrial.form, exercise: { kind: 'run', durationMin: 30, offsetMin: 0 } as any } }] },
        { ...full, trials: [{ ...goodTrial, form: { ...goodTrial.form, exercise: { kind: 'walk', durationMin: 30, offsetMin: 15 } as any } }] },
        { ...full, trials: [{ ...goodTrial, form: { ...goodTrial.form, exercise: { kind: 'walk', durationMin: 'x', offsetMin: 0 } as any } }] },
        { ...full, profile: { ...profile, exerciseLevel: 'extreme' as any } },
      ]
      for (const b of badOnes) await expect(repo.importAll(b, 'replace')).rejects.toThrow()
    })
  })

  describe('calibration tests', () => {
    const t: CalibRecord = {
      id: 'c1', kind: 'meal', insulinId: 'aspart', startedAt: 1000, dueAt: 2000, startBg: 8, units: 4, carbs: 50,
      status: 'done', finishedAt: 2100, endBg: 8.4, doseId: 'd', mealId: 'm', bgId: 'b',
    }
    it('save, list by start time, delete', async () => {
      const repo = freshRepo()
      await repo.saveCalibTest({ ...t, id: 'late', startedAt: 5000 }); await repo.saveCalibTest(t)
      expect((await repo.listCalibTests()).map(x => x.id)).toEqual(['c1', 'late'])
      await repo.deleteCalibTests(['late'])
      expect(await repo.listCalibTests()).toEqual([t])
    })
    it('round-trips through a backup; replace clears, merge keeps', async () => {
      const repo = freshRepo()
      await repo.saveCalibTest(t)
      const data = await repo.exportAll()
      expect(data.calibTests).toEqual([t])
      const other = freshRepo()
      await other.saveCalibTest({ ...t, id: 'mine' })
      await other.importAll(data, 'merge')
      expect((await other.listCalibTests()).map(x => x.id).sort()).toEqual(['c1', 'mine'])
      await other.importAll(data, 'replace')
      expect((await other.listCalibTests()).map(x => x.id)).toEqual(['c1'])
    })
    it('a version-2 backup without calibTests imports in both modes', async () => {
      const { calibTests: _c, ...v2 } = full
      for (const mode of ['merge', 'replace'] as const) {
        const repo = freshRepo()
        await repo.importAll(v2, mode)
        expect(await repo.listCalibTests()).toEqual([])
      }
    })
    it('rejects malformed rows and imports nothing', async () => {
      const bad: unknown[] = [
        { ...t, kind: 'x' }, { ...t, status: 'x' }, { ...t, startBg: '8' }, { ...t, insulinId: 'nope' }, { ...t, units: NaN },
        { ...t, units: undefined }, { ...t, carbs: undefined }, { ...t, endBg: undefined },
        { ...t, status: 'void' }, { ...t, kind: 'basal' }, { ...t, dueAt: null }, { ...t, id: '' },
      ]
      for (const row of bad) {
        const repo = freshRepo()
        await expect(repo.importAll({ ...full, calibTests: [row as CalibRecord] }, 'replace')).rejects.toThrow('calibTests')
        expect(await repo.listDoses(0, Infinity)).toEqual([])
      }
      const good: CalibRecord[] = [
        t, { ...t, id: 'v', status: 'void', voidReason: 'low', endBg: undefined }, { ...t, id: 'r', status: 'running', endBg: undefined, finishedAt: undefined },
        { id: 'b', kind: 'basal', insulinId: 'aspart', startedAt: 1, dueAt: 2, startBg: 8, status: 'done', minBg: 7, maxBg: 9, finishedAt: 3 },
        { id: 'k', kind: 'correction', insulinId: 'regular', startedAt: 1, dueAt: 2, startBg: 12, units: 1, status: 'done', endBg: 9, finishedAt: 3 },
      ]
      const repo = freshRepo()
      await repo.importAll({ ...full, calibTests: good }, 'replace')
      expect(await repo.listCalibTests()).toHaveLength(5)
    })
    describe('早上不吃不打的测试', () => {
      const basal = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 7 }
      const dawn: CalibRecord = {
        id: 'd1', kind: 'dawn', insulinId: 'aspart', startedAt: 1000, dueAt: 2000, startBg: 6.1, readings: [6.7, 7.1, 9.4, 9.8],
        basal, status: 'done', finishedAt: 2100,
      }
      const { readings: _r, ...bare } = dawn
      it('导出再导入不变：做完的、进行中的、偏低停的、补记偏低的、有干扰的；第 1 步带着长效习惯', async () => {
        const rows: CalibRecord[] = [
          dawn, { ...bare, id: 'd2', status: 'running', finishedAt: undefined }, { ...bare, id: 'd3', status: 'void', voidReason: 'low' },
          { ...dawn, id: 'd4', status: 'void', voidReason: 'low', readings: [5, 3.8, 6, 6] }, { ...dawn, id: 'd5', status: 'void', voidReason: 'interfered' },
          { id: 'd6', kind: 'basal', insulinId: 'aspart', startedAt: 1, dueAt: 2, startBg: 8, status: 'done', minBg: 7, maxBg: 9, finishedAt: 3, basal },
        ]
        const from = freshRepo(), to = freshRepo()
        for (const row of rows) await from.saveCalibTest(row)
        const data = JSON.parse(JSON.stringify(await from.exportAll()))
        await to.importAll(data, 'replace')
        expect(await to.exportAll()).toEqual(await from.exportAll())
        expect(await to.listCalibTests()).toHaveLength(6)
      })
      it.each<[string, object]>([
        ['做完却没有读数', { readings: undefined }], ['只有 3 个', { readings: [6.7, 7.1, 9.4] }], ['有 5 个', { readings: [6.7, 7.1, 9.4, 9.8, 9] }],
        ['读数不是数', { readings: [6.7, 7.1, '9.4', 9.8] }], ['读数不是数组', { readings: { length: 4 } }],
        ['做完却没有长效习惯', { basal: undefined }], ['长效习惯不完整', { basal: { ...basal, times: [] } }],
        ['没做完的读数也要是数', { status: 'void', voidReason: 'low', readings: [null] }],
        ['没做完的长效习惯也要完整', { status: 'void', voidReason: 'low', basal: { insulinId: 'nope' } }],
      ])('%s，不导入', async (_, over) => {
        const repo = freshRepo()
        await expect(repo.importAll({ ...full, calibTests: [{ ...dawn, ...over } as CalibRecord] }, 'replace')).rejects.toThrow('calibTests')
        expect(await repo.listCalibTests()).toEqual([])
      })
    })
  })
})

describe('newId fallback', () => {
  it('returns a v4 uuid without crypto.randomUUID', async () => {
    const { newId } = await import('../../src/data/repo')
    vi.stubGlobal('crypto', {})
    try {
      const a = newId(), b = newId()
      expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(a).not.toBe(b)
    } finally { vi.unstubAllGlobals() }
  })

  describe('cgm', () => {
    it('putCgm counts new minutes, upserts, lists ascending', async () => {
      const repo = freshRepo()
      expect(await repo.putCgm([{ time: 120000, value: 6 }, { time: 60000, value: 5 }])).toBe(2)
      expect(await repo.putCgm([{ time: 60000, value: 5.5 }, { time: 180000, value: 7 }])).toBe(1)
      expect(await repo.listCgm(0, Infinity)).toEqual([
        { time: 60000, value: 5.5 }, { time: 120000, value: 6 }, { time: 180000, value: 7 },
      ])
      expect((await repo.listCgm(60000, 120000)).length).toBe(2)
    })
    it('deleteCgmBefore keeps time >= t', async () => {
      const repo = freshRepo()
      await repo.putCgm([{ time: 60000, value: 5 }, { time: 120000, value: 6 }, { time: 180000, value: 7 }])
      await repo.deleteCgmBefore(120000)
      expect((await repo.listCgm(0, Infinity)).map(p => p.time)).toEqual([120000, 180000])
    })
    it('clearCgm empties the table', async () => {
      const repo = freshRepo()
      await repo.putCgm([{ time: 60000, value: 5 }])
      await repo.clearCgm()
      expect(await repo.listCgm(0, Infinity)).toEqual([])
    })
    it('is not part of the backup, and a replace restore leaves it alone', async () => {
      const repo = freshRepo()
      await repo.putCgm([{ time: 60000, value: 5 }])
      expect(await repo.exportAll()).not.toHaveProperty('cgm')
      await repo.importAll(emptyData, 'replace')
      expect(await repo.listCgm(0, Infinity)).toEqual([{ time: 60000, value: 5 }])
    })
  })
})

describe('系数版本里的「早上会升」', () => {
  const version = { id: 'v', createdAt: 1, icr: 12, isf: 2.5, source: 'calibrated' as const }
  const data = (row: object) => ({ ...emptyData, paramVersions: [row] }) as BackupData

  it('导出再导入不变；没有 dawn 的旧备份照常导入', async () => {
    const a = freshRepo(), b = freshRepo()
    await a.importAll(data({ ...version, dawn: DAWN }), 'replace')
    const file = await a.exportAll()
    await b.importAll(JSON.parse(JSON.stringify(file)), 'replace')
    expect(await b.listParamVersions()).toStrictEqual([{ ...version, dawn: DAWN }])
    await b.importAll(data(version), 'replace')
    expect(await b.listParamVersions()).toStrictEqual([version])
  })

  it('不合格的整个拒绝，什么都不导入', async () => {
    const points = DAWN.points
    const withPoints = (p: unknown) => ({ ...version, dawn: { ...DAWN, points: p } })
    const bad: [string, object][] = [
      ['null', { ...version, dawn: null }],
      ['字符串', { ...version, dawn: 'x' }],
      ['数组', { ...version, dawn: [] }],
      ['没有 points', { ...version, dawn: { basal: DAWN_HABIT } }],
      ['points 不是数组', withPoints({})],
      ['point 是 null', withPoints([null, points[4]])],
      ['point 缺 left', withPoints([{ min: 480 }, points[4]])],
      ['left 是字符串', withPoints([{ min: 480, left: '3' }, points[4]])],
      ['min 不是有限数', withPoints([{ min: NaN, left: 3 }, points[4]])],
      ['只有一个时刻', withPoints([points[4]])],
      ['时刻没从早到晚', withPoints([points[1], points[0], points[4]])],
      ['时刻超出一天', withPoints([points[0], { min: 1440, left: 0 }])],
      ['数值变大', withPoints([{ min: 480, left: 1 }, { min: 540, left: 2 }, points[4]])],
      ['最后不是 0', withPoints([points[0], points[1]])],
      ['超过 4', withPoints([{ min: 480, left: 4.1 }, points[4]])],
      ['没有 basal', { ...version, dawn: { points } }],
      ['basal 缺单位', { ...version, dawn: { points, basal: { insulinId: 'glargineU300', times: ['08:00'] } } }],
      ['basal 时间不对', { ...version, dawn: { points, basal: { ...DAWN_HABIT, times: ['25:00'] } } }],
      ['basal 胰岛素不认识', { ...version, dawn: { points, basal: { ...DAWN_HABIT, insulinId: 'x' } } }],
      ['同时有早餐系数', { ...version, icrBreakfast: 9, dawn: DAWN }],
    ]
    for (const [name, row] of bad) {
      const repo = freshRepo()
      await repo.saveDose(dose('keep'))
      await expect(repo.importAll(data(row), 'replace'), name).rejects.toThrow('备份数据无效：paramVersions[0]')
      expect(await repo.listParamVersions()).toEqual([])
      expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['keep'])
    }
  })
})
