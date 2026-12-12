import type { InsulinDef } from '../engine/types'

/** 下拉里用的短名：长效优先显示第一个商品名，其余去掉「胰岛素」 */
export function shortInsulinName(def: InsulinDef): string {
  if (def.role === 'basal' && def.brands) {
    const first = def.brands.split('、')[0].trim()
    if (first) return first
  }
  return def.name.replace('胰岛素', '').trim()
}
