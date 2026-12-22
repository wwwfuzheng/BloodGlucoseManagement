<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import type { BgReading, TrialRecord } from '../data/schema'
import { formatHHmm, localDateKey } from '../engine/time'
import { predictedAt } from '../engine/review'
import { between, buildReviewRow, matchingReadings, reviewTimes, type ReviewHistory, type ReviewRow } from '../ui/reviewEvidence'
import type { ReviewInput } from '../stores/reviews'

const props = defineProps<{
  trial: TrialRecord; now: number; history: ReviewHistory; busy: boolean; completed?: ReviewRow
  isUsed?: (b: BgReading) => boolean
}>()
const emit = defineEmits<{ save: [ReviewInput]; remove: [TrialRecord] }>()
const dayTime = (time: number) => localDateKey(time) + ' ' + formatHHmm(time)
const t = computed(() => props.trial)
const r = computed(() => t.value.review!)
const text = ref('')
const interfered = ref(!!(r.value.interfered || r.value.change))
const change = ref<'meal'|'dose'|'other'>(r.value.change ?? 'other')
watch([() => r.value.interfered, () => r.value.change], ([flag, reason]) => {
  interfered.value = !!(flag || reason)
  change.value = reason ?? 'other'
})
const choice = ref<string>()
const extra = reactive<Record<number, string>>({})
const quality = computed(() => props.completed ?? buildReviewRow(t.value, props.history, props.now))
const nearby = computed(() => between(props.history.bg, t.value.createdAt, Math.min(props.now, t.value.prediction.at(-1)?.t ?? props.now)))
const matches = computed(() => matchingReadings(t.value, nearby.value, props.now))
const hits = computed(() => matches.value.filter(b => !props.isUsed?.(b)))
const selected = computed(() => {
  if (props.completed) return undefined
  if (choice.value === undefined) return !text.value && hits.value.length === 1 ? hits.value[0] : undefined
  return hits.value.find(b => b.id === choice.value)
})
const primaryTime = computed(() => r.value.measuredAt ?? selected.value?.time ?? r.value.dueAt)
const prediction = computed(() => {
  if (primaryTime.value > (t.value.prediction.at(-1)?.t ?? 0)) return '—'
  const value = predictedAt(t.value.prediction, primaryTime.value)
  return !Number.isFinite(value) ? '—' : value < 2 ? '<2' : value.toFixed(1)
})
const slots = computed(() => reviewTimes(t.value, props.now).map(time => ({
  time, hits: matchingReadings(t.value, nearby.value, props.now, time),
  label: (time - t.value.createdAt) / 60000 === t.value.context?.durationMin ? '作用末期' : '试算后 ' + ((time - t.value.createdAt) / 3600000) + ' 小时',
})))
const checkLabel = computed(() => {
  const f = t.value.form
  return dayTime(t.value.createdAt).slice(5) + ' 试算：血糖 ' + (f.bg ?? '—') + '，' + f.units + ' 单位' + (f.carbs ? '，碳水 ' + f.carbs + ' 克' : '')
})
function normalized(value: string) {
  const v = value.trim().replace(/[,，。]/g, '.')
  return /^\d*(\.\d*)?$/.test(v) ? v : 'NaN'
}
function submit() {
  const more = slots.value.filter(s => !s.hits.length && extra[s.time]?.trim())
  emit('save', {
    id: t.value.id, dueAt: r.value.dueAt, text: normalized(text.value), reading: selected.value, completed: !!props.completed,
    clearInterference: !!r.value.interfered && !interfered.value,
    interfered: interfered.value, change: interfered.value ? change.value : undefined,
    extra: more.map(s => ({ time: s.time, value: Number(normalized(extra[s.time]!)) })),
  })
}
</script>

