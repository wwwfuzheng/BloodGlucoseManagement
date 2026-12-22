import Dexie, { type Table } from 'dexie'
import type { CgmPoint } from '../engine/cgm'
import type {
  BgReading, CalibRecord, DoseRecord, ExerciseRecord, Food, MealRecord, Meta, ParamVersion, Profile, TrialRecord,
} from './schema'

export class AppDB extends Dexie {
  profile!: Table<Profile, string>
  paramVersions!: Table<ParamVersion, string>
  doses!: Table<DoseRecord, string>
  meals!: Table<MealRecord, string>
  bgReadings!: Table<BgReading, string>
  trials!: Table<TrialRecord, string>
  foods!: Table<Food, string>
  meta!: Table<Meta, string>
  exercises!: Table<ExerciseRecord, string>
  cgm!: Table<CgmPoint, number>
  calibTests!: Table<CalibRecord, string>

  constructor(name = 'bg-trial') {
    super(name)
    this.version(1).stores({
      profile: 'id',
      paramVersions: 'id, createdAt',
      doses: 'id, time',
      meals: 'id, time',
      bgReadings: 'id, time',
      trials: 'id, createdAt, review.dueAt',
      foods: 'id',
      meta: 'key',
    })
    this.version(2).stores({
      profile: 'id',
      paramVersions: 'id, createdAt',
      doses: 'id, time',
      meals: 'id, time',
      bgReadings: 'id, time',
      trials: 'id, createdAt, review.dueAt',
      foods: 'id',
      meta: 'key',
      exercises: 'id, time',
    })
    this.version(3).stores({
      profile: 'id',
      paramVersions: 'id, createdAt',
      doses: 'id, time',
      meals: 'id, time',
      bgReadings: 'id, time',
      trials: 'id, createdAt, review.dueAt',
      foods: 'id',
      meta: 'key',
      exercises: 'id, time',
      cgm: 'time',
    })
    this.version(4).stores({
      profile: 'id',
      paramVersions: 'id, createdAt',
      doses: 'id, time',
      meals: 'id, time',
      bgReadings: 'id, time',
      trials: 'id, createdAt, review.dueAt',
      foods: 'id',
      meta: 'key',
      exercises: 'id, time',
      cgm: 'time',
      calibTests: 'id, startedAt',
    })
  }
}
