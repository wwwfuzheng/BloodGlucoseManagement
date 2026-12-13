import { defineStore } from 'pinia'
import type { EpochMs } from '../engine/types'
import { CGM, parseCgmText, type CgmPoint } from '../engine/cgm'
import { useRepository } from '../data/repo'

const MIN = 60_000

export interface CgmImportResult {
  count: number; added: number; from?: EpochMs; to?: EpochMs; skipped: number; future: number; mgdl: boolean
}

export const useCgmStore = defineStore('cgm', {
  state: () => ({ points: [] as CgmPoint[] }),
  actions: {
    async load(now: EpochMs) {
      this.points = await useRepository().listCgm(now - 1440 * MIN, now + CGM.futureToleranceMin * MIN)
    },
    async importText(text: string, now: EpochMs): Promise<CgmImportResult> {
      const { points, skipped, future, mgdl } = parseCgmText(text, now)
      if (points.length === 0) return { count: 0, added: 0, skipped, future, mgdl }
      const repo = useRepository()
      const added = await repo.putCgm(points)
      await repo.deleteCgmBefore(now - CGM.keepDays * 24 * 60 * MIN)
      await this.load(now)
      return {
        count: points.length, added, from: points[0].time, to: points[points.length - 1].time, skipped, future, mgdl,
      }
    },
    async clear() {
      await useRepository().clearCgm()
      this.points = []
    },
  },
})
