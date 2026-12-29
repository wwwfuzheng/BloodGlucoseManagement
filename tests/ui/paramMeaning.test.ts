import { describe, expect, it } from 'vitest'
import { paramMeaning } from '../../src/ui/paramMeaning'
import type { DawnRise } from '../../src/engine/types'
import { DAWN, DAWN_HABIT } from '../helpers'

describe('系数的意思', () => {
  it('写出单位、1 单位代表什么、用自己的系数算的例子和变小的后果', () => {
    const [icr, isf] = paramMeaning({ icr: 10, isf: 2.5 })
    expect(icr).toEqual({
      name: '碳水系数', value: '10', unit: '克/单位', means: '1 单位短效大约能抵 10 克碳水。',
      example: '比如吃 40 克碳水，算出来约 4 单位。', direction: '数字越小，同一顿饭算出来打得越多。',
    })
    expect(isf).toEqual({
      name: '敏感系数', value: '2.5', unit: 'mmol/L/单位', means: '1 单位短效大约让血糖降 2.5。',
      example: '比如从 12.5 降到 7.5，算出来约 2 单位。', direction: '数字越小，血糖同样高时算出来打得越多。',
    })
  })
  it('系数带小数时例子也对得上', () => {
    const [icr, isf] = paramMeaning({ icr: 12.5, isf: 1.9 })
    expect(icr!.example).toBe('比如吃 37.5 克碳水，算出来约 3 单位。')
    expect(isf!.example).toBe('比如从 13.2 降到 7.5，算出来约 3 单位。')
  })
  it('能填的最小、最大系数都给出整数单位的例子', () => {
    for (const icr of [2, 7.3, 25, 50]) {
      const m = paramMeaning({ icr, isf: 2 })[0]!.example.match(/吃 ([\d.]+) 克碳水，算出来约 (\d+) 单位/)!
      expect(Number(m[2])).toBeGreaterThanOrEqual(1)
      expect(Number(m[1])).toBeCloseTo(Number(m[2]) * icr, 1)
    }
    for (const isf of [0.5, 1.1, 4.4, 10]) {
      const m = paramMeaning({ icr: 10, isf })[1]!.example.match(/从 ([\d.]+) 降到 7.5，算出来约 (\d+) 单位/)!
      expect(Number(m[2])).toBeGreaterThanOrEqual(1)
      expect(Number(m[1]) - 7.5).toBeCloseTo(Number(m[2]) * isf, 1)
    }
  })
  it('设了早餐系数时在两项中间多一项，写明时段', () => {
    const none = { icr: 12, isf: 2.5, icrBreakfast: undefined }
    const items = paramMeaning({ ...none, icrBreakfast: 9 })
    expect(items.map(i => i.name)).toEqual(['碳水系数', '早餐碳水系数', '敏感系数'])
    expect(items[1]).toEqual({
      name: '早餐碳水系数', value: '9', unit: '克/单位', means: '04:00–10:59 吃的，1 单位短效大约能抵 9 克碳水。',
      example: '比如早餐吃 36 克碳水，算出来约 4 单位。', direction: '数字越小，同样的早餐算出来打得越多。',
    })
    expect(paramMeaning(none)).toHaveLength(2)
  })
  it('启用了早上会升时，在两项中间写它，代替早餐系数', () => {
    const dawn: DawnRise = { basal: DAWN_HABIT, points: [{ min: 485, left: 3 }, { min: 600, left: 1.8 }, { min: 720, left: 0 }] }
    const items = paramMeaning({ icr: 12.5, isf: 2.5, dawn })
    expect(items.map(i => i.name)).toEqual(['碳水系数', '早上会升', '敏感系数'])
    expect(items[1]).toEqual({
      name: '早上会升', value: '约 3.0', unit: 'mmol/L', means: '8:05–12:00 不吃不打也会升约 3.0，预测会自动算上。',
      example: '比如 8:05 打针，按敏感系数 2.5 算约多打 1.2 单位，实际参考剂量还要先过低血糖校验。',
      direction: '只能在专项校准里测，不能自己填。',
    })
    // 3.7 ÷ 2.5 = 1.48，往小取
    expect(paramMeaning({ icr: 12.5, isf: 2.5, dawn: DAWN })[1]!.example).toContain('约多打 1.4 单位')
    expect(paramMeaning({ icr: 12.5, isf: 2.5, dawn: undefined })).toHaveLength(2)
  })
})
