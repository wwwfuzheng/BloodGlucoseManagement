<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { showConfirmDialog, showFailToast, showSuccessToast, showToast } from 'vant'
import { INSULINS } from '../engine/insulins'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import { useTrialStore } from '../stores/trial'
import TrendPicker from '../components/TrendPicker.vue'
import FoodPicker from '../components/FoodPicker.vue'
import BgChart from '../components/BgChart.vue'
import InsulinChart from '../components/InsulinChart.vue'
import AdviceCard from '../components/AdviceCard.vue'
import WarningList from '../components/WarningList.vue'
import Banners from '../components/Banners.vue'
import { isIosBrowser } from '../platform'

const profile = useProfileStore()
const records = useRecordsStore()
const trial = useTrialStore()

const bgText = ref('')
const carbsText = ref('')
const mealMode = ref<'food' | 'grams'>('grams')
const chartTab = ref<'bg' | 'insulin'>('bg')
const iosBrowser = isIosBrowser() // iOS Safari 与主屏幕应用的数据是两份
const loadFailed = ref(false) // 历史读取失败：不给建议、不能记录
const busy = ref(false) // 确认流程（选择/对话框）进行中
let timer: ReturnType<typeof setInterval> | undefined
/** 更新时间；血糖过时（填了超过 15 分钟）时表单已被清空，提示重新输入 */
function tickNow(): boolean {
  if (!trial.tick(Date.now())) return false
  showToast('血糖已过时，请重新输入')
  return true
}
const onVisible = () => { if (document.visibilityState === 'visible') tickNow() }

