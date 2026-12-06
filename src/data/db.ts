import Dexie, { type Table } from 'dexie'
import type {
  BgReading, DoseRecord, Food, MealRecord, Meta, ParamVersion, Profile, TrialRecord,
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
  }
}
