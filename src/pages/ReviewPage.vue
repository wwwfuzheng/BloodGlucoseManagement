<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { showFailToast, showSuccessToast } from 'vant'
import { paramsOf } from '../engine/params'
import { formatHHmm, localDateKey, localTimeOn } from '../engine/time'
import { reviewStats, shouldOfferExitCalibration } from '../engine/review'
import { useRepository } from '../data/repo'
import type { CalibRecord, ParamVersion, TrialRecord } from '../data/schema'
import { useCalibrateStore } from '../stores/calibrate'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import { useReviewBadge } from '../stores/reviewBadge'
import PageHeader from '../components/ui/PageHeader.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import { useRoute, useRouter } from 'vue-router'
import { breakfastFrom, dawnReportFrom, readReviews, ReviewError, saveReview, type ReviewInput } from '../stores/reviews'
import { breakfastChange } from '../ui/breakfast'
import { dawnReportText, givesLess } from '../ui/dawn'
import { confirmLines, dawnAfter, ENDS_OBSERVING } from '../ui/dawnText'
import { breakfastDose, breakfastLine } from '../ui/paramText'
import type { ReviewHistory, ReviewRow } from '../ui/reviewEvidence'
import { DEFAULT_REVIEW_WINDOW, reviewHeadline } from '../ui/reviewInsights'
import { hasMealOrBolus, periodFacts } from '../ui/reviewPeriod'
import { quickMatches, usedReadings } from '../ui/reviewQueue'
import ReviewEntry from '../components/ReviewEntry.vue'
import ReviewInsights from '../components/ReviewInsights.vue'
import ParamMeaning from '../components/ParamMeaning.vue'
import BreakfastPanel from '../components/BreakfastPanel.vue'
import DawnPanel from '../components/DawnPanel.vue'
import CandidatePanel from '../components/CandidatePanel.vue'
import { useDataDialogs } from './settings/useDataDialogs'

const router = useRouter()
const route = useRoute()
const params = computed(() => route.query.tab === 'params')
const focus = computed(() => route.query.trial)
function switchTab(show: boolean) {
  void router.replace({ query: { ...route.query, tab: show ? 'params' : undefined } })
}

const profile = useProfileStore()
const records = useRecordsStore()
const reviews = useReviewBadge()
const calib = useCalibrateStore()
const PAGE_SIZE = 5
const limit = ref(PAGE_SIZE)
const due = shallowRef<TrialRecord[]>([])
const trials = shallowRef<TrialRecord[]>([])
const tests = shallowRef<CalibRecord[]>([])
const runningTest = computed(() => tests.value.find(t => t.status === 'running'))
const now = ref(Date.now())
const history = shallowRef<ReviewHistory>({ bg: [], doses: [], meals: [], exercises: [] })
const rows = shallowRef<ReviewRow[]>([])
const comparison = shallowRef<ReviewRow[]>([])
const versions = shallowRef<ParamVersion[]>([])
const completedLimit = ref(PAGE_SIZE)
function prioritized<T>(list: T[], id: (t: T) => string) {
  if (!focus.value) return list
  const first = list.find(t => id(t) === focus.value)
  return first ? [first, ...list.filter(t => t !== first)] : list
}
const ready = computed(() => quickMatches(trials.value, history.value, now.value, profile.targets.hypo))
const isUsed = computed(() => usedReadings(trials.value))
const ordered = computed(() => [...due.value].sort((a, b) => Number(ready.value.has(b.id)) - Number(ready.value.has(a.id))))
const readyId = computed(() => ordered.value.find(t => ready.value.has(t.id))?.id)
const visible = computed(() => prioritized(ordered.value, t => t.id).slice(0, limit.value))
const nextDue = computed(() => {
  let next: number | undefined
  for (const { review } of trials.value) {
    if (review && review.actualBg === undefined && review.dueAt > now.value && (next === undefined || review.dueAt < next)) {
      next = review.dueAt
    }
  }
  return next
})
const completed = computed(() => prioritized(rows.value, r => r.trial.id).slice(0, completedLimit.value))
const midnight = computed(() => localTimeOn(now.value, '00:00'))
const older = computed(() => due.value.filter(t => t.review!.dueAt < midnight.value))
const headline = computed(() => profile.profile && reviewHeadline(rows.value, profile.profile, now.value))
const lastLowAt = computed(() => profile.profile && periodFacts(
  trials.value, history.value.bg, profile.profile, profile.targets.hypo, now.value, DEFAULT_REVIEW_WINDOW,
).lastLowAt)
const stats = computed(() => reviewStats(rows.value.map(({ trial, quality }) => ({
  prediction: trial.prediction, review: { ...trial.review!, interfered: quality === 'excluded' },
}))))
const currentCount = computed(() => rows.value.filter(r => r.quality !== 'excluded' && hasMealOrBolus(r.trial)
  && r.trial.paramVersionId === profile.params?.id && r.trial.form.insulinId === profile.profile?.bolusInsulinId).length)
