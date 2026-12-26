export interface ParamMeaningItem { name: string; value: string; unit: string; means: string; example: string; direction: string }

const r1 = (x: number) => Math.round(x * 10) / 10
/** 例子里的单位数取整：接近 40 克碳水、接近降 5 mmol/L，至少 1 单位 */
const wholeUnits = (amount: number, perUnit: number) => Math.max(1, Math.round(amount / perUnit))

/** 各个系数是什么意思。例子只用来说明数字，不是用药建议 */
export function paramMeaning(p: { icr: number; isf: number; icrBreakfast?: number }): ParamMeaningItem[] {
  const mealUnits = wholeUnits(40, p.icr), corrUnits = wholeUnits(5, p.isf), to = 7.5
  const breakfast: ParamMeaningItem[] = []
  if (p.icrBreakfast !== undefined) {
    const units = wholeUnits(40, p.icrBreakfast)
    breakfast.push({
      name: '早餐碳水系数', value: String(p.icrBreakfast), unit: '克/单位',
      means: `04:00–10:59 吃的，1 单位短效大约能抵 ${p.icrBreakfast} 克碳水。`,
      example: `比如早餐吃 ${r1(units * p.icrBreakfast)} 克碳水，算出来约 ${units} 单位。`,
      direction: '数字越小，同样的早餐算出来打得越多。',
    })
  }
  return [
    {
      name: '碳水系数', value: String(p.icr), unit: '克/单位',
      means: `1 单位短效大约能抵 ${p.icr} 克碳水。`,
      example: `比如吃 ${r1(mealUnits * p.icr)} 克碳水，算出来约 ${mealUnits} 单位。`,
      direction: '数字越小，同一顿饭算出来打得越多。',
    },
    ...breakfast,
    {
      name: '敏感系数', value: String(p.isf), unit: 'mmol/L/单位',
      means: `1 单位短效大约让血糖降 ${p.isf}。`,
      example: `比如从 ${r1(to + corrUnits * p.isf).toFixed(1)} 降到 ${to}，算出来约 ${corrUnits} 单位。`,
      direction: '数字越小，血糖同样高时算出来打得越多。',
    },
  ]
}
