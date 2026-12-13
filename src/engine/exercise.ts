import type { DoseEvent, EpochMs, ExerciseEvent, InsulinCatalog } from './types'
import { activity } from './insulinCurve'

const MIN = 60000

/**
 * 运动让胰岛素「更有效」的倍率系数：期间 / 结束后（每 60 分钟，时长封顶 postCapMin），回落时间常数 decayMin。
 * 擦地、椭圆机按强度（MET，Compendium of Physical Activities）在走路（约 3.5）和慢跑（约 7）之间线性取：
 * 擦地约 3.5，和走路一样；椭圆机中等强度约 5。
 */
export const EXERCISE = {
  during: { walk: 0.5, jog: 1.0, mop: 0.5, elliptical: 0.7 },
  post: { walk: 0.1, jog: 0.2, mop: 0.1, elliptical: 0.15 },
  postCapMin: 90, decayMin: 600, maxBoost: 2.0,
} as const
export const EXERCISE_SCALE = { low: 0.5, normal: 1.0, high: 1.5 } as const
export type ExerciseEffectLevel = keyof typeof EXERCISE_SCALE

/** t 时刻胰岛素作用的额外倍率（≥ 0）：每个事件先乘系数，求和后封顶 */
export function exerciseBoost(events: ExerciseEvent[], scale: number, t: EpochMs): number {
  let sum = 0
  for (const e of events) {
    const end = e.time + e.durationMin * MIN
    if (t < e.time) continue
    if (t < end) sum += EXERCISE.during[e.kind] * scale
    else {
      sum += EXERCISE.post[e.kind] * scale * Math.min(e.durationMin, EXERCISE.postCapMin) / 60
        * Math.exp(-(t - end) / MIN / EXERCISE.decayMin)
    }
  }
  return Math.min(sum, EXERCISE.maxBoost)
}

/** 从 from 到 t 的累计运动降糖量（≤ 0）；1 分钟中点法一次建表，t 取整分钟，超出范围取端点 */
export function exerciseEffectFn(a: {
  events: ExerciseEvent[]; scale: number; doses: DoseEvent[]; catalog: InsulinCatalog; isf: number
  from: EpochMs; spanMin: number
}): (t: EpochMs) => number {
  if (a.events.length === 0) return () => 0
  const n = Math.max(0, Math.ceil(a.spanMin))
  const cum = new Float64Array(n + 1)
  for (let k = 0; k < n; k++) {
    const m = a.from + (k + 0.5) * MIN
    let act = 0
    for (const d of a.doses) act += d.units * activity(a.catalog[d.insulinId].model, (m - d.time) / MIN)
    cum[k + 1] = cum[k] - a.isf * exerciseBoost(a.events, a.scale, m) * act
  }
  return t => cum[Math.min(n, Math.max(0, Math.round((t - a.from) / MIN)))]
}