const remind = computed(() => shouldOfferExitCalibration(!!profile.profile?.calibrationMode, currentCount.value)
  && !rows.value.some(r => r.low && r.trial.paramVersionId === profile.params?.id))
const reviewData = computed(() => ({ trials: trials.value, history: history.value, rows: rows.value, tests: tests.value }))
// 启用了「早上会升」就只有它的，没启用就只有早餐系数的
const breakfast = computed(() => breakfastFrom(reviewData.value, versions.value, now.value))
const dawn = computed(() => dawnReportFrom(reviewData.value, versions.value, now.value))
/** 照早餐建议改完以后的系数，没有可改的就没有 */
const breakfastNext = computed(() => breakfast.value && profile.params && breakfastChange(breakfast.value.advice, paramsOf(profile.params)))
// 只是推荐起点时不提，免得天天提醒。近 14 天有低血糖时不会建议多打（tighten），不会和页面上方的低血糖提醒矛盾
const canCorrectBreakfast = computed(() => !!breakfastNext.value && breakfast.value?.advice.kind !== 'start')
const canReduceDawn = computed(() => !!dawn.value && givesLess(dawn.value.advice))
const busy = ref(false)
const state = ref<'loading' | 'ready' | 'error'>('loading')
const notice = ref('')

async function refresh() {
  const time = Date.now()
  if (state.value === 'error') state.value = 'loading'
  try {
    const [pending, data, stored, savedVersions] = await Promise.all([
      reviews.loadDue(time), readReviews(time), useRepository().getProfile(), useRepository().listParamVersions(),
    ])
    if (!pending) { state.value = 'error'; return }
    if (JSON.stringify(stored) !== JSON.stringify(profile.profile)) await profile.load()
    if (!profile.isSetup) { await router.replace('/setup'); return }
    now.value = time
    trials.value = data.trials
    tests.value = data.tests
    history.value = data.history
    due.value = pending
    rows.value = data.rows
    comparison.value = data.comparison
    versions.value = savedVersions
    state.value = 'ready'
  } catch {
    state.value = 'error'
  }
}
async function onVisible() {
  if (document.visibilityState !== 'visible' || busy.value || state.value === 'loading') return
  busy.value = true
  await refresh()
  busy.value = false
}
let timer: ReturnType<typeof setInterval>
onMounted(() => {
  document.addEventListener('visibilitychange', onVisible)
  void refresh()
  timer = setInterval(() => {
    const time = Date.now()
    const testDue = runningTest.value?.dueAt
    if (state.value === 'ready' && (localDateKey(now.value) !== localDateKey(time)
      || (nextDue.value !== undefined && nextDue.value <= time)
      || (testDue !== undefined && now.value < testDue && testDue <= time))) void onVisible()
  }, 15000)
})
onUnmounted(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})

const checkTime = (t: number) => `${localDateKey(t)} ${formatHHmm(t)}`
const displayTime = (t: number) => localDateKey(t) === localDateKey(now.value) ? '今天 ' + formatHHmm(t) : checkTime(t)
async function save(input: ReviewInput) {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  try {
    const time = Date.now()
    const saved = await saveReview(input, time)
    if (saved.completed) reviews.setCount(due.value.length - 1)
    notice.value = saved.time ? checkTime(saved.time) + ' 的复盘已完成'
      : input.completed ? '已补记其他时间的血糖' : '已补记血糖，待复盘仍保留'
    await records.refresh(time)
    await refresh()
  } catch (err) {
    showFailToast(err instanceof ReviewError ? err.message : '保存失败，请重试')
    if (err instanceof ReviewError) await refresh()
  } finally {
    busy.value = false
  }
}

