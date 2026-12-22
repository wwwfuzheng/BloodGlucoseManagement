import { useRepository } from '../data/repo'
import type { BgReading, TrialRecord } from '../data/schema'
import { firstLow, matchingReadings } from '../ui/reviewEvidence'
import { quickMatches } from '../ui/reviewQueue'
import { readReviews, ReviewError, saveReview } from './reviews'

export interface QuickReview { trial: TrialRecord; reading: BgReading }
export interface ReviewPrompt { matches: TrialRecord[]; low: boolean; lowReading?: BgReading; quick?: QuickReview }

/** 先查到期待办。没有需要核对的试算时，普通记血糖不必加载整段历史。 */
export async function readQuickReview(reading: BgReading, now: number, hypo: number): Promise<ReviewPrompt | undefined> {
  const repo = useRepository()
  // 待办与设置互不依赖。即使其中一项读取失败，也按所有已知的低血糖线提醒。
  const [due, stored] = await Promise.allSettled([repo.listDueReviews(now), repo.getProfile()])
  const matches = due.status === 'fulfilled'
    ? due.value.filter(t => t.review && matchingReadings(t, [reading], now).length) : []
  const threshold = stored.status === 'fulfilled' ? Math.max(hypo, stored.value?.targets.hypo ?? hypo) : hypo
  if (reading.value < threshold || matches.some(t => reading.value < t.targets.hypo)) {
    return { matches, low: true, lowReading: reading }
  }
  const [trial] = matches
  if (!trial || stored.status === 'rejected') return

  const { trials, history } = await readReviews(now)
  const low = matches.some(t => {
    const targets = { ...t.targets, hypo: Math.max(t.targets.hypo, threshold) }
    return firstLow({ ...t, targets }, history, now) !== undefined
  })
  if (low || matches.length !== 1) return { matches, low }
  const current = quickMatches(trials, history, now, threshold).get(trial.id)
  if (!current || current.id !== reading.id || current.time !== reading.time || current.value !== reading.value) {
    return { matches, low }
  }
  return { matches, low, quick: { trial, reading: current } }
}

/** 提示与点击之间可能修改、清理或导入记录。事务内重新匹配，再核对用户看到的整份快照。 */
export async function confirmQuickReview(shown: QuickReview, now: number, hypo: number) {
  const repo = useRepository()
  return repo.transaction(async () => {
    const prompt = await readQuickReview(shown.reading, now, hypo)
    if (prompt?.low) throw new ReviewError('记录有变化，这段时间有低血糖记录，请先核对。')
    const current = prompt?.quick
    if (!current || JSON.stringify(current) !== JSON.stringify(shown)) {
      throw new ReviewError('记录有变化，请到复盘页重新核对。')
    }
    return saveReview({
      id: current.trial.id, dueAt: current.trial.review!.dueAt, reading: current.reading, text: '', interfered: false,
    }, now)
  })
}
