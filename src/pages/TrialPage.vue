<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { showConfirmDialog, showFailToast, showSuccessToast } from 'vant'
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

const profile = useProfileStore()
const records = useRecordsStore()
const trial = useTrialStore()

const bgText = ref('')
const carbsText = ref('')
const mealMode = ref<'food' | 'grams'>('grams')
const chartTab = ref<'bg' | 'insulin'>('bg')
let timer: ReturnType<typeof setInterval> | undefined
const onVisible = () => { if (document.visibilityState === 'visible') trial.tick(Date.now()) }

onMounted(async () => {
  const now = Date.now()
  timer = setInterval(() => trial.tick(Date.now()), 60_000)
  document.addEventListener('visibilitychange', onVisible)
  trial.resetForm(now) // 每次打开页面都是一次全新的试算
  const meta = trial.loadMeta()
  try { await records.loadRecent(now) } catch { /* 读取失败时保持空历史 */ }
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
function onBg(v: string) { bgText.value = v; trial.form = { ...trial.form, bg: toNum(v) } }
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
const canConfirm = computed(() => result.value.status === 'ok' && !trial.confirming)

async function onConfirm() {
  if (trial.confirming || result.value.status !== 'ok') return
  if (warnings.value.some(w => w.code === 'OVER_MAX')) {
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

    <Banners :now="trial.now" />

    <section class="card">
      <van-field
        :model-value="bgText" type="number" label="当前血糖" placeholder="mmol/L" input-align="right"
        @update:model-value="onBg"
      />
      <div class="row"><span class="lbl">趋势</span>
        <TrendPicker :model-value="trial.form.trend" @update:model-value="t => (trial.form = { ...trial.form, trend: t })" />
      </div>
      <div v-if="trial.iobNow !== undefined" class="iob">短效剩余 {{ trial.iobNow.toFixed(1) }} 单位</div>
      <div v-if="result.status === 'needBg'" class="hint">先填当前血糖</div>
    </section>

    <section class="card">
      <div class="row">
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

    <section v-if="result.status === 'blocked'" class="card">
      <WarningList :warnings="blockMessages" />
      <div class="foot">预测仅供参考，不能替代医生建议</div>
    </section>

    <section v-else-if="result.status === 'invalid'" class="card">
      <div v-for="e in result.errors" :key="e" class="error">{{ e }}</div>
    </section>

    <template v-else-if="ok">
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
  </main>
</template>

<style scoped>
.top { display: flex; align-items: center; justify-content: space-between; }
h1 { font-size: 20px; margin: 0 0 8px; }
.card { background: #fff; border-radius: 12px; padding: 8px 12px; margin-bottom: 12px; }
.row { display: flex; align-items: center; gap: 8px; padding: 8px 0; flex-wrap: wrap; }
.lbl { min-width: 64px; color: #646566; font-size: 15px; }
.select { flex: 1; min-width: 120px; min-height: 36px; border: 1px solid #dcdee0; border-radius: 6px; background: #fff; font-size: 15px; padding: 0 6px; }
.unit { color: #646566; }
.iob { padding: 4px 0 8px; color: #1989fa; }
.hint { padding: 4px 0 8px; color: #646566; }
.foot { font-size: 12px; color: #969799; padding-bottom: 8px; }
.dev { background: #fffbe8; color: #8a5a00; border: 1px solid #ffe58f; border-radius: 8px; padding: 10px 12px; margin: 12px 0; font-size: 15px; }
.error { color: #c4161c; padding: 6px 0; }
.seg { display: inline-flex; border: 1px solid #1989fa; border-radius: 8px; overflow: hidden; }
.seg.wide { display: flex; margin: 4px 0 8px; }
.seg button { flex: 1; min-height: 36px; border: 0; background: #fff; color: #1989fa; padding: 0 12px; font-size: 14px; }
.seg button.on { background: #1989fa; color: #fff; }
.confirm { position: sticky; bottom: 56px; padding: 8px 0; background: linear-gradient(transparent, #f7f8fa 30%); }
</style>
