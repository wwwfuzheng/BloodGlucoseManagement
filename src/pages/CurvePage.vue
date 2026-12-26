<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { showConfirmDialog, showFailToast, showSuccessToast, showToast } from 'vant'
import { useRepository } from '../data/repo'
import { paramsOf } from '../engine/params'
import { buildTimeline, TIMELINE } from '../engine/timeline'
import { formatHHmm } from '../engine/time'
import { useCgmStore } from '../stores/cgm'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import { cgmImportText, cgmStatsLines, curveMarkers, fmtSince, statsLine, TREND_WORD } from '../ui/curve'
import { EXERCISE_LABEL } from '../ui/exerciseLabel'
import CurveChart from '../components/CurveChart.vue'
import InsulinChart from '../components/InsulinChart.vue'
import PageHeader from '../components/ui/PageHeader.vue'
import LogBg from '../components/LogBg.vue'
import TrialComparison from '../components/TrialComparison.vue'

const MIN = 60_000

const profile = useProfileStore()
const records = useRecordsStore()
const cgm = useCgmStore()

const now = ref(Date.now())
const history = ref(false)
const wide = ref(false) // 看过去 12 小时；不记住，每次打开都把宽度留给预测
const revision = ref(0)
function refreshComparison() {
  now.value = Date.now()
  revision.value++
}
const basalDismissedOn = ref<string | undefined>(undefined)
const loadFailed = ref(false)
const loaded = ref(false) // 记录和元数据首次读完之前不画卡片，免得先闪出「没有血糖记录」
const chartTab = ref<'bg' | 'insulin' | undefined>(undefined)
let timer: ReturnType<typeof setInterval> | undefined

async function loadMeta() {
  try {
    basalDismissedOn.value = (await useRepository().getMeta()).basalReminderDismissedOn
  } catch {
    basalDismissedOn.value = undefined
  }
}
async function reload() {
  try {
    await records.loadRecent(now.value)
    loadFailed.value = false
  } catch {
    loadFailed.value = true
  }
  try {
    await cgm.load(now.value)
  } catch {
    // 血糖仪数据读不到就只按记录推算，cgm.points 保持原样
  }
}
const onVisible = () => {
  if (document.visibilityState !== 'visible') return
  refreshComparison()
  void reload()
}

onMounted(async () => {
  now.value = Date.now()
  timer = setInterval(() => { now.value = Date.now() }, 60_000)
  document.addEventListener('visibilitychange', onVisible)
  await Promise.all([reload(), loadMeta()])
  loaded.value = true
})
onUnmounted(() => {
  if (timer !== undefined) clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})

const futureMin = computed(() => {
  const id = profile.profile?.bolusInsulinId
  return id && profile.catalog[id].family === 'regular' ? TIMELINE.futureRegularMin : TIMELINE.futureMin
})
const timeline = computed(() => {
  const p = profile.profile
  const params = profile.params
  if (!p || !params) return undefined
  return buildTimeline({
    now: now.value,
    readings: records.bg.map(b => ({ time: b.time, value: b.value, trend: b.trend })),
    params: paramsOf(params),
    catalog: profile.catalog,
    doses: records.history.doses, meals: records.history.meals, exercises: records.history.exercises,
    exerciseScale: profile.exerciseScale,
    cgm: cgm.points, futureMin: futureMin.value,
    basalHabit: p.basalHabit, basalDismissedOn: basalDismissedOn.value,
  })
})
const current = computed(() => timeline.value?.current)
const stats = computed(() => timeline.value?.stats)
const cgmStats = computed(() => timeline.value?.cgmStats)
const from = computed(() => now.value - (wide.value ? TIMELINE.pastMin : TIMELINE.recentMin) * MIN)
const to = computed(() => now.value + futureMin.value * MIN)
const insulinSeries = computed(() => timeline.value?.insulinSeries.filter(r => r.t >= from.value) ?? [])
const exerciseSpans = computed(() => records.exercises
  .filter(e => e.time + e.durationMin * MIN >= from.value && e.time <= to.value)
  .map(e => ({ from: e.time, to: e.time + e.durationMin * MIN, label: EXERCISE_LABEL[e.kind] })))
const markers = computed(() => curveMarkers(records.doses, records.meals, profile.catalog, from.value, to.value))

const estText = computed(() => {
  const c = current.value
  if (!c) return ''
  return `现在估计约 ${c.bg < 2 ? '<2' : c.bg.toFixed(1)}`
})
const isStale = computed(() => (current.value?.sinceMin ?? 0) > TIMELINE.staleMin)
const isLow = computed(() => current.value !== undefined && current.value.bg < profile.targets.safeLow)