<template>
  <div class="entry">
    <p>{{ checkLabel }}</p>
    <p>预测 {{ formatHHmm(primaryTime) }} 约 {{ prediction }} mmol/L</p>
    <p v-if="quality.reasons.length && (completed || quality.quality === 'excluded')" class="why">{{ quality.reasons.join('。') }}。{{ quality.quality === 'excluded' ? '保留记录，不计入误差。' : '仅供日常对照。' }}</p>
    <p v-if="quality.low" class="low">这段时间有低血糖记录，请先和医生核对。</p>
    <template v-if="!completed">
      <p v-if="matches.length > hits.length" class="why">附近有读数已用于另一条复盘。请只填另一次实际测量，没有就留空。</p>
      <div v-if="hits.length" class="match">
        <strong>{{ hits.length === 1 ? '已找到实测，请核对时间和数值' : '有多条实测，请选一条' }}</strong>
        <label v-for="b in hits" :key="b.id" class="check">
          <input type="radio" :name="'reading-' + t.id" :checked="selected?.id === b.id" :disabled="busy" @change="choice = b.id">
          {{ formatHHmm(b.time) }}　{{ b.value }} mmol/L（{{ b.source === 'trial' ? '试算' : b.source === 'manual' ? '手记' : '复盘' }}）
        </label>
        <label class="check"><input type="radio" :name="'reading-' + t.id" :checked="choice === ''" :disabled="busy" @change="choice = ''">都不对，自己填写</label>
      </div>
      <label v-if="!hits.length || choice === ''" class="line">对照微泰 App 的历史曲线，填 {{ formatHHmm(r.dueAt) }} 的实际血糖（mmol/L）
        <input v-model="text" class="f-actual" inputmode="decimal" autocomplete="off" :disabled="busy">
      </label>
      <p class="plan-label">和原计划一样吗？有变化请勾选。</p>
      <label class="check"><input v-model="interfered" class="f-interfered" type="checkbox" :disabled="busy">有干扰（运动/加餐/漏记/生病）</label>
      <p v-if="!interfered" class="note">勾选后保留读数，不计入平均误差。</p>
      <div v-if="interfered">
        <select v-model="change" class="change-kind" aria-label="变化原因" :disabled="busy">
          <option value="other">临时运动、生病或其他情况</option>
          <option value="meal">吃的和原计划不同</option>
          <option value="dose">打针有变化</option>
        </select>
        <p>会保留实测血糖，不计入误差。原计划不会被改动。</p>
      </div>
    </template>
    <div v-else class="main-point">
      <p>核对时实测 {{ dayTime(primaryTime) }}　{{ r.actualBg }} mmol/L</p>
      <p v-if="!quality.reasons.length">记录完整，可供核对。</p>
    </div>
    <details v-if="slots.length" :open="!!completed" class="other-times">
      <summary>补记其他时点（选填）</summary>
      <p>对照历史曲线，有哪个时间的读数就填哪个，没测可以留空。单位 mmol/L。</p>
      <div v-for="s in slots" :key="s.time">
        <div v-if="s.hits.length" class="known">
          <strong>{{ s.label }}</strong>
          <div v-for="b in s.hits" :key="b.id">已记 {{ formatHHmm(b.time) }}　{{ b.value }} mmol/L</div>
          <p v-if="s.hits.length > 1">附近有多条读数，这个时点不计入分析。</p>
        </div>
        <label v-else class="slot">
          <span>{{ s.label }}<br>{{ dayTime(s.time).slice(5) }}</span>
          <input v-model="extra[s.time]" class="extra-reading" inputmode="decimal" autocomplete="off" :disabled="busy" placeholder="实测值">
        </label>
      </div>
    </details>
    <a v-if="interfered || completed || quality.quality === 'excluded'" class="edit" :href="'#/records?trial=' + encodeURIComponent(t.id)">去记录核对或修改</a>
    <template v-if="!completed">
      <div class="actions" :class="{ stacked: selected }">
        <van-button type="primary" class="save-btn" :disabled="busy || (hits.length > 0 && !selected && choice !== '')" @click="submit">{{ selected ? '用这条完成复盘' : '保存' }}</van-button>
        <van-button :disabled="busy" @click="$emit('remove', t)">删除这条</van-button>
      </div>
    </template>
    <van-button v-else-if="slots.some(s => !s.hits.length)" block type="primary" :disabled="busy" @click="submit">保存补记</van-button>
  </div>
</template>

<style scoped>
.entry { color: var(--c-text); }
p { margin: 6px 0; color: var(--c-text-2); }
.note { font-size: 16px; margin-top: 0; }
.plan-label { font-weight: 600; color: var(--c-text); margin-top: 14px; }
.match, .why, .low, .known { margin-top: 12px; padding: 12px; background: var(--c-primary-bg); border-radius: 12px; }
.why { background: var(--c-high-bg); color: var(--c-high-text); }
.low { background: var(--c-hypo-bg); color: var(--c-hypo-text); }
.line { display: block; margin-top: 12px; }
.f-actual, .extra-reading, select { display: block; width: 100%; min-height: 48px; margin-top: 6px; padding: 8px 12px; border: 1px solid var(--c-field); border-radius: 10px; font-size: 19px; background: var(--c-card); }
select { font-size: 17px; }
.check { display: flex; align-items: center; gap: 8px; min-height: 48px; }
.check input { margin: 0; width: 22px; height: 22px; flex: none; accent-color: var(--c-primary); }
.slot { display: grid; grid-template-columns: 1fr minmax(90px, 38%); align-items: center; padding: 8px 0; }
.other-times { border-block: 1px solid var(--c-border); margin-block: 10px 14px; }
.other-times[open] { padding-bottom: 12px; }
summary, .edit { cursor: pointer; color: var(--c-primary-text); padding: 10px 0; min-height: 48px; font-weight: 600; }
.edit { display: block; margin-bottom: 6px; }
.actions { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
.actions.stacked { grid-template-columns: 1fr; }
</style>
