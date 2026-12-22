import { AppDB } from '../src/data/db'
import { DexieRepository } from '../src/data/repo'
import type { BackupData, DoseRecord } from '../src/data/schema'

export function freshRepo(): DexieRepository {
  return new DexieRepository(new AppDB('t-' + crypto.randomUUID()))
}

export function dose(id: string, time = 1000): DoseRecord {
  return { id, time, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }
}

export const emptyData: BackupData = {
  paramVersions: [], doses: [], meals: [], bgReadings: [], trials: [], foods: [], exercises: [], calibTests: [],
}
