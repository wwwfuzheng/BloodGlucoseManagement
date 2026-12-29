import type { BgReading, CalibRecord, ParamVersion, TrialRecord } from '../data/schema'
import { newId, useRepository } from '../data/repo'
import { afternoonBasal, steadyBasal, steadySince } from '../engine/calibrate'
import { dawnState, type DawnState } from '../engine/dawnTest'
import { paramsOf } from '../engine/params'
import { breakfastReport, type BreakfastReport } from '../ui/breakfast'
import type { ReportInput } from '../ui/breakfastSamples'
import { dawnEvidence, dawnReport, type DawnReport } from '../ui/dawn'
import { usedReadings } from '../ui/reviewQueue'
import { buildReviewRow, firstLow, MATCH_MS, reviewTimes, type ReviewHistory, type ReviewRow } from '../ui/reviewEvidence'
import { useProfileStore } from './profile'

const MIN = 60_000
export async function readReviews(now: number) {
  const repo = useRepository()
  const trials = (await repo.listTrials()).filter(t => t.createdAt <= now)
  const from = (trials.filter(t => t.review || t.shadow).at(-1)?.createdAt ?? now) - 72 * 60 * MIN
  // 没有复盘也保留最长两个 30 天窗口内的手记风险。按本地日取边界。
  const firstDay = new Date(now)
  firstDay.setDate(firstDay.getDate() - 59)
  firstDay.setHours(0, 0, 0, 0)
  const [bg, doses, meals, exercises, tests] = await Promise.all([
    repo.listBg(Math.min(from, firstDay.getTime()), now),
    repo.listDoses(Math.min(from, steadySince(now)), now), // 没有复盘时 from 只到 72 小时前，看长效稳不稳要往前 5 天
    repo.listMeals(from, now), repo.listExercises(from, now), repo.listCalibTests(),
  ])
  const history: ReviewHistory = { bg, doses, meals, exercises }
  const rows: ReviewRow[] = [], comparison: ReviewRow[] = []
  for (const trial of trials) {
    if (trial.review?.actualBg !== undefined) {
      const row = buildReviewRow(trial, history, now)
      rows.push(row)
      comparison.push(row)
    } else if (trial.shadow) {
      const firstLowAt = firstLow(trial, history, now)
      if (firstLowAt !== undefined) comparison.push({
        trial, low: true, firstLowAt, quality: 'excluded', points: [], reasons: ['未完成复盘'],
      })
    }
  }
  return { trials, history, rows, comparison, tests }
}

export async function readReviewRows(now: number) {
  return (await readReviews(now)).comparison
}

/** readReviews 读出来的，推荐要用的几样 */
export interface ReviewData { trials: TrialRecord[]; history: ReviewHistory; rows: ReviewRow[]; tests: CalibRecord[] }

// 下面几个，页面显示和确认保存时重算都走这里，两边用的数据才一样。还没设置好时都没有

function reportInput({ trials, history, rows, tests }: ReviewData, versions: ParamVersion[], now: number): ReportInput | undefined {
  const { profile, params, targets } = useProfileStore()
  return profile && params && { trials, history, rows, tests, versions, profile, params: paramsOf(params), targets, now }
}

/** 启用了「早上会升」时没有：早餐和全天用同一个碳水系数 */
export function breakfastFrom(data: ReviewData, versions: ParamVersion[], now: number): BreakfastReport | undefined {
  const input = reportInput(data, versions, now)
  return input && !input.params.dawn ? breakfastReport(input) : undefined
}

/** 从日常早餐看「早上会升」该不该改小；没启用时没有 */
export function dawnReportFrom(data: ReviewData, versions: ParamVersion[], now: number): DawnReport | undefined {
  const input = reportInput(data, versions, now)
  return input?.params.dawn ? dawnReport(input) : undefined
}

/** 早上测试的结果，和现在能不能启用、该不该改 */
export function dawnStateFrom(data: ReviewData, versions: ParamVersion[], now: number): DawnState | undefined {
  const input = reportInput(data, versions, now)
  if (!input) return
  const { tests, params, history, profile: { basalHabit: habit } } = input
  return dawnState({
    tests, now, habit, current: params.dawn, afternoon: afternoonBasal(tests, now, habit),
    basalChanged: !steadyBasal(history.doses, habit, useProfileStore().catalog, now), ...dawnEvidence(input),
  })
}

export interface ReviewInput {
  id: string; dueAt: number; text: string; interfered: boolean
  reading?: BgReading; completed?: boolean; clearInterference?: boolean
  change?: NonNullable<TrialRecord['review']>['change']
  extra?: {time: number; value: number}[]
}

export class ReviewError extends Error {}
const changed = '这条待复盘已变化，未保存'
function checkValue(n: number) {
  if (!Number.isFinite(n) || n < 1.1 || n > 33.3) throw new ReviewError('血糖应在 1.1–33.3 之间')
}

/** 所有入口都按真实测量时间去重。补记其他时点时不代替主点，也不自动完成复盘。 */
export async function saveReview(input: ReviewInput, now: number) {
  const repo = useRepository()
  return repo.transaction(async () => {
    const trial = await repo.getTrial(input.id)
    const r = trial?.review
    if (!trial || !r || r.dueAt !== input.dueAt || r.dueAt > now || !!input.completed !== (r.actualBg !== undefined)) {
      throw new ReviewError(changed)
    }
    const hasMain = !!input.reading || !!input.text.trim()
    if (hasMain && input.completed) throw new ReviewError(changed)
    if (!hasMain && !input.extra?.length) throw new ReviewError('血糖应在 1.1–33.3 之间')

    async function record(time: number, value: number, source: BgReading['source'], selected?: BgReading) {
      checkValue(value)
      const minute = Math.floor(time / MIN) * MIN
      const sameMinute = await repo.listBg(minute, Math.min(now, minute + MIN - 1))
      if (selected) {
        const current = sameMinute.find(b => b.id === selected.id && b.time === time && b.value === value)
        if (!current || current.id === trial!.bgId || Math.abs(time - input.dueAt) > MATCH_MS) {
          throw new ReviewError('实测记录已变化，请重新核对')
        }
        return current
      }
      if (sameMinute.length) {
        const match = sameMinute.find(b => b.value === value)
        if (match && sameMinute.length === 1) return match
        throw new ReviewError('同一分钟已有其他读数，请先在记录里核对')
      }
      const reading: BgReading = { id: newId(), time, value, source }
      await repo.saveBg(reading)
      return reading
    }

    const allowed = reviewTimes(trial, now)
    for (const point of input.extra ?? []) {
      if (!allowed.includes(point.time)) throw new ReviewError('请只补记已经测过的时间')
      await record(point.time, point.value, 'manual')
    }
    if (!input.completed) {
      if (input.interfered || input.change) {
        r.interfered = true
        r.change = input.change ?? 'other'
      } else if (input.clearInterference) {
        delete r.change
        r.interfered = false
      }
    }
    if (!hasMain) {
      if (!input.completed) await repo.saveTrial(trial)
      return { completed: false }
    }
    const bg = await record(input.reading?.time ?? r.dueAt, input.reading?.value ?? Number(input.text), 'review', input.reading)
    if (usedReadings(await repo.listTrials())(bg)) throw new ReviewError('这次测量已用于另一条复盘，请核对时间')
    trial.review = {
      ...r, bgId: bg.id, measuredAt: bg.time, actualBg: bg.value, filledAt: now,
      interfered: !!(r.interfered || r.change),
    }
    await repo.saveTrial(trial)
    return { completed: true, time: bg.time }
  })
}
