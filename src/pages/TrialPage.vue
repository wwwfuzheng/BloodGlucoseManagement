<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { showConfirmDialog, showFailToast, showSuccessToast, showToast } from 'vant'
import { runTrial } from '../engine/trial'
import { shortInsulinName } from '../ui/insulinLabel'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import { OutdatedTrialError, useTrialStore } from '../stores/trial'
import { vStepperLabel } from '../components/ui/stepperLabel'
import TrendPicker from '../components/TrendPicker.vue'
import FoodPicker from '../components/FoodPicker.vue'
import EatForm, { type EatValue } from '../components/EatForm.vue'
import { quickEquivalents } from '../ui/quickSugar'
import BgChart from '../components/BgChart.vue'
import InsulinChart from '../components/InsulinChart.vue'
import LogBg from '../components/LogBg.vue'
import BgInput from '../components/BgInput.vue'
import PlanCard from '../components/PlanCard.vue'
import PageHeader from '../components/ui/PageHeader.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import { bgZone, suggestedGrams, summarizePlan, type PlanAdjustment } from '../ui/planSummary'
import WarningList from '../components/WarningList.vue'
import Banners from '../components/Banners.vue'
import { isIosBrowser } from '../platform'
import { toLocalInput } from '../ui/localTime'
import { EXERCISE_KINDS, EXERCISE_LABEL } from '../ui/exerciseLabel'
import type { ExerciseKind, Trend } from '../engine/types'

const profile = useProfileStore()
const records = useRecordsStore()
const trial = useTrialStore()

const bgText = ref('')
const stale = ref(false)
const changedReading = ref<'low' | 'changed'>()
const planStart = ref<HTMLElement>()
const resultsStart = ref<HTMLElement>()
function jumpTo(el?: HTMLElement) {
  el?.focus({ preventScroll: true })
  el?.scrollIntoView?.({ block: 'start' })
}
const carbsText = ref('')
const mealMode = ref<'food' | 'grams'>('food')
const chartTab = ref<'bg' | 'insulin'>('bg')
const iosBrowser = isIosBrowser() // iOS Safari 与主屏幕应用的数据是两份
const historyReady = ref(false)
const loadFailed = ref(false) // 历史读取失败：不给建议、不能记录
const busy = ref(false) // 确认流程（选择/对话框）进行中
let timer: ReturnType<typeof setInterval> | undefined
/** 更新时间；血糖过时（填了超过 15 分钟）时表单已被清空，提示重新输入 */
function tickNow(): boolean {
  if (!trial.tick(Date.now())) return false
  stale.value = true
  low.show = false
  if (sheet.show) settleSheet('cancel')
  showToast('血糖已过时，请重新输入')
  return true
}
function onVisible() {
  if (document.visibilityState !== 'visible') return
  tickNow()
  void trial.loadMeta() // 离开期间可能在别处测过，或点过「还没打」
  checkReviews()
}
/** 复盘有没有说「早上会升」要改小或停用：打开、切回来、在这里记下或删掉什么以后都重新看，不用等它 */
function checkReviews() { void trial.loadReviews(Date.now()) }

onMounted(() => {
  timer = setInterval(tickNow, 60_000)
  document.addEventListener('visibilitychange', onVisible)
  trial.resetForm(Date.now()) // 每次打开页面都是一次全新的试算
  void loadHistory()
})
async function loadHistory() {
  loadFailed.value = false
  try {
    await Promise.all([records.loadRecent(Date.now()), trial.loadMeta()])
    if (timer === undefined) return
    tickNow() // 重试期间血糖可能已经过时
    trial.refreshPrefill(trial.now) // 历史到了才知道刚打过短效没有
    historyReady.value = true
    checkReviews()
  } catch {
    loadFailed.value = true
  }
}
onUnmounted(() => {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
  document.removeEventListener('visibilitychange', onVisible)
})

// 确认后表单被重置，输入框跟着清空
watch(() => trial.form.bg, v => { if (v === undefined) bgText.value = '' })
watch(() => trial.form.carbs, v => { if (v === undefined) carbsText.value = '' })

