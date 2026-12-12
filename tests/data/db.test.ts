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
})
