import { describe, it, expect } from 'vitest'
import Dexie from 'dexie'
import { AppDB } from '../../src/data/db'
import { DexieRepository } from '../../src/data/repo'
import { dose } from '../helpers'

describe('AppDB upgrade', () => {
  it('opens a version-1 database without losing data', async () => {
    const name = 't-' + crypto.randomUUID()
    const old = new Dexie(name)
    old.version(1).stores({
      profile: 'id', paramVersions: 'id, createdAt', doses: 'id, time', meals: 'id, time',
      bgReadings: 'id, time', trials: 'id, createdAt, review.dueAt', foods: 'id', meta: 'key',
    })
    await old.table('doses').put(dose('old', 1000))
    old.close()
    const repo = new DexieRepository(new AppDB(name))
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['old'])
    await repo.saveExercise({ id: 'e', time: 5, kind: 'walk', durationMin: 20, source: 'manual' })
    expect((await repo.listExercises(0, Infinity)).map(e => e.id)).toEqual(['e'])
  })
  it('opens a version-2 database without losing data', async () => {
    const name = 't-' + crypto.randomUUID()
    const old = new Dexie(name)
    old.version(2).stores({
      profile: 'id', paramVersions: 'id, createdAt', doses: 'id, time', meals: 'id, time',
      bgReadings: 'id, time', trials: 'id, createdAt, review.dueAt', foods: 'id', meta: 'key',
      exercises: 'id, time',
    })
    await old.table('doses').put(dose('old', 1000))
    await old.table('exercises').put({ id: 'e', time: 5, kind: 'walk', durationMin: 20, source: 'manual' })
    old.close()
    const repo = new DexieRepository(new AppDB(name))
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['old'])
    expect((await repo.listExercises(0, Infinity)).map(e => e.id)).toEqual(['e'])
    await repo.putCgm([{ time: 60000, value: 6 }])
    expect(await repo.listCgm(0, Infinity)).toEqual([{ time: 60000, value: 6 }])
  })
  it('opens a version-3 database without losing data', async () => {
    const name = 't-' + crypto.randomUUID()
    const old = new Dexie(name)
    old.version(3).stores({
      profile: 'id', paramVersions: 'id, createdAt', doses: 'id, time', meals: 'id, time',
      bgReadings: 'id, time', trials: 'id, createdAt, review.dueAt', foods: 'id', meta: 'key',
      exercises: 'id, time', cgm: 'time',
    })
    await old.table('doses').put(dose('old', 1000))
    await old.table('cgm').put({ time: 60000, value: 6 })
    old.close()
    const repo = new DexieRepository(new AppDB(name))
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['old'])
    expect(await repo.listCgm(0, Infinity)).toEqual([{ time: 60000, value: 6 }])
    expect(await repo.listCalibTests()).toEqual([])
  })
})