// 从同一页的另一个标签点过来，按返回键还在这一页，确认框要算取消，不然按钮一直不能点
const beginDialog = useDataDialogs()
async function remove(scope: TrialRecord | 'older' | 'all') {
  if (busy.value) return
  const rows = scope === 'all' ? due.value : scope === 'older' ? older.value : [scope]
  const selected = rows.map(t => ({ id: t.id, dueAt: t.review!.dueAt }))
  if (!selected.length) return
  const range = scope === 'all' ? `全部 ${selected.length} 条待复盘（含未展开的）`
    : scope === 'older' ? `${localDateKey(midnight.value)} 以前到期的 ${selected.length} 条待复盘`
      : `核对时间为 ${checkTime(scope.review!.dueAt)} 的这条待复盘`
  busy.value = true
  try {
    const choice = await beginDialog()({
      title: '删除待复盘？', message: `将删除${range}。原试算、打针、饮食、运动和血糖记录都会保留。删除后无法撤销。`,
      confirmButtonText: '确认删除', confirmButtonColor: 'var(--c-hypo-text)',
    })
    if (choice !== 'confirm') return
    notice.value = ''
    const count = await useRepository().deleteDueReviews(selected, Date.now())
    if (count) {
      reviews.setCount(due.value.length - count)
      notice.value = `已删除 ${count} 条待复盘，原记录已保留`
    } else showFailToast('待复盘已变化，没有删除')
    await refresh()
  } catch {
    showFailToast('删除失败，请重试')
  } finally {
    busy.value = false
  }
}

async function adoptBreakfast() {
  const advice = breakfast.value?.advice, next = breakfastNext.value, current = profile.params
  if (busy.value || !advice || !next || !current) return
  const from = paramsOf(current)
  busy.value = true
  try {
    const choice = await beginDialog()({
      title: '保存早餐系数',
      message: [
        breakfastLine(from, next), breakfastDose(from, next), '全天碳水系数和敏感系数不变。', '请先和医生核对。',
        profile.profile?.candidate ? ENDS_OBSERVING : '',
      ].filter(Boolean).join('\n'),
      confirmButtonText: '已核对，保存',
    })
    if (choice !== 'confirm') return
    try {
      await calib.adoptBreakfast(advice, Date.now())
      showSuccessToast('已保存')
    } catch (e) { showFailToast(e instanceof Error ? e.message : '保存失败') }
    await refresh()
  } finally {
    busy.value = false
  }
}

/** 照复盘的建议把「早上会升」改小或停用 */
async function adoptDawn() {
  const report = dawn.value, p = profile.profile, current = profile.params
  if (busy.value || !report || !givesLess(report.advice) || !p || !current) return
  const { advice } = report, from = paramsOf(current)
  busy.value = true
  try {
    const choice = await beginDialog()({
      title: dawnReportText(report).action,
      message: confirmLines({
        from, to: dawnAfter(from, advice), day: Date.now(), insulinId: p.bolusInsulinId, observing: !!p.candidate,
        ctx: {
          catalog: profile.catalog, targets: profile.targets, basalHabit: p.basalHabit, penStep: p.penStep, maxBolus: p.maxBolus,
        },
      }).join('\n'),
      confirmButtonText: advice.kind === 'stop' ? '已核对，停用' : '已核对，保存',
    })
    if (choice !== 'confirm') return
    try {
      await calib.saveDawn(advice, 'review', Date.now())
      showSuccessToast('已保存')
    } catch (e) { showFailToast(e instanceof Error ? e.message : '保存失败') }
    await refresh()
  } finally {
    busy.value = false
  }
}

const delayHours = computed(() => Math.round(((profile.profile?.reviewDelayMin ?? 180) / 60) * 10) / 10)
const signed = (x: number) => (Math.abs(x) < 0.05 ? '0.0' : (x > 0 ? '+' : '') + x.toFixed(1))
</script>

