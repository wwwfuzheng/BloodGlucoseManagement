import { showSuccessToast } from 'vant'
import { INSULINS } from '../../engine/insulins'
import type { InsulinId } from '../../engine/types'

export const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
export const parse = (s: string): number => (s.trim() === '' ? NaN : Number(s))
export const saved = () => showSuccessToast('已保存')
export const insLabel = (id: InsulinId) => { const d = INSULINS[id]; return d.brands ? `${d.name}（${d.brands}）` : d.name }