// ---- 导入血糖仪 ----
const imp = reactive({ show: false, text: '', saving: false })
const canReadClipboard = typeof window !== 'undefined' && window.isSecureContext && typeof navigator.clipboard?.readText === 'function'
async function pasteClipboard() {
  try {
    imp.text = await navigator.clipboard.readText()
  } catch {
    showFailToast('读不了剪贴板，请长按输入框粘贴')
  }
}
async function saveImport() {
  if (imp.saving) return
  imp.saving = true
  try {
    const r = await cgm.importText(imp.text, Date.now())
    if (r.count > 0) {
      imp.show = false
      imp.text = ''
      now.value = Date.now()
      showToast({ message: cgmImportText(r), duration: 4000 })
    } else {
      showFailToast(cgmImportText(r))
    }
  } catch (err) {
    showFailToast((err as Error).message || '导入失败，请重试')
  } finally {
    imp.saving = false
  }
}
async function clearImported() {
  try {
    await showConfirmDialog({ title: '清空血糖仪数据', message: '已导入的血糖仪读数都会删掉，记的血糖不受影响。之后可以用快捷指令再导入。' })
  } catch {
    return
  }
  try {
    await cgm.clear()
    now.value = Date.now()
    showSuccessToast('已清空')
  } catch (err) {
    showFailToast((err as Error).message || '清空失败，请重试')
  }
}
const activeTab = computed(() => chartTab.value ?? (current.value ? 'bg' : 'insulin'))
</script>

<template>
  <main class="page curve">
    <PageHeader title="曲线"><LogBg @saved="refreshComparison" /></PageHeader>
    <div class="seg mode" role="group" aria-label="查看曲线">
      <button type="button" :class="{ on: !history }" :aria-pressed="!history" @click="history = false">最新推算</button>
      <button type="button" :class="{ on: history }" :aria-pressed="history" @click="history = true">回看原预测</button>
    </div>
    <TrialComparison v-if="history" :now="now" :revision="revision" />
    <section v-else-if="loadFailed" class="card"><div class="error">读取记录失败，请稍后再试</div></section>
    <template v-else-if="loaded && timeline">
      <p class="sub">按最新记录和设置重新推算，和动态血糖仪对一对。</p>
      <section class="card estimate">
        <template v-if="current">
          <div class="est-value" :class="{ stale: isStale, low: isLow }">{{ estText }}</div>
          <div v-if="current.anchor.cgm" class="est-from">按 {{ formatHHmm(current.anchor.time) }} 血糖仪的 {{ current.anchor.value.toFixed(1) }}（{{ current.anchor.trend ? TREND_WORD[current.anchor.trend] : '趋势不明' }}）推算，已过 {{ fmtSince(current.sinceMin) }}</div>
          <div v-else class="est-from">按 {{ formatHHmm(current.anchor.time) }} 的 {{ current.anchor.value.toFixed(1) }} 推算，已过 {{ fmtSince(current.sinceMin) }}</div>
          <div class="est-note">试算前请重新测量，别用这里的估计值。</div>
          <div v-if="isStale" class="est-note">隔得越久越不准，请重新测量并记血糖</div>
          <div v-if="isLow" class="est-note low-note">估计偏低，看一下动态血糖仪</div>
        </template>
        <div v-else class="est-empty">最近 24 小时没有血糖。导入血糖仪数据，或点「记血糖」填一个读数，就能开始推算</div>
        <div class="btn-row">
          <van-button size="small" class="import-btn" @click="imp.show = true">导入血糖仪</van-button>
        </div>
      </section>

      <section class="card">
        <div class="seg wide">
          <button type="button" :class="{ on: activeTab === 'bg' }" :aria-pressed="activeTab === 'bg'" @click="chartTab = 'bg'">推算血糖</button>
          <button type="button" :class="{ on: activeTab === 'insulin' }" :aria-pressed="activeTab === 'insulin'" @click="chartTab = 'insulin'">胰岛素作用曲线</button>
        </div>
        <template v-if="activeTab === 'bg'">
          <CurveChart
            v-if="current" :segments="timeline.segments" :now="now" :from="from" :to="to"
            :targets="profile.targets" :exercises="exerciseSpans" :markers="markers" :cgm="cgm.points"
          />
          <div v-else class="empty">还没有可推算的血糖</div>
        </template>
        <InsulinChart v-else :series="insulinSeries" :now="now" />
        <button v-if="activeTab === 'insulin' || current" type="button" class="text-link range" @click="wide = !wide">{{ wide ? '只看最近 3 小时' : '看过去 12 小时' }}</button>
      </section>

      <section v-if="stats || cgmStats" class="card stats">
        <div v-if="stats">{{ statsLine(stats) }}</div>
        <template v-if="cgmStats">
          <div class="cgm-stats-title">和血糖仪比（最近 24 小时）</div>
          <div v-for="line in cgmStatsLines(cgmStats)" :key="line" class="cgm-stats-line">{{ line }}</div>
        </template>
      </section>
    </template>
    <section v-else-if="loaded" class="card"><div class="error">读取设置失败，请到「设置」里看一下系数，或稍后再试</div></section>

    <van-popup v-model:show="imp.show" position="bottom" round class="import-sheet">
      <div class="import-body">
        <div class="sheet-head">
          <h3>导入血糖仪数据</h3>
          <button type="button" :disabled="imp.saving" @click="imp.show = false">取消</button>
        </div>
        <p class="imp-hint">先运行快捷指令「导出血糖」，再回来粘贴</p>
        <textarea v-model="imp.text" class="imp-text" rows="5" placeholder="长按粘贴" />
        <van-button v-if="canReadClipboard" block plain type="primary" class="imp-paste" @click="pasteClipboard">从剪贴板粘贴</van-button>
        <van-button block type="primary" class="imp-save" :disabled="imp.saving" @click="saveImport">导入</van-button>
        <details class="imp-help">
          <summary>怎么设置快捷指令</summary>
          <ol>
            <li>打开「快捷指令」，点右上角「+」新建，名字叫「导出血糖」。</li>
            <li>添加「查找健康样本」：类型选「血糖」，过滤条件「开始日期」在最近 1 天，按开始日期排序。</li>
            <li>添加「重复每一项」，在循环里依次添加：取「重复项目」的「开始日期」；「格式化日期」，格式选自定义，填 yyyy-MM-dd HH:mm；取「重复项目」的「值」；「文本」，内容是格式化后的日期、一个空格、值。</li>
            <li>在循环外添加「合并文本」，分隔符选「新行」。</li>
            <li>添加「拷贝到剪贴板」。</li>
            <li>以后先运行一次「导出血糖」，再回到这里粘贴。</li>
          </ol>
        </details>
        <button type="button" class="imp-clear" @click="clearImported">清空已导入的血糖仪数据</button>
      </div>
    </van-popup>
  </main>
