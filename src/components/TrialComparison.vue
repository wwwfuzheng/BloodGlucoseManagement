<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import VChart from 'vue-echarts'
import './echarts'
import { useRepository } from '../data/repo'
import type { TrialRecord, BgReading } from '../data/schema'
import { formatHHmm, localDateKey } from '../engine/time'
import { PERIODS, comparisonOption, comparisonRows, periodStart, predictionText, type Period } from '../ui/trialComparison'

const props = defineProps<{ now: number; revision: number }>()
const period = ref<Period>('今天')
const selected = ref('')
const trials = shallowRef<TrialRecord[]>([])
const readings = shallowRef<BgReading[]>([])
const status = ref<'loading' | 'failed' | 'ready'>('loading')
const today = computed(() => periodStart(props.now, '今天'))

let sequence = 0
async function load() {
  const request = ++sequence
  const repo = useRepository()
  try {
    const [all, bg] = await Promise.all([repo.listTrials(), repo.listBg(periodStart(props.now, '近 7 天'), props.now)])
    if (request !== sequence) return
    trials.value = all.filter(t => t.createdAt >= periodStart(props.now, '近 7 天') && t.createdAt <= props.now)
    readings.value = bg
    status.value = 'ready'
  } catch {
    if (request === sequence) status.value = 'failed'
  }
}
watch([today, () => props.revision], load, { immediate: true })

const choices = computed(() => {
  const start = periodStart(props.now, period.value)
  return trials.value.filter(t => t.createdAt >= start && (period.value !== '昨天' || t.createdAt < today.value))
})
const trial = computed(() => choices.value.find(t => t.id === selected.value) ?? choices.value[0])
const rows = computed(() => trial.value ? comparisonRows(trial.value, readings.value, props.now) : [])
const option = computed(() => trial.value && comparisonOption(trial.value, rows.value))
function stamp(time: number) {
  return localDateKey(time).slice(5) + ' ' + formatHHmm(time)
}
const source = { manual: '手记', trial: '试算', review: '复盘' }
</script>

<template>
  <section class="card comparison">
    <h2>原预测和手记血糖</h2>
    <p>看试算当时保存的预测。后来改了设置或补了记录，这条预测也不会变。</p>
    <div class="seg" role="group" aria-label="试算日期">
      <button v-for="p in PERIODS" :key="p" type="button" :class="{ on: p === period }"
        :aria-pressed="p === period" @click="period = p">{{ p }}</button>
    </div>
    <p v-if="status === 'loading'" role="status">正在读取试算…</p>
    <template v-else-if="status === 'failed'">
      <p role="alert">读取试算失败，请重试。</p>
      <van-button block @click="load">重试</van-button>
    </template>
    <p v-else-if="!trial">这段时间没有试算记录。</p>
    <template v-else>
      <label for="past-trial">选择试算（{{ choices.length }} 次）</label>
      <select id="past-trial" :value="trial.id" @change="selected = ($event.target as HTMLSelectElement).value">
        <option v-for="t in choices" :key="t.id" :value="t.id">
          {{ stamp(t.createdAt) }} · {{ t.form.units }} 单位 · 碳水 {{ t.form.carbs ?? 0 }} 克
        </option>
      </select>
      <template v-if="trial.prediction.length">
        <div class="legend"><span>原预测</span><span>手记</span>mmol/L</div>
        <VChart class="chart" :option="option" autoresize />
        <table v-if="rows.length">
          <thead><tr><th>测量时间</th><th>原预测</th><th>手记</th><th>来源</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id">
              <td>{{ localDateKey(r.time) === localDateKey(trial.createdAt) ? formatHHmm(r.time) : stamp(r.time) }}</td>
              <td>约 {{ predictionText(r.predicted) }}</td>
              <td :class="{ low: r.value < trial.targets.hypo }">{{ r.value }}</td>
              <td>{{ source[r.source] }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else>这次试算后还没有对应的手记血糖。</p>
        <p>只对照预测时段内的手记，不含导入的动态血糖仪读数。试算前请重新测量。</p>
      </template>
      <p v-else>这次试算没有保存预测曲线。</p>
      <a v-if="trial.review && trial.review.dueAt <= now" :href="'#/review?trial=' + encodeURIComponent(trial.id)">
        去复盘，补记其他时间的血糖
      </a>
      <p v-else-if="trial.review">{{ stamp(trial.review.dueAt) }} 后可复盘。</p>
    </template>
  </section>
</template>

<style scoped>
h2 { font-size: 21px; margin: 0; }
p { color: var(--c-text-2); font-size: 16px; margin: 8px 0 12px; }
label { display: block; margin: 14px 0 6px; font-weight: 600; }
select { display: block; width: 100%; padding: 6px; background: white; border: 1px solid var(--c-field); min-height: 48px; border-radius: 10px; font-size: 16px; }
.chart { width: 100%; height: 200px; }
.legend { display: flex; gap: 16px; align-items: center; margin: 18px 0 8px; font-size: 16px; }
.legend span { display: inline-flex; align-items: center; gap: 5px; }
.legend span::before { content: ''; width: 20px; height: 3px; background: var(--c-primary); }
.legend span + span::before { width: 10px; height: 10px; border-radius: 50%; background: #343a40; }
table { width: 100%; font-size: 16px; font-variant-numeric: tabular-nums; border-collapse: collapse; text-align: left; }
th, td { padding: 8px 2px; border-bottom: 1px solid var(--c-border); }
.low { color: var(--c-hypo-text); font-weight: 600; }
a { display: block; min-height: 48px; padding: 12px 6px; border-radius: 12px; font-weight: 600; text-align: center; color: white; background: var(--c-primary); }
</style>