onMounted(async () => {
  const now = Date.now()
  timer = setInterval(tickNow, 60_000)
  document.addEventListener('visibilitychange', onVisible)
  trial.resetForm(now) // 每次打开页面都是一次全新的试算
  const meta = trial.loadMeta()
  try {
    await records.loadRecent(now)
    trial.refreshPrefill(now) // 历史到了才知道刚打过短效没有
  } catch {
    loadFailed.value = true
  }
  await meta
})
onUnmounted(() => {
  if (timer !== undefined) clearInterval(timer)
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
function onBg(v: string) { bgText.value = v; trial.setBg(toNum(v), Date.now()) }
function onCarbs(v: string) { carbsText.value = v; trial.form = { ...trial.form, carbs: toNum(v) } }
function onUnits(v: string | number) {
  trial.form = { ...trial.form, units: v === '' ? NaN : Number(v) }
}
function setMealMode(m: 'food' | 'grams') {
  mealMode.value = m
  if (m === 'food') { carbsText.value = ''; trial.form = { ...trial.form, carbs: undefined } }
  else trial.mealItems = []
}

const result = computed(() => trial.result)
const ok = computed(() => (result.value.status === 'ok' ? result.value : undefined))
const insulinOptions = computed(() => {
  const p = profile.profile
  if (!p) return []
  const ids = [p.bolusInsulinId, p.basalHabit.insulinId]
  return [...new Set(ids)].map(id => ({ id, label: INSULINS[id].name }))
})
const penStep = computed(() => profile.profile?.penStep ?? 1)
const isBasal = computed(() => INSULINS[trial.form.insulinId].role === 'basal')
const effCarbs = computed(() => trial.effectiveForm.carbs)
const carbsKnown = computed(() => effCarbs.value !== undefined && Number.isFinite(effCarbs.value) && effCarbs.value > 0)
const warnings = computed(() => (result.value.status === 'ok' ? result.value.warnings : []))
const blockMessages = computed(() => (result.value.status === 'blocked' ? result.value.warnings : []))
const canConfirm = computed(() => !loadFailed.value && result.value.status === 'ok' && !trial.confirming && !busy.value)
const iobLine = computed(() => {
  const iob = trial.iobNow
  if (iob === undefined) return ''
  const h = trial.lastBolusHoursAgo
  return `短效剩余 ${iob.toFixed(1)} 单位${h !== undefined ? ` · ${h.toFixed(1)} 小时前` : ''}`
})

// 打了短效却没填食物：先问是按建议记一餐、只记打针，还是返回填写
type NoFoodChoice = 'meal' | 'dose' | 'cancel'
const sheet = reactive({ show: false, actions: [] as { name: string; value: NoFoodChoice }[] })
let sheetResolve: ((c: NoFoodChoice) => void) | undefined
function askNoFood(grams: number): Promise<NoFoodChoice> {
  return new Promise(resolve => {
    sheetResolve = resolve
    sheet.actions = [{ name: `按建议记录 ${grams} 克`, value: 'meal' }, { name: '只记录打针', value: 'dose' }]
    sheet.show = true
  })
}
function settleSheet(c: NoFoodChoice) {
  const resolve = sheetResolve
  sheetResolve = undefined
  sheet.show = false
  resolve?.(c)
}
const round5 = (x: number) => Math.round(x / 5) * 5

async function onConfirm() {
  if (!canConfirm.value) return
  if (tickNow()) return // 血糖已过时
  busy.value = true
  try {
    let r = result.value
    if (r.status !== 'ok') return
    const units = trial.form.units
    const advice = r.carbAdvice
    if (!isBasal.value && Number.isFinite(units) && units > 0 && !carbsKnown.value
      && advice?.kind === 'range' && advice.low > 0) {
      const grams = round5((advice.low + advice.high) / 2)
      const choice = await askNoFood(grams)
      if (choice === 'cancel') return
      // 选择期间结果可能已失效（例如血糖过时被清空）：什么都不改、不记录
      if (result.value.status !== 'ok') return
      if (choice === 'meal') {
        mealMode.value = 'grams'
        carbsText.value = String(grams)
        trial.applySuggestedCarbs(grams)
      }
      r = result.value // 按新的一餐（或选择期间更新的时间）重新计算
      if (r.status !== 'ok') return
    }
    if (r.warnings.some(w => w.code === 'PRED_HYPO')) {
      try { await showConfirmDialog({ message: '预测会出现低血糖，确定记录吗？' }) } catch { return }
    }
    if (r.warnings.some(w => w.code === 'OVER_MAX')) {
      try {
        await showConfirmDialog({ title: '剂量超过单次上限', message: '计划剂量超过了单次短效上限，确定要记录吗？' })
      } catch { return }
    }
    try {
      const id = await trial.confirm(Date.now())
      if (id) showSuccessToast('已记录')
    } catch {
      showFailToast('保存失败，请重试')
    }
  } finally {
    busy.value = false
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
    <header class="top">
      <h1>试算</h1>
      <van-tag v-if="profile.profile?.calibrationMode" type="warning" size="large">校准期</van-tag>
    </header>

    <div v-if="iosBrowser" class="ios-banner" role="alert">请从主屏幕图标打开，否则数据会分成两份</div>
    <Banners :now="trial.now" />

    <section class="card">
      <van-field
        :model-value="bgText" type="number" label="当前血糖" placeholder="mmol/L" input-align="right"
        @update:model-value="onBg"
      />
      <div class="row"><span class="lbl">趋势</span>
        <TrendPicker :model-value="trial.form.trend" @update:model-value="t => (trial.form = { ...trial.form, trend: t })" />
      </div>
      <div v-if="iobLine && !loadFailed" class="iob">{{ iobLine }}</div>
      <div v-if="result.status === 'needBg'" class="hint">先填当前血糖</div>
    </section>

    <section class="card">
      <div class="row dose-row">
        <span class="lbl">准备打</span>
        <select
          class="select" :value="trial.form.insulinId" aria-label="胰岛素"
          @change="e => trial.setInsulin(((e.target as HTMLSelectElement).value) as typeof trial.form.insulinId)"
        >
          <option v-for="o in insulinOptions" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>
        <van-stepper
          :model-value="Number.isFinite(trial.form.units) ? trial.form.units : ''" :step="penStep" :min="0" :max="50"
          :decimal-length="penStep < 1 ? 1 : 0" :integer="penStep >= 1" @update:model-value="onUnits"
        />
        <span class="unit">单位</span>
      </div>
      <template v-if="!isBasal">
        <div class="row"><span class="lbl">吃饭时间</span>
          <van-radio-group
            :model-value="trial.form.mealOffsetMin" direction="horizontal"
            @update:model-value="v => (trial.form = { ...trial.form, mealOffsetMin: v as 0 | 15 | 30 })"
          >
            <van-radio :name="0">现在</van-radio>
            <van-radio :name="15">15 分</van-radio>
            <van-radio :name="30">30 分</van-radio>
          </van-radio-group>
        </div>
        <div class="row"><span class="lbl">准备吃</span>
          <div class="seg">
            <button type="button" :class="{ on: mealMode === 'food' }" @click="setMealMode('food')">选食物</button>
            <button type="button" :class="{ on: mealMode === 'grams' }" @click="setMealMode('grams')">填克数</button>
          </div>
        </div>
        <van-field
          v-if="mealMode === 'grams'" :model-value="carbsText" type="number" label="碳水" placeholder="克，可不填"
          input-align="right" @update:model-value="onCarbs"
        />
        <FoodPicker v-else v-model="trial.mealItems" :foods="profile.allFoods" />
        <div v-if="mealMode === 'food' && carbsKnown" class="hint">约 {{ effCarbs }} 克碳水</div>
      </template>
    </section>

    <section v-if="loadFailed" class="card">
      <div class="error">记录加载失败，请刷新</div>
    </section>

    <!-- 当前低血糖的拦截不依赖历史记录：读取失败时也要显示 -->
    <section v-if="result.status === 'blocked'" class="card">
      <WarningList :warnings="blockMessages" />
      <div class="foot">预测仅供参考，不能替代医生建议</div>
    </section>

    <section v-else-if="!loadFailed && result.status === 'invalid'" class="card">
      <div v-for="e in result.errors" :key="e" class="error">{{ e }}</div>
    </section>

    <template v-else-if="!loadFailed && ok">
      <section class="card">
        <div class="seg wide">
          <button type="button" :class="{ on: chartTab === 'bg' }" @click="chartTab = 'bg'">预测血糖</button>
          <button type="button" :class="{ on: chartTab === 'insulin' }" @click="chartTab = 'insulin'">胰岛素作用曲线</button>
        </div>
        <BgChart v-if="chartTab === 'bg'" :points="ok.prediction.points" :targets="profile.targets" :min="ok.prediction.min" />
        <InsulinChart
          v-else :series="trial.insulinSeriesWithoutPlan ?? ok.insulinSeries"
          :planned-series="trial.insulinSeriesWithoutPlan ? ok.insulinSeries : undefined" :now="trial.now"
        />
      </section>
      <div v-if="deviation" class="dev" role="alert">{{ deviation }}</div>
      <WarningList :warnings="warnings.filter(w => w.code !== 'OVER_MAX')" />
      <WarningList :warnings="warnings.filter(w => w.code === 'OVER_MAX')" />
      <AdviceCard
        :carb-advice="ok.carbAdvice" :dose-advice="ok.doseAdvice" :staples="profile.staples" :carbs="effCarbs"
      />
    </template>

    <div class="confirm">
      <van-button
        block type="primary" size="large" :loading="trial.confirming" :disabled="!canConfirm" @click="onConfirm"
      >确认并记录</van-button>
    </div>

    <van-action-sheet
      :show="sheet.show" :actions="sheet.actions" description="还没填准备吃的食物" cancel-text="返回填写"
      :close-on-click-action="false" @select="(a: { value: NoFoodChoice }) => settleSheet(a.value)"
      @cancel="settleSheet('cancel')" @update:show="(v: boolean) => { if (!v) settleSheet('cancel') }"
    />
  </main>
</template>

<style scoped>
.top { display: flex; align-items: center; justify-content: space-between; }
h1 { font-size: 20px; margin: 0 0 8px; }
.card { background: #fff; border-radius: 12px; padding: 8px 12px; margin-bottom: 12px; }
.row { display: flex; align-items: center; gap: 8px; padding: 8px 0; flex-wrap: wrap; }
.lbl { min-width: 64px; color: #646566; font-size: 15px; }
.dose-row { flex-wrap: nowrap; } /* 375px 宽时剂量和「单位」保持一行 */
.dose-row .lbl { white-space: nowrap; }
.dose-row .van-stepper { flex: none; }
.select { flex: 1 1 0; min-width: 0; min-height: 36px; border: 1px solid #dcdee0; border-radius: 6px; background: #fff; font-size: 15px; padding: 0 6px; }
.unit { color: #646566; white-space: nowrap; }
.iob { padding: 4px 0 8px; color: #1989fa; }
.hint { padding: 4px 0 8px; color: #646566; }
.foot { font-size: 12px; color: #969799; padding-bottom: 8px; }
.ios-banner { background: #fff1f0; color: #c4161c; border: 1px solid #ffccc7; border-radius: 8px; padding: 8px 12px; margin-bottom: 12px; font-size: 14px; }
.dev { background: #fffbe8; color: #8a5a00; border: 1px solid #ffe58f; border-radius: 8px; padding: 10px 12px; margin: 12px 0; font-size: 15px; }
.error { color: #c4161c; padding: 6px 0; }
.seg { display: inline-flex; border: 1px solid #1989fa; border-radius: 8px; overflow: hidden; }
.seg.wide { display: flex; margin: 4px 0 8px; }
.seg button { flex: 1; min-height: 36px; border: 0; background: #fff; color: #1989fa; padding: 0 12px; font-size: 14px; }
.seg button.on { background: #1989fa; color: #fff; }
.confirm { position: sticky; bottom: 56px; padding: 8px 0; background: linear-gradient(transparent, #f7f8fa 30%); }
</style>