<template>
  <main class="page review-page">
    <PageHeader title="复盘">
      <a class="calibrate-link" href="#/calibrate">专项校准</a>
    </PageHeader>

    <nav class="seg" aria-label="复盘和校准">
      <button type="button" :class="{ on: !params }" :aria-pressed="!params" @click="switchTab(false)">每日复盘</button>
      <button type="button" :class="{ on: params }" :aria-pressed="params" @click="switchTab(true)">我的系数</button>
    </nav>
    <p v-if="notice && !params" class="notice" role="status">{{ notice }}</p>
    <p v-if="state === 'loading'" role="status">正在读取复盘…</p>
    <div v-else-if="state === 'error'" class="card" role="alert">
      <p>复盘读取失败，请重试。</p>
      <van-button block @click="refresh">重试</van-button>
    </div>
    <template v-else>
      <template v-if="params">
        <ReviewInsights :rows="rows" :now="now" :trials="trials" :bg="history.bg"
          :ready-id="readyId" :pending-id="ordered[0]?.id">
          <section v-if="profile.params" class="card">
            <h2 class="section-title">现在用的系数</h2>
            <ParamMeaning :icr="profile.params.icr" :isf="profile.params.isf" :icr-breakfast="profile.params.icrBreakfast" :dawn="profile.params.dawn" />
            <p>复盘不会自动改系数。{{ profile.params.dawn ? '早上会升可以按下面的建议改小或停用' : '早餐系数可以按下面的建议订正' }}，其他系数在设置里改。改之前都请先和医生核对。</p>
            <a class="settings" href="#/settings?section=params">去设置查看系数版本</a>
          </section>
          <DawnPanel v-if="dawn" :report="dawn" :busy="busy || calib.busy" @adopt="adoptDawn" />
          <BreakfastPanel v-else-if="breakfast" :report="breakfast" :busy="busy || calib.busy" @adopt="adoptBreakfast" />
          <CandidatePanel v-if="profile.profile?.candidate" :rows="comparison" />
        </ReviewInsights>
      </template>
      <div v-show="!params" class="daily">
        <p v-if="lastLowAt != null" class="daily-risk" role="status">
          {{ displayTime(lastLowAt) }} 有低血糖记录。如果现在仍偏低，请先处理低血糖。请和医生核对记录。
          <a :href="'#/records?at=' + lastLowAt">去记录核对实测</a>
        </p>
        <p v-else-if="headline?.includes('低血糖')" class="daily-risk" role="status">{{ headline }}</p>
        <p v-else-if="remind">现用系数已积累 {{ currentCount }} 次有效复盘，请和医生核对系数和目标值。</p>
        <p v-else-if="rows.length" class="headline">{{ headline }}</p>
        <a v-if="runningTest" class="running-test" href="#/calibrate">专项测试{{ runningTest.dueAt <= now ? '已到时间' : '进行中' }} · {{ displayTime(runningTest.dueAt) }} 核对结果</a>
        <a v-if="profile.profile?.candidate" class="settings" href="#/review?tab=params">正在观察候选系数，查看对照</a>
        <a v-if="canCorrectBreakfast" class="settings" href="#/review?tab=params">早餐系数可以订正，去看看</a>
        <a v-if="canReduceDawn" class="settings" href="#/review?tab=params">「早上会升」可以改小，去看看</a>
        <div v-if="nextDue" class="next-review">
          <strong>下次核对 · {{ displayTime(nextDue) }}</strong>
          <p>{{ due.length ? '这条现在不用填' : '现在还没有待复盘的试算，不用提前填' }}，到时再看血糖仪上的实测值。</p>
        </div>
        <EmptyState v-if="!due.length && !nextDue" title="还没有待复盘的试算"
          :desc="`记录短效针或进餐后，约 ${delayHours} 小时会出现在这里。到时对照微泰 App 的历史曲线填写实际血糖。`" />
        <h2 v-if="due.length === 1" class="section-title single-task">待复盘 1 条</h2>
        <section v-else-if="due.length > 1" class="card queue">
          <h2 class="section-title">待复盘 {{ due.length }} 条</h2>
          <p>{{ focus ? '先看选中的试算。' : ready.size ? ready.size + ' 条已有实测，已放在前面。' : '按核对时间从近到远排列。' }}今天以前有 {{ older.length }} 条。清理只删待办，保留原记录。</p>
          <div class="actions">
            <van-button :disabled="busy || !older.length" @click="remove('older')">清理今天以前</van-button>
            <van-button :disabled="busy" @click="remove('all')">清理全部待复盘</van-button>
          </div>
        </section>
        <article v-for="t in visible" :key="t.id + ':' + t.review!.dueAt" class="card review-card" :class="{ focused: t.id === focus }">
          <h2 class="section-title">核对 {{ checkTime(t.review!.dueAt) }}</h2>
          <ReviewEntry :trial="t" :history="history" :now="now" :busy="busy" :is-used="isUsed" @save="save" @remove="remove" />
        </article>
        <div v-if="visible.length < due.length" class="more">
          <p>已显示 {{ visible.length }} 条，共 {{ due.length }} 条</p>
          <van-button block @click="limit += PAGE_SIZE">显示更多</van-button>
        </div>

        <section v-if="rows.length" class="completed" :class="{ pinned: completed[0]?.trial.id === focus }">
          <h2 class="section-title">已完成 · 可补记其他时间</h2>
          <details v-for="r in completed" :key="r.trial.id" :open="r.trial.id === focus" class="card">
            <summary>{{ checkTime(r.trial.createdAt) }} 试算<br>
              <span :class="{ low: r.low }">{{ r.low ? '曾有低血糖 · ' : '' }}{{ r.quality === 'excluded' ? '有干扰' : r.quality === 'standard' ? '普通' : '可供核对' }}</span>
            </summary>
            <ReviewEntry :trial="r.trial" :history="history" :now="now" :busy="busy" :completed="r" @save="save" />
          </details>
          <van-button v-if="completed.length < rows.length" block @click="completedLimit += PAGE_SIZE">更多已完成复盘</van-button>
        </section>

        <section v-if="!params" class="stats">
          <h3 class="section-title">历次统计（含所有系数版本）</h3>
          <p class="counts">已复盘 {{ stats.filled }} 次，有效 {{ stats.clean }} 次</p>
          <template v-if="stats.clean > 0">
            <div class="tiles">
              <div class="tile tile-clean"><div class="tile-label">有效复盘</div><div class="tile-value">{{ stats.clean }} 次</div></div>
              <div class="tile tile-mean"><div class="tile-label">平均误差</div><div class="tile-value">{{ signed(stats.meanError) }}</div></div>
              <div class="tile tile-mae"><div class="tile-label">平均绝对误差</div><div class="tile-value">{{ stats.mae.toFixed(1) }}</div></div>
            </div>
            <p>误差单位 mmol/L。正数表示实测高于预计，负数表示低于预计。</p>
          </template>
          <p v-else class="none">还没有有效复盘</p>
        </section>
      </div>
    </template>
  </main>
