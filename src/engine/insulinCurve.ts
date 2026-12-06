import type { CurveModel, DoseEvent, EpochMs, InsulinCatalog, InsulinId } from './types'
import { INSULINS } from './insulins'

const MIN_MS = 60000

function expParams(tp: number, td: number) {
  const tau = tp * (1 - tp / td) / (1 - 2 * tp / td)
  const a = 2 * tau / td
  const S = 1 / (1 - a + (1 + a) * Math.exp(-td / tau))
  return { tau, a, S }
}

export function durationMin(model: CurveModel): number {
  return model.type === 'exponential' ? model.td : model.e
}

/** 归一化作用曲线，单位 1/分钟；t<0 或 t≥结束时为 0 */
export function activity(model: CurveModel, tMin: number): number {
  const end = durationMin(model)
  if (tMin < 0 || tMin >= end) return 0
  if (model.type === 'exponential') {
    const { tau, S } = expParams(model.tp, model.td)
    return (S / (tau * tau)) * tMin * (1 - tMin / model.td) * Math.exp(-tMin / tau)
  }
  const { r, p, e } = model
  const h = 1 / p
  if (tMin < r) return h * tMin / r
  if (tMin < p) return h
  return h * (e - tMin) / r
}

/** 剩余比例：t≤0 为 1，t≥结束为 0 */
export function iobFraction(model: CurveModel, tMin: number): number {
  if (tMin <= 0) return 1
  if (tMin >= durationMin(model)) return 0
  if (model.type === 'exponential') {
    const { tau, a, S } = expParams(model.tp, model.td)
    const t = tMin
    return 1 - S * (1 - a) * ((t * t / (tau * model.td * (1 - a)) - t / tau - 1) * Math.exp(-t / tau) + 1)
  }
  const { r, p, e } = model
  const h = 1 / p
  if (tMin < r) return 1 - h * tMin * tMin / (2 * r)
  if (tMin < p) return 1 - h * (r / 2 + (tMin - r))
  return h * (e - tMin) * (e - tMin) / (2 * r)
}

/** 参数合法返回 null，否则返回中文错误信息 */
export function validateCurve(model: CurveModel): string | null {
  if (model.type === 'exponential') {
    const { tp, td } = model
    if (!(tp > 0 && td > 0 && tp < td / 2)) return '峰值时间必须大于 0 且小于作用总时长的一半'
    return null
  }
  const { r, p, e } = model
  if (p !== 1440) return '平台结束时间必须为 1440 分钟（24 小时）'
  if (!(r > 0 && r <= p)) return '上升段时长必须大于 0 且不超过 1440 分钟'
  if (e - p !== r) return '下降段时长必须等于上升段时长（作用结束 − 平台结束 = 上升段）'
  return null
}

export function resolveCatalog(overrides?: Partial<Record<InsulinId, CurveModel>>): InsulinCatalog {
  const out = {} as InsulinCatalog
  for (const def of Object.values(INSULINS)) {
    const o = overrides?.[def.id]
    out[def.id] = o ? { ...def, model: o } : def
  }
  return out
}

/** 速效/短效（role=bolus）的剩余活性单位数 */
export function bolusIob(doses: DoseEvent[], catalog: InsulinCatalog, now: EpochMs): number {
  let sum = 0
  for (const d of doses) {
    const def = catalog[d.insulinId]
    if (def.role !== 'bolus' || d.time > now) continue
    sum += d.units * iobFraction(def.model, (now - d.time) / MIN_MS)
  }
  return sum
}

/** 胰岛素作用强度（U/h），按 basal/bolus 分别累加；from 到 to 含端点 */
export function activitySeries(
  doses: DoseEvent[], catalog: InsulinCatalog, from: EpochMs, to: EpochMs, stepMin: number,
): { t: EpochMs; basalUph: number; bolusUph: number }[] {
  const out: { t: EpochMs; basalUph: number; bolusUph: number }[] = []
  for (let t = from; t <= to; t += stepMin * MIN_MS) {
    let basalUph = 0, bolusUph = 0
    for (const d of doses) {
      const def = catalog[d.insulinId]
      const u = d.units * activity(def.model, (t - d.time) / MIN_MS) * 60
      if (def.role === 'basal') basalUph += u
      else bolusUph += u
    }
    out.push({ t, basalUph, bolusUph })
  }
  return out
}
