import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import { useCgmStore } from '../../src/stores/cgm'
import { freshRepo } from '../helpers'

const NOW = new Date(2026, 11, 13, 14, 30).getTime()
const MIN = 60_000
const at = (h: number, m: number) => new Date(2026, 11, 13, h, m).getTime()
let cgm: ReturnType<typeof useCgmStore>

beforeEach(() => {
  setRepository(freshRepo())
  setActivePinia(createPinia())
  cgm = useCgmStore()
})

describe('useCgmStore', () => {
  it('imports two lines', async () => {
    const r = await cgm.importText('2026-12-13 14:00 6.0\n2026-12-13 14:05 6.2', NOW)
    expect(r).toEqual({ count: 2, added: 2, from: at(14, 0), to: at(14, 5), skipped: 0, future: 0, mgdl: false })
    expect(cgm.points.map(p => p.value)).toEqual([6, 6.2])
  })
  it('re-importing an overlapping paste counts only new minutes', async () => {
    await cgm.importText('2026-12-13 14:00 6.0\n2026-12-13 14:05 6.2', NOW)
    const r = await cgm.importText('2026-12-13 14:05 6.2\n2026-12-13 14:10 6.4', NOW)
    expect(r.count).toBe(2); expect(r.added).toBe(1)
    expect(await useRepository().listCgm(0, Infinity)).toHaveLength(3)
  })
  it('all-future paste stores nothing', async () => {
    const r = await cgm.importText('2026-12-13 16:00 6.0', NOW)
    expect(r).toMatchObject({ count: 0, added: 0, future: 1 })
    expect(r.from).toBeUndefined(); expect(r.to).toBeUndefined()
    expect(await useRepository().listCgm(0, Infinity)).toEqual([])
  })
  it('prunes readings older than 30 days on import', async () => {
    const repo = useRepository()
    await repo.putCgm([{ time: NOW - 31 * 24 * 60 * MIN, value: 5 }])
    await cgm.importText('2026-12-13 14:00 6.0', NOW)
    expect(await repo.listCgm(0, Infinity)).toEqual([{ time: at(14, 0), value: 6 }])
  })
  it('clear empties repo and points', async () => {
    await cgm.importText('2026-12-13 14:00 6.0', NOW)
    await cgm.clear()
    expect(cgm.points).toEqual([])
    expect(await useRepository().listCgm(0, Infinity)).toEqual([])
  })
  it('load excludes points older than 24 h', async () => {
    await useRepository().putCgm([{ time: NOW - 25 * 60 * MIN, value: 5 }, { time: NOW - 60 * MIN, value: 6 }])
    await cgm.load(NOW)
    expect(cgm.points.map(p => p.value)).toEqual([6])
  })
})
