import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import { useRecordsStore } from '../../src/stores/records'
import { freshRepo } from '../helpers'

const now = new Date(2026, 0, 5, 12, 0, 50).getTime()
const reading = { time: now - 40_000, value: 6.3, source: 'manual' as const }

beforeEach(() => {
  setRepository(freshRepo())
  setActivePinia(createPinia())
})

describe('同一分钟内的手记血糖', () => {
  it('并发写入相同数值也只保存一次，隔一分钟允许相同值', async () => {
    const records = useRecordsStore()
    const results = await Promise.all([records.addUniqueBg(reading, now), records.addUniqueBg({ ...reading, time: now }, now)])
    expect(results.map(r => r.status).sort()).toEqual(['added', 'exists'])
    expect(results[0].bg.id).toBe(results[1].bg.id)
    await records.addUniqueBg({ ...reading, time: now - 60_000 }, now)
    expect(await useRepository().listBg(0, now)).toHaveLength(2)
  })
  it('不同值要本人确认，确认后再次核对是否重复', async () => {
    const records = useRecordsStore()
    await records.addUniqueBg(reading, now)
    const later = { ...reading, value: 6.8, time: now }
    expect((await records.addUniqueBg(later, now)).status).toBe('conflict')
    expect(records.bg).toHaveLength(1)
    await useRepository().saveBg({ ...later, id: 'elsewhere' })
    expect((await records.addUniqueBg(later, now, true)).status).toBe('exists')
    expect(await useRepository().listBg(0, now)).toHaveLength(2)
  })
})