const toNum = (s: string | number): number | undefined => {
  if (s === '' || s === undefined || s === null) return undefined
  const n = typeof s === 'number' ? s : Number(s)
  return n
}
function onBg(v: string) {
  stale.value = false
  changedReading.value = undefined
  bgText.value = v
  trial.setBg(toNum(v), Date.now())
}
// 手记不回填试算。更新的测量与原输入冲突时，旧建议和据此调整过的计划一起失效。
function onMeasured(time: number, value: number, trend: Trend) {
  if (trial.bgEnteredAt === undefined || time < trial.bgEnteredAt) return
  if (trial.form.bg === value && trial.form.trend === trend) return
  changedReading.value = value < profile.targets.hypo ? 'low' : 'changed'
  trial.resetForm(Date.now())
}
function onCarbs(v: string) { carbsText.value = v; trial.form = { ...trial.form, carbs: toNum(v) } }
function onUnits(v: string | number) {
  trial.form = { ...trial.form, units: v === '' ? NaN : Number(v) }
}
function setMealMode(m: 'food' | 'grams') {
  mealMode.value = m
  if (m === 'food') { carbsText.value = ''; trial.form = { ...trial.form, carbs: undefined } }
  else trial.mealItems = []
}

const zone = computed(() => bgZone(trial.form.bg, profile.targets))
const result = computed(() => {
  const r = trial.result
  // 无效计划会在校验时提前返回。只检查实测值本身是否触发拦截，不展示替代计划的预测或建议。
  if (r.status === 'invalid' && zone.value?.level === 'hypo' && trial.context) {
    const { bg, trend, insulinId } = trial.form
    const check = runTrial({ bg, trend, insulinId, units: 0, mealOffsetMin: 0, absorptionMin: 180 }, trial.context)
    if (check.status === 'blocked') return check
  }
  return r
})
const ok = computed(() => (historyReady.value && result.value.status === 'ok' ? result.value : undefined))
const showPlan = computed(() => historyReady.value && result.value.status !== 'blocked' && !changedReading.value)
const insulinOptions = computed(() => {
  const p = profile.profile
  if (!p) return []
  const ids = [p.bolusInsulinId, p.basalHabit.insulinId]
  return [...new Set(ids)].map(id => ({ id, label: (profile.catalog[id].role === 'basal' ? '长效' : '短效') + ' · ' + shortInsulinName(profile.catalog[id]) }))
})
const insulinText = computed(() => insulinOptions.value.find(o => o.id === trial.form.insulinId)?.label)
const penStep = computed(() => profile.profile?.penStep ?? 1)
const isBasal = computed(() => profile.catalog[trial.form.insulinId].role === 'basal')
const effCarbs = computed(() => trial.effectiveForm.carbs)
const carbsKnown = computed(() => effCarbs.value !== undefined && Number.isFinite(effCarbs.value) && effCarbs.value > 0)
const slowCue = computed(() => {
  if (mealMode.value !== 'food') return ''
  const rich = trial.eatenItems.filter(i => i.food.rich)
  if (!rich.length) return ''
  const names = rich.slice(0, 2).map(i => i.food.name).join('、') + (rich.length > 2 ? '等' : '')
  const h = Math.round(trial.effectiveForm.absorptionMin / 60 * 10) / 10
  return `含油多或肉多的食物（${names}），整餐按慢吸收约 ${h} 小时估算`
})
const warnings = computed(() => (result.value.status === 'ok' ? result.value.warnings : []))
const blockMessages = computed(() => (result.value.status === 'blocked' ? result.value.warnings : []))
const canConfirm = computed(() => !!ok.value && !trial.confirming && !busy.value)
const iobLine = computed(() => {
  const iob = trial.iobNow
  if (iob === undefined || !(iob > 0.05)) return ''
  const h = trial.lastBolusHoursAgo
  return `短效剩余 ${iob.toFixed(1)} 单位${h !== undefined ? ` · ${h.toFixed(1)} 小时前` : ''}`
})

