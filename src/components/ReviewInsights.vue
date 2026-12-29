<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useRepository } from '../data/repo'
import type { BgReading, ParamVersion, TrialRecord } from '../data/schema'
import { INSULINS } from '../engine/insulins'
import { formatHHmm, localDateKey } from '../engine/time'
import { useProfileStore } from '../stores/profile'
import type { ReviewRow } from '../ui/reviewEvidence'
import { DEFAULT_REVIEW_WINDOW, REVIEW_WINDOWS, reviewInsights, type ReviewWindow } from '../ui/reviewInsights'
import { dailyTrends, type DailyTrend } from '../ui/dailyTrends'
import { periodFacts } from '../ui/reviewPeriod'
import ReviewChart from './ReviewChart.vue'
import { paramSummary } from '../ui/paramText'
import { paramsOf } from '../engine/params'

const props = defineProps<{
  rows: ReviewRow[]; now: number; trials?: TrialRecord[]; bg?: BgReading[]
  readyId?: string; pendingId?: string
}>()
const store = useProfileStore()
const days = ref<ReviewWindow>(DEFAULT_REVIEW_WINDOW)
const report = computed(() => store.profile && reviewInsights(
  props.rows, store.profile, props.now, days.value, store.params?.icrBreakfast !== undefined,
))
const facts = computed(() => store.profile && periodFacts(
  props.trials ?? props.rows.map(r => r.trial), props.bg ?? [], store.profile, store.targets.hypo, props.now, days.value,
))
const hasLow = computed(() => !!(report.value?.low || report.value?.otherLow || facts.value?.lowCount))
const meals = computed(() => store.profile
  ? dailyTrends(props.rows, store.profile, props.now, days.value, hasLow.value, facts.value?.previousLow)
  : [])
const statusText: Record<DailyTrend['status'], string> = {
  few: '记录不足', high: '实测都高于预计', low: '实测都低于预计', mixed: '偏差不一致', close: '与预计较接近', risk: '先核对低血糖',
}
const next = computed(() => {
  const changed = meals.value.filter(m => m.status === 'high' || m.status === 'low')
  if (changed.length) return {
    title: changed.map(m => m.label).join('、') + '多次偏离预计',
    action: '先检查饭量、进餐时间和漏记的情况。请带上记录和医生核对系数。', check: true,
  }
  if (report.value?.signals.length) return {
    title: '作用末期多次偏离预计', action: report.value.signals.join(' '), check: true,
  }
  if (store.profile?.candidate) return {
    title: '正在观察候选系数', action: '照常试算和复盘。上面可查看对照，试算仍用现有系数。',
  }
  if (props.readyId) return { title: '已有实测可以核对', action: '看一下测量时间和原计划，确认后就能完成复盘。' }
  if (meals.value.every(m => m.status === 'few')) return {
    title: '正在积累记录', action: '照常记录就好，不用专门做测试。每餐至少有 3 天可比较的记录，才显示这顿饭的变化。',
  }
  return { title: '继续照常记录', action: '先看各餐的差距和次数。有疑问请和医生核对。' }
})
const groups = computed(() => report.value ? [
  { title: '按餐次看', items: report.value.meals, note: '按计划吃饭的时间分早、午、晚餐和加餐。' },
  { title: '按时间看', items: report.value.times, note: '从试算时算起，每个实测点都计入。作用末期按当时的短效时长单列。' },
  { title: '看吃饭和运动', items: report.value.contexts, note: '按计划的吸收速度和运动分别统计。同一次可出现在两组，不能据此认定原因。' },
] : [])

const showChart = ref(false)
function toggleChart(e: Event) {
  showChart.value = (e.currentTarget as HTMLDetailsElement).open
}

const versions = shallowRef(new Map<string, ParamVersion>())
watch(() => store.params?.id, async (_, __, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  try {
    const list = await useRepository().listParamVersions()
    if (!stale) versions.value = new Map(list.map(v => [v.id, v]))
  } catch {
    if (!stale) versions.value = new Map()
  }
}, { immediate: true })

function versionLabel(id: string, latest: number) {
  const v = versions.value.get(id)
  if (!v) return '最近试算 ' + localDateKey(latest) + ' ' + formatHHmm(latest)
  return localDateKey(v.createdAt) + ' ' + formatHHmm(v.createdAt) + ' 保存的系数'
}

function direction(mean: number) {
  if (Math.abs(mean) < 0.05) return '平均持平'
  return (mean > 0 ? '高约 ' : '低约 ') + Math.abs(mean).toFixed(1)
}
</script>

