import { floor1 } from '../engine/dawn'
import type { DawnRise } from '../engine/types'
import { dawnParts } from './paramText'

export interface ParamMeaningItem { name: string; value: string; unit: string; means: string; example: string; direction: string }

const r1 = (x: number) => Math.round(x * 10) / 10
/** 例子里的单位数取整：接近 40 克碳水、接近降 5 mmol/L，至少 1 单位 */
const wholeUnits = (amount: number, perUnit: number) => Math.max(1, Math.round(amount / perUnit))

/** 各个系数是什么意思。例子只用来说明数字，不是用药建议 */
export function paramMeaning(p: { icr: number; isf: number; icrBreakfast?: number; dawn?: DawnRise }): ParamMeaningItem[] {
  const mealUnits = wholeUnits(40, p.icr), corrUnits = wholeUnits(5, p.isf), to = 7.5
  /** 早餐系数或早上会升，两个不会同时有 */
  const morning: ParamMeaningItem[] = []
  if (p.icrBreakfast !== undefined) {
    const units = wholeUnits(40, p.icrBreakfast)
    morning.push({
      name: '早餐碳水系数', value: String(p.icrBreakfast), unit: '克/单位',
      means: `04:00–10:59 吃的，1 单位短效大约能抵 ${p.icrBreakfast} 克碳水。`,
      example: `比如早餐吃 ${r1(units * p.icrBreakfast)} 克碳水，算出来约 ${units} 单位。`,
      direction: '数字越小，同样的早餐算出来打得越多。',
    })
  }
  if (p.dawn) {
    const { from, to, total } = dawnParts(p.dawn.points)
    morning.push({
      name: '早上会升', value: `约 ${total}`, unit: 'mmol/L',
      means: `${from}–${to} 不吃不打也会升约 ${total}，预测会自动算上。`,
      // 和升多少一样往小取
      example: `比如 ${from} 打针，按敏感系数 ${p.isf} 算约多打 ${floor1(p.dawn.points[0]!.left / p.isf)} 单位，实际参考剂量还要先过低血糖校验。`,
      direction: '只能在专项校准里测，不能自己填。',
    })
  }
  return [
    {
      name: '碳水系数', value: String(p.icr), unit: '克/单位',
      means: `1 单位短效大约能抵 ${p.icr} 克碳水。`,
      example: `比如吃 ${r1(mealUnits * p.icr)} 克碳水，算出来约 ${mealUnits} 单位。`,
      direction: '数字越小，同一顿饭算出来打得越多。',
    },
    ...morning,
    {
      name: '敏感系数', value: String(p.isf), unit: 'mmol/L/单位',
      means: `1 单位短效大约让血糖降 ${p.isf}。`,
      example: `比如从 ${r1(to + corrUnits * p.isf).toFixed(1)} 降到 ${to}，算出来约 ${corrUnits} 单位。`,
      direction: '数字越小，血糖同样高时算出来打得越多。',
    },
  ]
}