const summary = computed(() => {
  const r = ok.value
  if (!r || loadFailed.value) return undefined
  return summarizePlan({
    result: r, form: trial.effectiveForm, role: profile.catalog[trial.form.insulinId].role, targets: profile.targets,
    penStep: penStep.value, staples: profile.staples, maxBolus: profile.profile?.maxBolus,
    exercise: trial.planExercise, snackApplied: trial.snackApplied, dawnOutdated: trial.dawnOutdated, dawnTooMuch: trial.dawnTooMuch,
  })
})
/** 按建议的克数填进表单：运动前补糖按"现在吃快糖"算的，用同样的吸收时间、现在吃，重算的卡片才与建议一致 */
function applyGrams(grams: number, absorptionMin: number, snackAbsorptionMin: number | undefined) {
  mealMode.value = 'grams'
  carbsText.value = String(grams)
  if (snackAbsorptionMin !== undefined) trial.applySuggestedCarbs(grams, snackAbsorptionMin, 0)
  else trial.applySuggestedCarbs(grams, absorptionMin)
}
/** 一键调整只改表单：不记录，之后仍走原有确认流程 */
function onApply(a: PlanAdjustment) {
  if (a.kind === 'carbs') {
    // 先记下当前吸收时间（选了食物时来自食物），否则慢餐会被当成中速餐，结果反而更乐观
    applyGrams(a.value, trial.effectiveForm.absorptionMin, ok.value?.snackAbsorptionMin)
  } else {
    trial.setUnits(a.value)
  }
}
const confirmReason = computed(() => {
  if (canConfirm.value || trial.confirming || busy.value) return ''
  if (loadFailed.value) return ''
  if (!historyReady.value) return '正在读取近期记录，请稍候'
  const st = result.value.status
  if (st === 'needBg') return '先填当前血糖'
  if (st === 'blocked') return '当前低血糖，先处理再记录'
  if (st === 'invalid') return '先修正上面的输入'
  return ''
})

// 打了短效却没填食物：先问是按建议记一餐、只记打针，还是返回填写
type NoFoodChoice = 'meal' | 'dose' | 'cancel'
const sheet = reactive({ show: false, actions: [] as { name: string; value: NoFoodChoice }[] })
let sheetResolve: ((c: NoFoodChoice) => void) | undefined
function askNoFood(grams: number, exerciseOnly: boolean, withExercise: boolean): Promise<NoFoodChoice> {
  const other = exerciseOnly ? '不吃，只记运动' : withExercise ? '只记打针和运动' : '只记录打针'
  return new Promise(resolve => {
    sheetResolve = resolve
    sheet.actions = [{ name: `按建议记录 ${grams} 克`, value: 'meal' }, { name: other, value: 'dose' }]
    sheet.show = true
  })
}
function settleSheet(c: NoFoodChoice) {
  const resolve = sheetResolve
  sheetResolve = undefined
  sheet.show = false
  resolve?.(c)
}