</template>

<style scoped>
.seg { margin: 8px 0 16px; }
a, summary { min-height: 48px; font-weight: 600; color: var(--c-primary-text); cursor: pointer; }
a { display: flex; align-items: center; }
.calibrate-link { padding: 6px 12px; border: 1px solid var(--c-field); border-radius: 12px; background: var(--c-card); text-decoration: none; }
.headline { margin-bottom: 16px; }
.daily-risk, .next-review, .running-test { padding: 12px 14px; border-radius: 14px; margin: 0 0 14px; background: var(--c-primary-bg); }
.daily-risk { order: -2; background: var(--c-hypo-bg); }
.daily-risk, .low { color: var(--c-hypo-text); font-weight: 600; }
.next-review strong { font-size: 19px; color: var(--c-primary-text); }
.next-review p { margin: 4px 0 0; }
.focused { box-shadow: 0 0 0 2px var(--c-primary); }
.daily { display: flex; flex-direction: column; }
.completed { margin-top: 20px; }
.completed.pinned { order: -1; margin: 0 0 14px; }
.completed details { margin: 10px 0; padding-block: 12px; }
summary span { font-size: 16px; margin-left: 20px; }
.section-title { margin: 0; }
p { margin: 6px 0; color: var(--c-text-2); }
.notice { padding: 10px 12px; color: var(--c-primary-text); background: var(--c-primary-bg); border-radius: var(--radius); }
.single-task { margin-bottom: 10px; }
.queue p { margin-bottom: 12px; }
.actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(135px, 100%), 1fr)); gap: 8px; }
.actions .van-button { padding: 6px; }
.review-card .section-title { color: var(--c-primary-text); }
.more { text-align: center; }
.stats { padding: 16px 0; }
.tiles { display: flex; gap: 8px; margin: 12px 0; flex-wrap: wrap; }
.tile { flex: 1 0 88px; background: var(--c-card); border-radius: var(--radius); box-shadow: var(--shadow-card); padding: 12px 6px; text-align: center; }
.tile-label { font-size: 16px; color: var(--c-text-2); }
.tile-value { margin-top: 4px; font-size: 20px; font-weight: 600; color: var(--c-text); }
</style>