</template>

<style scoped>
.sheet-head { display: flex; justify-content: space-between; align-items: center; position: sticky; top: 0; background: white; z-index: 1; }
.sheet-head button { color: var(--c-primary-text); background: none; border: none; font-size: 17px; min-height: 44px; }
.mode { margin-bottom: 16px; }
.sub { margin: -6px 0 12px; font-size: 16px; color: var(--c-text-2); }
.est-value { font-size: 28px; font-weight: 600; color: var(--c-text); }
.est-value.stale { color: var(--c-text-3); }
.est-value.low { color: var(--c-low-text); }
.est-from { margin-top: 4px; font-size: 16px; color: var(--c-text-2); }
.est-note { margin-top: 4px; font-size: 16px; color: var(--c-text-2); }
.est-note.low-note { color: var(--c-low-text); }
.est-empty { font-size: 17px; color: var(--c-text); }
.btn-row { display: flex; gap: 8px; margin-top: 10px; }
.btn-row .van-button { flex: 1; min-height: 44px; }
.empty { padding: 24px 0; text-align: center; color: var(--c-text-2); }
.stats { font-size: 16px; color: var(--c-text); }
.cgm-stats-title { margin-top: 8px; font-weight: 600; }
.cgm-stats-line { margin-top: 2px; color: var(--c-text-2); }
.error { color: var(--c-text-2); }
.import-body { padding: 16px 16px calc(12px + env(safe-area-inset-bottom)); max-height: 85vh; overflow-y: auto; }
.import-body h3 { margin: 0 0 4px; font-size: 18px; font-weight: 600; color: var(--c-text); }
.imp-hint { margin: 0 0 8px; font-size: 16px; color: var(--c-text-2); }
.imp-text { display: block; width: 100%; box-sizing: border-box; padding: 8px; font-size: 16px; border: 1px solid var(--c-field); border-radius: 8px; background: var(--c-card); color: var(--c-text); resize: vertical; }
.imp-paste, .imp-save { margin-top: 8px; min-height: 44px; }
.imp-help { margin-top: 12px; font-size: 16px; color: var(--c-text-2); }
.imp-help summary { padding: 12px 0; line-height: 20px; }
.imp-help ol { margin: 0; padding-left: 20px; }
.imp-help li { margin: 4px 0; }
.imp-clear { display: block; width: 100%; min-height: 44px; margin-top: 8px; border: 0; background: none; font-size: 16px; color: var(--c-text-2); text-decoration: underline; }
.seg.wide { display: flex; margin: 4px 0 8px; }
</style>
