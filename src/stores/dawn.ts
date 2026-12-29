import type { DawnAdvice } from '../engine/dawnReview'
import { givesMore, type DawnChange } from '../engine/dawnTest'
import { paramsOf } from '../engine/params'
import type { DawnRise, EpochMs } from '../engine/types'
import { useRepository } from '../data/repo'
import { RUNNING_TEXT } from '../ui/calibrate'
import type { DawnLess } from '../ui/dawn'
import { confirmLines, dawnAfter } from '../ui/dawnText'
import { dawnReportFrom, dawnStateFrom, readReviews } from './reviews'
import { useProfileStore, writeVersion } from './profile'

const CONFIRM = { enable: '已核对，启用', stop: '已核对，停用', raise: '已核对，保存', reduce: '已核对，保存' } as const
/** 启用、改大、改小、停用前的确认框，专项校准和复盘共用。title 是他点的那个按钮上的字；day 只看是哪一天。还没设置好时没有 */
export function dawnDialog(title: string, change: DawnChange | DawnLess, day: EpochMs) {
  const { profile: p, params, catalog, targets } = useProfileStore()
  if (!p || !params) return
  const { bolusInsulinId: insulinId, basalHabit, penStep, maxBolus } = p, from = paramsOf(params)
  return {
    title, confirmButtonText: CONFIRM[change.kind],
    message: confirmLines({
      from, to: dawnAfter(from, change), day, insulinId, observing: !!p.candidate, ctx: { catalog, targets, basalHabit, penStep, maxBolus },
    }).join('\n'),
  }
}

/** 照着改完以后的「早上会升」，停用时 dawn 是 undefined；没有可改的就没有 */
function nextDawn(next: DawnChange | DawnAdvice | undefined): { dawn: DawnRise | undefined } | undefined {
  if (!next || next.kind === 'keep' || next.kind === 'wait') return
  return { dawn: next.kind === 'stop' ? undefined : next.dawn }
}

/**
 * 按最新的记录重算，和他看着确认的一样才存成新版本；早餐系数和候选跟着清掉。要在调用方的事务里用。
 * 设置和版本整份比：别处换过版本、改过目标、开始了候选观察，都和确认时看到的不一样。
 */
export async function writeDawn(shown: DawnChange | DawnAdvice, from: 'tests' | 'review', now: EpochMs) {
  const repo = useRepository(), inUse = useProfileStore()
  const profile = await repo.getProfile()
  const params = profile && await repo.getParamVersion(profile.currentParamVersionId)
  const data = await readReviews(now), versions = await repo.listParamVersions()
  // 测试的剂量和结果都按开始时的系数算，没结束时不能多打；改小和停用随时可以
  if (givesMore(shown) && data.tests.some(t => t.status === 'running')) throw new Error(RUNNING_TEXT)
  const latest = from === 'tests' ? dawnStateFrom(data, versions, now)?.change : dawnReportFrom(data, versions, now)?.advice
  const next = nextDawn(latest)
  if (!profile || !params || !next || JSON.stringify([profile, params]) !== JSON.stringify([inUse.profile, inUse.params])
      || JSON.stringify(latest) !== JSON.stringify(shown)) throw new Error('记录已变化，请重新核对')
  return writeVersion(profile, {
    createdAt: now, icr: params.icr, isf: params.isf, icrBreakfast: undefined, dawn: next.dawn, source: 'calibrated',
  })
}