<template>
  <!-- 低血糖提醒永远在最前，其次是插槽里的系数，最后才是统计 -->
  <div v-if="report && store.profile && facts" class="insights">
    <section v-if="hasLow" class="card risk" role="status">
      <strong>近 {{ days }} 天出现过低血糖，请先和医生核对</strong>
      <p v-if="facts.lastLowAt !== undefined">有 {{ facts.lowCount }} 条实测低于当前或试算时的低血糖线，最近一次是 {{ localDateKey(facts.lastLowAt).slice(5) }} {{ formatHHmm(facts.lastLowAt) }}。未复盘的实测也会检查。</p>
      <p v-if="report.low">现用系数下有 {{ report.low }} 次复盘出现低血糖，其中 {{ report.excludedLow }} 次有干扰。</p>
      <p v-if="report.missed">有 {{ report.missed }} 次，原预测到当时还没提示低血糖。</p>
      <p v-if="report.otherLow">其他系数或针型下有 {{ report.otherLow }} 次复盘出现低血糖。</p>
      <p>本期暂停三餐趋势判断，不能只看平均误差。</p>
      <a :href="facts.lastLowAt !== undefined ? '#/records?at=' + facts.lastLowAt : '#/records'">去记录核对实测</a>
    </section>
    <slot />
    <section class="card">
      <h2 class="section-title">原来的预测准吗？</h2>
      <div class="seg" role="group" aria-label="按试算日期查看">
        <button v-for="n in REVIEW_WINDOWS" :key="n" type="button" :class="{ on: days === n }"
          :aria-pressed="days === n" @click="days = n">近 {{ n }} 天</button>
      </div>
      <p v-if="hasLow" class="risk-note">近 {{ days }} 天出现过低血糖，先看最上面的提醒。这段时间不判断三餐变化。</p>
      <div v-else class="next-step" :class="{ hint: next.check }" role="status">
        <strong>{{ next.title }}</strong>
        <p>{{ next.action }}</p>
        <a v-if="next.check" href="#/records">去核对原记录</a>
        <a v-else-if="readyId" :href="'#/review?trial=' + encodeURIComponent(readyId)">去核对已记的血糖</a>
        <a v-else-if="pendingId" :href="'#/review?trial=' + encodeURIComponent(pendingId)">去填复盘</a>
      </div>

      <p class="scope">现用系数 · {{ INSULINS[store.profile.bolusInsulinId].name }}</p>
      <div class="counts">
        <div><strong>{{ facts.trials }} 次</strong>试算</div>
        <div><strong>{{ report.total }} 次</strong>已复盘</div>
        <div><strong>{{ report.strong }} 次</strong>可供核对</div>
      </div>
      <div v-if="report.summary.count" class="main-result">
        <strong>平均相差约 {{ report.summary.mae.toFixed(1) }} mmol/L</strong>
        <p>{{ report.summary.count }} 次复盘，<template v-if="Math.abs(report.summary.mean) < 0.05">实测与预计平均持平。</template>
          <template v-else>实测平均比预计{{ direction(report.summary.mean) }} mmol/L。</template>
        </p>
      </div>
      <p v-else>这段时间还没有可比较的复盘。</p>
      <template v-if="!hasLow">
        <h3>三餐对照</h3>
        <p class="note">只看相同设置下，试算约 {{ store.profile.reviewDelayMin / 60 }} 小时后的可靠实测。</p>
        <div v-for="m in meals" :key="m.label" class="meal-line" :class="m.status">
          <div class="meal-name"><strong>{{ m.label }}</strong><span>{{ m.count }} 次</span><b>{{ statusText[m.status] }}</b></div>
          <p v-if="m.mae !== undefined">本期平均相差约 {{ m.mae.toFixed(1) }} mmol/L</p>
          <p v-if="m.previous" class="previous">前 {{ days }} 天有 {{ m.previous.count }} 次，平均相差约 {{ m.previous.mae.toFixed(1) }} mmol/L</p>
        </div>
        <details>
          <summary>为什么有的餐次记录不足？</summary>
          <p>每餐分别看不同日期的记录。需要原计划、打针和血糖都能核对，当前系数、针型、计算设置和核对时间一致。漏记、额外加餐、上一针还有作用或运动等都可能影响判断。</p>
          <p>同一餐至少有 3 天可比较，才描述这段时间的偏差。实测都在预计上下 2 mmol/L 以内时显示较接近，都超过这个差距且方向相同时才提示偏高或偏低。</p>
          <p>前后两段都有足够记录，才列出上期数值。发现低血糖时优先核对风险。这些差距只能说明记录的情况，不能直接用来改剂量。</p>
        </details>
      </template>

      <h3 v-if="report.total">详细统计</h3>
      <p v-if="report.total">普通 {{ report.standard }} 次，有干扰 {{ report.excluded }} 次。可供核对和普通记录计入平均值。</p>
      <p v-if="report.reasons.length">还要留意这些情况。{{ report.reasons.join('、') }}。</p>
      <p v-if="report.total">这些差距只能说明记录的情况，不能直接用来改剂量。{{ store.params?.dawn ? '「早上会升」' : '早餐系数' }}看上面的建议，改哪个系数都请先和医生核对。</p>
      <template v-if="report.summary.count">
        <details v-for="group in groups" :key="group.title">
          <summary>{{ group.title }}</summary>
          <p>{{ group.note }}</p>
          <table>
            <caption>平均差值，单位 mmol/L</caption>
            <thead><tr><th>分组</th><th>次数</th><th>相差</th><th>实测比预计</th></tr></thead>
            <tbody>
              <tr v-for="item in group.items" :key="item.label">
                <th scope="row">{{ item.label }}</th>
                <td>{{ item.count }}</td>
                <td>{{ item.count ? '约 ' + item.mae.toFixed(1) : '—' }}</td>
                <td>{{ item.count ? direction(item.mean) : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </details>
        <details @toggle="toggleChart">
          <summary>看预测和实测对照图</summary>
          <p>每个点是一次复盘，越靠近斜线，预计和实测越接近。</p>
          <ReviewChart v-if="showChart" :pairs="report.pairs" />
        </details>
        <details>
          <summary>这些数字怎么算？</summary>
          <p>按本地试算日期统计，含今天。试算次数包含记录了短效或进餐的试算，清理待办后仍保留。只和当时的预测比。有干扰的复盘不算入平均值，低血糖仍单独提醒。</p>
          <p>每次复盘只算本人核对的那一次血糖。补记的其他时间点只在「按时间看」里统计。</p>
          <p>「相差」把每次的差距取正数再平均。「实测比预计」先用实测减去预计，再平均，高低可能抵消。</p>
          <p>记录完整、没有明显干扰的可供核对。普通记录可能有运动、上一针还有作用等情况，只供参考。</p>
        </details>
      </template>

      <details v-if="report.history.length">
        <summary>同期的其他系数或针型</summary>
        <p>各组分开统计。进餐和运动可能不同，不能只凭误差大小选系数。</p>
        <div v-for="h in report.history" :key="h.key" class="history">
          <strong>{{ INSULINS[h.insulinId].name }}</strong>
          <p>{{ versionLabel(h.paramVersionId, h.latest) }}</p>
          <p v-if="versions.has(h.paramVersionId)">{{ paramSummary(paramsOf(versions.get(h.paramVersionId)!)) }}</p>
          <p v-if="h.count">{{ h.count }} 次可比较，平均相差约 {{ h.mae.toFixed(1) }} mmol/L。</p>
          <p v-else>还没有可比较的复盘。</p>
          <p v-if="h.low" class="low">{{ h.low }} 次复盘出现低血糖。</p>
        </div>
      </details>
    </section>
  </div>
</template>

<style scoped>
.section-title { margin: 0 0 12px; }
p { color: var(--c-text-2); margin: 6px 0; }
.scope { margin-top: 14px; font-weight: 600; color: var(--c-text); }
h3 { margin: 18px 0 4px; font-size: 18px; }
.next-step { padding: 14px; margin-block: 14px; border-radius: 12px; color: var(--c-primary-text); background: var(--c-primary-bg); }
.next-step strong { font-size: 19px; }
.next-step p { margin-bottom: 0; color: var(--c-text); }
.next-step a { display: flex; align-items: center; min-height: 48px; font-weight: 600; color: inherit; }
.note, .meal-line p { font-size: 16px; }
.meal-line { padding: 10px 0; border-top: 1px solid var(--c-border); }
.meal-name { display: grid; align-items: center; grid-template-columns: auto 1fr auto; gap: 12px; }
.meal-name span, .few b { font-size: 16px; color: var(--c-text-2); font-weight: 400; }
.meal-name b { font-size: 16px; }
.high b, .low b { color: var(--c-low-text); }
.close b { color: var(--c-ok-text); }
.meal-line p { margin: 4px 0 0; }
.main-result { padding: 12px 0; margin-block: 10px; text-align: center; border-block: 1px solid var(--c-border); }
.main-result strong { font-size: 19px; }
.risk { background: var(--c-hypo-bg); }
.risk, .risk p, .history .low { color: var(--c-hypo-text); }
.risk strong { font-size: 19px; }
.risk-note { margin-block: 14px; font-weight: 600; color: var(--c-hypo-text); }
.risk a { display: flex; align-items: center; min-height: 48px; font-weight: 600; color: inherit; }
.risk p:last-child, .main-result p { margin-bottom: 0; }
.hint { color: var(--c-low-text); background: var(--c-low-bg); }
.counts { display: grid; grid-template-columns: repeat(3, 1fr); margin: 12px 0; text-align: center; color: var(--c-text-2); }
.counts strong { display: block; color: var(--c-text); font-size: 19px; }
.counts > div + div { border-left: 1px solid var(--c-border); }
details, .history { border-top: 1px solid var(--c-border); margin-top: 6px; }
summary { min-height: 48px; padding-block: 11px; cursor: pointer; color: var(--c-primary-text); font-weight: 600; }
.history { padding-top: 10px; }
table { width: 100%; border-collapse: collapse; text-align: center; font-size: 16px; font-variant-numeric: tabular-nums; }
caption { color: var(--c-text-2); text-align: left; padding-top: 4px; }
th, td { padding: 9px 1px; }
th:first-child { text-align: left; }
tr { border-bottom: 1px solid var(--c-border); }
tbody tr:last-child { border: 0; }
</style>