// 运动块
const OFFSETS = [{ v: 0, t: '现在' }, { v: 30, t: '30 分后' }, { v: 60, t: '1 小时后' }] as const
const DURATIONS = [15, 30, 45, 60]
const exercise = computed(() => trial.form.exercise)
const fmtTime = (t: number) => {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
function pickExercise(kind: ExerciseKind | undefined) {
  if (!kind) return trial.setExercise(undefined)
  const cur = trial.form.exercise
  trial.setExercise({ kind, durationMin: cur?.durationMin ?? 30, offsetMin: cur?.offsetMin ?? 0 })
}
function setDuration(v: string | number) {
  const cur = trial.form.exercise
  if (!cur || v === '' || v === null || v === undefined) return
  const n = Number(v)
  if (!Number.isFinite(n)) return
  trial.setExercise({ ...cur, durationMin: n })
}
const stepperKey = ref(0)
/** 打字过程中只接受 5–180 内的值；范围外的中间值（如输入 15 时的 1）不动仓库，等失焦再定 */
function onStepperInput(v: string | number) {
  const n = Number(v)
  if (v === '' || !Number.isFinite(n) || n < 5 || n > 180) return
  setDuration(n)
}
/** 失焦：范围外的数字夹到 5–180 后提交；清空则不改值并把显示恢复成仓库里的时长（只在这种情况重建，数字由 Vant 自己夹住） */
function onStepperBlur(e: Event) {
  const raw = (e.target as HTMLInputElement | null)?.value ?? ''
  const n = Number(raw)
  if (raw === '') { stepperKey.value++; return } // 只在清空时重建，避免失焦时吞掉 +/− 的点击
  if (Number.isFinite(n)) setDuration(Math.min(180, Math.max(5, n)))
}
function setOffset(v: 0 | 30 | 60) {
  const cur = trial.form.exercise
  if (cur) trial.setExercise({ ...cur, offsetMin: v })
}
async function removeExercise(id: string) {
  try { await showConfirmDialog({ message: '删掉这条运动记录？' }) } catch { return }
  try { await trial.deleteExercise(id); checkReviews() } catch { showFailToast('删除失败，请重试') }
}

async function onConfirm() {
  if (!canConfirm.value) return
  if (tickNow()) return // 血糖已过时
  busy.value = true
  try {
    let r = result.value
    if (r.status !== 'ok') return
    const units = trial.form.units
    const advice = r.carbAdvice
    // 剂量清空（NaN）按 0 算，和试算一致
    const exerciseOnly = !isBasal.value && !(units > 0) && !!trial.form.exercise
    if (!isBasal.value && !carbsKnown.value && advice?.kind === 'range' && advice.low > 0
      && (units > 0 || exerciseOnly)) {
      // 和计划卡片里的「按建议吃 X 克」同一个克数
      const grams = suggestedGrams(advice.low, advice.high)
      const snackAbsorptionMin = r.snackAbsorptionMin
      const choice = await askNoFood(grams, exerciseOnly, !!trial.form.exercise)
      if (choice === 'cancel') return
      // 选择期间结果可能已失效（例如血糖过时被清空）：什么都不改、不记录
      if (result.value.status !== 'ok') return
      if (choice === 'meal') applyGrams(grams, 180, snackAbsorptionMin)
      r = result.value // 按新的一餐（或选择期间更新的时间）重新计算
      if (r.status !== 'ok') return
    }
    if (r.warnings.some(w => w.code === 'PRED_HYPO')) {
      // 显示的曲线不低时，和计划卡片的标题说法一样
      const headline = r.prediction.min.bg < profile.targets.hypo ? '预测会出现低血糖' : '今早没升的话可能会低血糖'
      try { await showConfirmDialog({ message: `${headline}，确定记录吗？` }) } catch { return }
    }
    if (r.warnings.some(w => w.code === 'OVER_MAX')) {
      try {
        await showConfirmDialog({ title: '剂量超过单次上限', message: '计划剂量超过了单次短效上限，确定要记录吗？' })
      } catch { return }
    }
    try {
      if (tickNow()) return
      const id = await trial.confirm(Date.now())
      if (id) {
        checkReviews()
        showSuccessToast('已记录')
        window.scrollTo(0, 0)
      }
    } catch (err) {
      showFailToast(err instanceof OutdatedTrialError ? err.message : '保存失败，请重试')
    }
  } finally {
    busy.value = false
  }
}
// 低血糖时记下吃了什么（同时记下当前血糖）
const low = reactive({ show: false, timeText: '', key: 0, saving: false })
const lowValue = ref<EatValue | undefined>()
const quickFoods = computed(() => profile.allFoods.filter(f => f.category === '快速升糖'))
const quickLine = computed(() => quickEquivalents(15, profile.allFoods))
function openLow() {
  low.timeText = toLocalInput(Date.now()); low.key++
  lowValue.value = undefined
  low.show = true
}
async function saveLow() {
  const v = lowValue.value
  const bg = trial.form.bg
  if (low.saving || !v || bg === undefined || tickNow()) return
  const time = new Date(low.timeText).getTime()
  if (!Number.isFinite(time)) { showFailToast('请选择时间'); return }
  low.saving = true
  try {
    const now = Date.now()
    // 血糖记在填的那一刻，不是点「记录」的时刻
    const bgAt = trial.bgEnteredAt !== undefined && trial.bgEnteredAt <= now ? trial.bgEnteredAt : now
    // 吃的和当前血糖一起保存：要么都存下、要么都不存，失败后重试不会多记一餐
    await records.logTreatment({ time, ...v }, { time: bgAt, value: bg, trend: trial.form.trend, source: 'manual' }, now)
    low.show = false
    checkReviews()
    showSuccessToast('已记录，15 分钟后复测')
  } catch (err) {
    showFailToast(err instanceof Error ? err.message : '保存失败，请重试')
  } finally {
    low.saving = false
  }
}
const fmtHours = (min: number) => String(Math.round(min / 60 * 2) / 2)
const deviation = computed(() => {
  const r = ok.value
  if (!r || !(Math.abs(r.basalDeviation) >= 1.0)) return undefined
  const h = fmtHours(r.prediction.horizonMin), x = Math.abs(r.basalDeviation).toFixed(1)
  return r.basalDeviation > 0
    ? `长效作用比平时少，未来 ${h} 小时血糖可能升高约 ${x}`
    : `长效作用比平时多，未来 ${h} 小时血糖可能降低约 ${x}`
})
</script>

<template>
  <main class="page trial">
    <PageHeader title="试算">
      <van-tag v-if="profile.profile?.calibrationMode" class="calibration">校准期</van-tag>
    </PageHeader>

    <div v-if="iosBrowser" class="ios-banner" role="alert">请从主屏幕图标打开，否则数据会分成两份</div>
    <Banners v-if="showPlan" :now="trial.now" />

    <section class="card">
      <div class="section-row">
        <h2 class="step-heading"><span class="step-no">1</span><label for="bg-field">填当前血糖</label></h2>
        <LogBg @measured="onMeasured" @saved="checkReviews" />
      </div>
      <p v-if="stale" class="error" role="alert">血糖已过时，原计划已清空。请重新测量再填。</p>
      <p v-else-if="changedReading" class="error" role="alert">
        {{ changedReading === 'low' ? '刚记的血糖偏低，请先处理低血糖。' : '刚记的血糖或趋势和试算不同。' }}原计划已清空，请重新测量再填。
      </p>
      <p v-else class="hint">照着血糖仪输入，注意小数点。</p>
      <BgInput hide-label :model-value="bgText" :zone="result.status === 'invalid' ? undefined : zone" @update:model-value="onBg" />
      <template v-if="result.status !== 'blocked'">
        <div class="trend-label">血糖趋势 <span>对照血糖仪的箭头选</span></div>
        <TrendPicker :model-value="trial.form.trend" @update:model-value="t => (trial.form = { ...trial.form, trend: t })" />
        <div v-if="iobLine && historyReady" class="iob">{{ iobLine }}</div>
      </template>
    </section>

    <section v-if="result.status === 'invalid'" class="card" role="alert">
      <div v-for="e in result.errors" :key="e" class="error">{{ e }}</div>
    </section>

    <p v-if="!historyReady && !loadFailed && result.status !== 'blocked'" role="status">正在读取近期记录，请稍候…</p>
    <section v-if="showPlan" ref="planStart" tabindex="-1" class="card plan-input">
      <div class="section-row">
        <h2 class="step-heading"><span class="step-no">2</span>核对计划</h2>
        <button v-if="ok" type="button" class="link" @click="jumpTo(resultsStart)">看试算结果 ↓</button>
      </div>
      <div class="row dose-row">
        <label for="trial-insulin" class="lbl">准备打哪一种</label>
        <select
          id="trial-insulin" class="select" :value="trial.form.insulinId" aria-label="胰岛素"
          @change="e => trial.setInsulin(((e.target as HTMLSelectElement).value) as typeof trial.form.insulinId)"
        >
          <option v-for="o in insulinOptions" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>
        <span class="lbl">准备打</span>
        <van-stepper
          v-stepper-label="'胰岛素单位数'" aria-label="计划剂量（单位）" :long-press="false"
          :model-value="Number.isFinite(trial.form.units) ? trial.form.units : ''" :step="penStep" :min="0" :max="50"
          :decimal-length="penStep < 1 ? 1 : 0" :integer="penStep >= 1" @update:model-value="onUnits"
        />
        <span class="unit">单位</span>
      </div>
      <p class="hint">请按自己的计划核对预填值。点 − 或 + 调整，不打针就填 0。</p>
      <template v-if="!isBasal">
        <div class="row meal"><span class="lbl">准备吃什么 <small>选填</small></span></div>
        <template v-if="mealMode === 'grams'">
          <p class="hint">填食物里含的碳水克数，不要填食物总重量。</p>
          <van-field :model-value="carbsText" type="number" label="碳水" placeholder="克，可不填" input-align="right" @update:model-value="onCarbs" />
          <button type="button" class="text-link to-food" @click="setMealMode('food')">改回选食物</button>
        </template>
        <FoodPicker v-else v-model="trial.mealItems" :foods="profile.allFoods" :staples="profile.staples">
          <template #below-search>
            <button type="button" class="text-link to-grams" @click="setMealMode('grams')">知道碳水克数？直接填</button>
          </template>
        </FoodPicker>
        <div v-if="mealMode === 'food' && carbsKnown" class="hint">约 {{ effCarbs }} 克碳水</div>
        <div v-if="slowCue" class="slow-cue">{{ slowCue }}</div>
        <div class="row"><span class="lbl">吃饭时间</span>
          <div class="seg" role="group" aria-label="吃饭时间">
            <button v-for="m in [0, 15, 30] as const" :key="m" type="button"
              :aria-pressed="trial.form.mealOffsetMin === m" :class="{ on: trial.form.mealOffsetMin === m }"
              @click="trial.form = { ...trial.form, mealOffsetMin: m }"
            >{{ m ? m + ' 分钟后' : '现在' }}</button>
          </div>
        </div>
      </template>
    </section>

    <!-- 当前低血糖时整页拦截，不出现任何运动内容 -->
    <section v-if="showPlan" class="card exercise">
      <div v-for="e in trial.recentExercises" :key="e.id" class="row logged">
        <span class="logged-text">已记：{{ fmtTime(e.time) }} {{ EXERCISE_LABEL[e.kind] }} {{ e.durationMin }} 分钟（已算进预测）</span>
        <button type="button" class="link" @click="removeExercise(e.id)">没去，删掉</button>
      </div>
      <div class="row"><span class="lbl">准备运动</span><small>选填</small>
        <div class="seg kinds">
          <button type="button" :class="{ on: !exercise }" :aria-pressed="!exercise" @click="pickExercise(undefined)">不运动</button>
          <button
            v-for="k in EXERCISE_KINDS" :key="k.kind" type="button" :class="{ on: exercise?.kind === k.kind }" :aria-pressed="exercise?.kind === k.kind"
            @click="pickExercise(k.kind)"
          >{{ k.label }}</button>
        </div>
      </div>
      <template v-if="exercise">
        <div class="row"><span class="lbl">多长时间</span>
          <div class="seg">
            <button
              v-for="d in DURATIONS" :key="d" type="button" :class="{ on: exercise.durationMin === d }" :aria-pressed="exercise.durationMin === d"
              @click="setDuration(d)"
            >{{ d }}</button>
          </div>
          <span class="dur-custom">
            <van-stepper
              :key="stepperKey" :model-value="exercise.durationMin" :step="5" :min="5" :max="180" integer allow-empty
              v-stepper-label="'运动分钟数'" aria-label="运动分钟数" @update:model-value="onStepperInput" @blur="onStepperBlur"
            />
            <span class="unit">分钟</span>
          </span>
        </div>
        <div class="row"><span class="lbl">什么时候</span>
          <div class="seg">
            <button
              v-for="o in OFFSETS" :key="o.v" type="button" :class="{ on: exercise.offsetMin === o.v }" :aria-pressed="exercise.offsetMin === o.v"
              @click="setOffset(o.v)"
            >{{ o.t }}</button>
          </div>
        </div>
        <div v-if="trial.exerciseOverlap" class="hint overlap">
          和已记录的 {{ fmtTime(trial.exerciseOverlap.time) }} {{ EXERCISE_LABEL[trial.exerciseOverlap.kind] }}时间重叠，会算两次
        </div>
      </template>
    </section>

    <!-- 当前低血糖的拦截不依赖历史记录：读取失败时也要显示 -->
    <section v-if="result.status === 'blocked'" class="card">
      <WarningList :warnings="blockMessages" />
      <div v-if="quickLine" class="quick-line">15 克快糖约等于：{{ quickLine }}</div>
      <van-button block plain type="primary" class="low-btn" @click="openLow">记一下吃了什么</van-button>
      <div class="foot">预测仅供参考，不能替代医生建议</div>
    </section>

    <section v-if="loadFailed" class="card">
      <div class="error" role="alert">近期记录读取失败，暂时无法试算。请点下方按钮重试。</div>
      <van-button block plain type="primary" @click="loadHistory">重新读取</van-button>
    </section>

    <h2 v-if="showPlan" ref="resultsStart" tabindex="-1" class="step-heading results">
      <span class="step-no">3</span>查看试算结果
    </h2>
    <section v-if="showPlan && result.status === 'needBg'" class="card">
      <EmptyState title="填入当前血糖后，这里会显示未来 6 小时的预测和建议" />
    </section>

    <template v-else-if="ok">
      <div v-if="deviation" class="dev" role="alert">{{ deviation }}</div>
      <WarningList :warnings="warnings.filter(w => w.code !== 'OVER_MAX')" />
      <WarningList :warnings="warnings.filter(w => w.code === 'OVER_MAX')" />
      <PlanCard v-if="summary" :summary="summary" @apply="onApply" />
      <section class="card">
        <div class="seg wide">
          <button type="button" :class="{ on: chartTab === 'bg' }" :aria-pressed="chartTab === 'bg'" @click="chartTab = 'bg'">预测血糖</button>
          <button type="button" :class="{ on: chartTab === 'insulin' }" :aria-pressed="chartTab === 'insulin'" @click="chartTab = 'insulin'">胰岛素作用曲线</button>
        </div>
        <BgChart v-if="chartTab === 'bg'" :points="ok.prediction.points" :targets="profile.targets" :min="ok.prediction.min" :exercises="trial.exerciseSpans" />
        <InsulinChart
          v-else :series="trial.insulinSeriesWithoutPlan ?? ok.insulinSeries"
          :planned-series="trial.insulinSeriesWithoutPlan ? ok.insulinSeries : undefined" :now="trial.now"
        />
      </section>
    </template>

    <div class="confirm">
      <section v-if="ok" class="card verify-plan">
        <div class="section-row">
          <h2 class="step-heading">记录前再核对</h2>
          <button type="button" class="link" @click="jumpTo(planStart)">返回修改 ↑</button>
        </div>
        <div>血糖 {{ trial.form.bg }} mmol/L</div>
        <div v-if="trial.form.units > 0">{{ insulinText }} {{ trial.form.units }} 单位</div>
        <div v-else>不打针</div>
        <div v-if="!isBasal && carbsKnown">
          {{ trial.form.mealOffsetMin ? trial.form.mealOffsetMin + ' 分钟后吃' : '现在吃' }}，碳水约 {{ effCarbs }} 克
        </div>
        <div v-else-if="!isBasal">未填食物</div>
        <div v-if="exercise">{{ exercise.offsetMin ? exercise.offsetMin + ' 分钟后' : '现在' }}{{ EXERCISE_LABEL[exercise.kind] }} {{ exercise.durationMin }} 分钟</div>
        <p class="hint">只想试算就不用点「确认并记录」。</p>
      </section>
      <div v-if="confirmReason" class="reason">{{ confirmReason }}</div>
      <van-button
        block type="primary" size="large" :loading="trial.confirming" :disabled="!canConfirm" @click="onConfirm"
      >确认并记录</van-button>
    </div>

    <van-popup v-model:show="low.show" position="bottom" round class="low-sheet">
      <div class="low-body">
        <div class="section-row">
          <h3>记一下吃了什么</h3>
          <button type="button" class="link" :disabled="low.saving" @click="low.show = false">取消</button>
        </div>
        <label class="low-line">时间<input v-model="low.timeText" class="low-time" type="datetime-local"></label>
        <EatForm
          :key="low.key" :foods="profile.allFoods" :quick="quickFoods" :grams-absorption-min="60" :initial="{ items: [] }"
          hide-total @change="v => (lowValue = v)"
        />
        <!-- 固定在弹窗底部：快糖按钮很多，点选后不用往下滚也能看到总量和「记录」 -->
        <div class="low-foot">
          <div v-if="lowValue" class="low-total">约 {{ lowValue.totalCarbs }} 克碳水</div>
          <div v-if="trial.form.bg !== undefined" class="hint">会同时记下当前血糖 {{ trial.form.bg.toFixed(1) }}</div>
          <van-button block type="primary" class="low-save" :disabled="!lowValue || low.saving" @click="saveLow">记录</van-button>
        </div>
      </div>
    </van-popup>

    <van-action-sheet
      :show="sheet.show" :actions="sheet.actions" description="还没填准备吃的食物" cancel-text="返回填写"
      :close-on-click-action="false" @select="(a: { value: NoFoodChoice }) => settleSheet(a.value)"
      @cancel="settleSheet('cancel')" @update:show="(v: boolean) => { if (!v) settleSheet('cancel') }"
    />
  </main>
</template>

<style scoped>
.step-heading { display: flex; align-items: center; gap: 9px; margin: 0; font-size: 21px; }
.step-no { width: 30px; line-height: 30px; border-radius: 50%; color: white; background: var(--c-primary); text-align: center; font-size: 18px; }
.section-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
.results, .plan-input { scroll-margin-top: 12px; outline: none; }
.results { margin: 22px 0 12px; }
.trend-label { margin: 16px 0 8px; font-weight: 600; }
.trend-label span, small { color: var(--c-text-2); font-size: 16px; font-weight: 400; margin-left: 4px; }
.calibration { background: var(--c-high-bg); color: var(--c-high-text); border: 1px solid var(--c-high-border); padding: 4px 8px; border-radius: 8px; font-size: 16px; }
.row { display: flex; align-items: center; gap: 8px; padding: 6px 0; flex-wrap: wrap; }
.lbl { color: var(--c-text); font-weight: 600; }
.dose-row .van-stepper { margin-left: auto; }
.select { width: 100%; min-height: 50px; border: 1px solid var(--c-field); border-radius: 10px; background: white; font-size: 18px; padding: 0 10px; margin-bottom: 6px; }
.meal { margin-top: 8px; padding-top: 16px; border-top: 1px solid var(--c-border); }
.unit { color: var(--c-text-2); white-space: nowrap; }
.logged { justify-content: space-between; flex-wrap: nowrap; }
.logged-text { font-size: 16px; color: var(--c-text-2); min-width: 0; }
.link { flex: none; min-height: 44px; border: 0; background: none; color: var(--c-primary-text); font-size: 16px; padding: 0; font-weight: 600; }
.dur-custom { display: inline-flex; align-items: center; gap: 8px; }
.iob { padding: 12px 0 0; color: var(--c-primary-text); font-weight: 600; }
.hint, .slow-cue { margin: 0; padding: 6px 0 10px; font-size: 16px; color: var(--c-text-2); }
.overlap { color: var(--c-hypo-text); }
.quick-line { padding: 4px 0 16px; }
.verify-plan { line-height: 1.8; }
.verify-plan .hint { padding: 8px 0 0; }
.low-btn { min-height: 44px; margin-bottom: 8px; }
.low-body { padding: 16px 16px 0; }
/* 底部安全区算在固定的底部里：滚动时它贴着弹窗底边，「记录」也不会被 iPhone 的横条挡住 */
.low-foot { position: sticky; bottom: 0; background: var(--c-card); padding: 8px 0 calc(12px + env(safe-area-inset-bottom)); border-top: 1px solid var(--c-border); }
.low-total { padding-top: 4px; color: var(--c-text); font-size: 16px; }
.low-body h3 { margin: 0 0 8px; font-size: 18px; font-weight: 600; color: var(--c-text); }
.low-line { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin: 10px 0; font-size: 16px; color: var(--c-text); }
.low-line input { flex: 1; min-width: 0; min-height: 44px; box-sizing: border-box; padding: 6px 8px; font-size: 16px; border: 1px solid var(--c-border); border-radius: 8px; background: var(--c-card); color: var(--c-text); }
.low-save { margin-top: 4px; min-height: 44px; }
.foot { font-size: 16px; color: var(--c-text-3); padding-bottom: 8px; }
.ios-banner { background: var(--c-hypo-bg); color: var(--c-hypo-text); border: 1px solid var(--c-hypo-border); border-radius: 8px; padding: 8px 12px; margin-bottom: 12px; font-size: 16px; }
.dev { background: var(--c-high-bg); color: var(--c-high-text); border: 1px solid var(--c-high-border); border-radius: 8px; padding: 10px 12px; margin: 12px 0; font-size: 16px; }
.error { color: var(--c-hypo-text); padding: 6px 0; }
.seg { width: 100%; }
.seg.wide { margin: 4px 0 12px; }
.kinds { grid-template-columns: repeat(3, 1fr); }
.kinds button:first-child { grid-column: span 2; }
.reason { text-align: center; font-size: 16px; color: var(--c-text-2); padding-bottom: 8px; }
</style>
