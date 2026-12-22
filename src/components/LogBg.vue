<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { showConfirmDialog, showFailToast, showSuccessToast } from 'vant'
import type { Trend } from '../engine/types'
import { formatHHmm, localDateKey } from '../engine/time'
import { useProfileStore } from '../stores/profile'
import { confirmQuickReview, readQuickReview, type ReviewPrompt } from '../stores/quickReview'
import { useRecordsStore } from '../stores/records'
import { useReviewBadge } from '../stores/reviewBadge'
import { ReviewError } from '../stores/reviews'
import { EXERCISE_LABEL } from '../ui/exerciseLabel'
import { toLocalInput } from '../ui/localTime'
import TrendPicker from './TrendPicker.vue'

const emit = defineEmits<{ saved: []; measured: [time: number, value: number, trend: Trend] }>()
const records = useRecordsStore()
const profile = useProfileStore()
const badge = useReviewBadge()
const show = ref(false)
const saving = ref(false)
const bgText = ref('')
const timeText = ref('')
const trend = ref<Trend>('flat')
const prompt = shallowRef<ReviewPrompt>()
const quick = computed(() => prompt.value?.quick)
const plan = computed(() => quick.value?.trial.form)
const reviewError = ref('')
const message = ref('')
let openedTime = ''

function stamp(time: number) {
  return localDateKey(time).slice(5) + ' ' + formatHHmm(time)
}

function open() {
  bgText.value = ''
  timeText.value = openedTime = toLocalInput(Date.now())
  trend.value = 'flat'
  prompt.value = undefined
  reviewError.value = ''
  show.value = true
}

async function save() {
  if (saving.value) return
  const input = bgText.value.trim().replace(/[,，。]/g, '.')
  const value = Number(input)
  if (!/^\d+(\.\d*)?$/.test(input) || value < 1.1 || value > 33.3) {
    showFailToast('血糖应在 1.1–33.3 之间'); return
  }
  const now = Date.now()
  const picked = new Date(timeText.value).getTime()
  if (!Number.isFinite(picked)) { showFailToast('请选择测量时间'); return }
  if (picked > now) { showFailToast('时间不能晚于现在'); return }
  const time = timeText.value === openedTime ? now : picked
  const reading = { time, value, trend: trend.value, source: 'manual' as const }
  saving.value = true
  try {
    let result = await records.addUniqueBg(reading, now)
    if (result.status === 'conflict') {
      try {
        await showConfirmDialog({
          title: '同一分钟有不同的血糖',
          message: `已记过 ${result.bg.value}，这次填的是 ${value}。如果是记错了，请到「记录」修改。确实又测了一次吗？`,
          confirmButtonText: '再记一次', cancelButtonText: '取消',
        })
      } catch { return }
      result = await records.addUniqueBg(reading, now, true)
    }
    message.value = result.status === 'added' ? '已记血糖' : '这次血糖已记过，沿用原记录'
    emit('measured', time, value, reading.trend)
    emit('saved')
    // 复盘读取失败不影响已提交的血糖，也不能引导用户重复保存。
    const hypo = profile.targets.hypo
    prompt.value = await readQuickReview(result.bg, now, hypo).catch(() =>
      result.bg.value < hypo ? { matches: [], low: true, lowReading: result.bg } : undefined)
    if (!prompt.value) {
      show.value = false
      showSuccessToast(message.value)
    }
  } catch (err) {
    showFailToast(err instanceof Error ? err.message : '保存失败，请重试')
  } finally {
    saving.value = false
  }
}

async function confirmPlan() {
  if (saving.value || !quick.value || reviewError.value) return
  saving.value = true
  try {
    await confirmQuickReview(quick.value, Date.now(), profile.targets.hypo)
    show.value = false
    showSuccessToast('已完成复盘')
    emit('saved')
  } catch (err) {
    reviewError.value = err instanceof ReviewError ? err.message : '复盘没能保存，请到复盘页再试。'
  } finally {
    saving.value = false
    void badge.loadDue()
  }
}
</script>

<template>
  <van-button size="small" type="primary" class="correct-btn" aria-haspopup="dialog" @click="open">记血糖</van-button>
  <van-popup v-model:show="show" position="bottom" round class="correct-sheet" aria-label="记血糖"
    :close-on-click-overlay="!saving" :close-on-popstate="!saving">
    <div v-if="prompt" class="correct-body">
      <h3 role="status">{{ message }}</h3>
      <template v-if="reviewError">
        <p role="alert">{{ reviewError }}</p>
        <a href="#/review">去复盘页核对</a>
      </template>
      <template v-else-if="quick && plan">
        <p class="measured">{{ stamp(quick.reading.time) }} 实测 <strong>{{ quick.reading.value }} mmol/L</strong></p>
        <div class="original">
          <strong>{{ stamp(quick.trial.createdAt) }} 的原计划</strong>
          <div v-if="plan.units">{{ profile.catalog[plan.insulinId].name }} {{ plan.units }} 单位</div>
          <div v-else>未记打针</div>
          <div v-if="plan.carbs">{{ formatHHmm(quick.trial.createdAt + plan.mealOffsetMin * 60000) }} 进餐，碳水 {{ plan.carbs }} 克</div>
          <div v-else>未记进餐</div>
          <div v-if="plan.exercise">{{ formatHHmm(quick.trial.createdAt + plan.exercise.offsetMin * 60000) }}
            {{ EXERCISE_LABEL[plan.exercise.kind] }} {{ plan.exercise.durationMin }} 分钟</div>
        </div>
        <p>吃的、打针、运动都和计划一样吗？有加餐、生病等情况，请选详细复盘。</p>
        <van-button block type="primary" :loading="saving" @click="confirmPlan">和计划一样，完成复盘</van-button>
        <a class="detail" :href="saving ? undefined : '#/review?trial=' + encodeURIComponent(quick.trial.id)">有变化或想补记，去详细复盘</a>
      </template>
      <template v-else>
        <p v-if="prompt.low" role="alert" class="low">
          <template v-if="prompt.lowReading">
            {{ stamp(prompt.lowReading.time) }} 实测 {{ prompt.lowReading.value }} mmol/L，低于设定的低血糖线。
          </template>
          <template v-else>这段时间有低血糖记录。</template>
          现在若仍偏低，请先处理低血糖。
        </p>
        <p v-if="prompt.matches.length">时间与下面的复盘相近。可以去核对，确认后才会计入复盘。</p>
        <a v-for="t in prompt.matches" :key="t.id" :href="'#/review?trial=' + encodeURIComponent(t.id)">
          去复盘 · {{ stamp(t.createdAt) }} 的试算
        </a>
      </template>
      <van-button block :disabled="saving" @click="show = false">{{ prompt.matches.length ? '以后再说' : '关闭' }}</van-button>
    </div>
    <div v-else class="correct-body">
      <div class="sheet-head">
        <h3>记血糖</h3>
        <button type="button" :disabled="saving" @click="show = false">取消</button>
      </div>
      <p>只记录实测血糖，不会填入试算。补记时请改成实际测量时间。</p>
      <label class="c-line"><span>血糖</span>
        <input v-model="bgText" class="c-bg" inputmode="decimal" autocomplete="off" placeholder="填实测值" :disabled="saving">
        <span>mmol/L</span>
      </label>
      <label class="c-line"><span>测量时间</span><input v-model="timeText" class="c-time" type="datetime-local" :disabled="saving"></label>
      <p>时间不改按保存时刻记。仅最近 24 小时的血糖用于当前推算。</p>
      <div class="trend-label">趋势</div>
      <TrendPicker v-model="trend" />
      <van-button block type="primary" class="c-save" :loading="saving" @click="save">保存</van-button>
    </div>
  </van-popup>
</template>

<style scoped>
.correct-btn { min-height: 44px; font-size: 17px; padding-inline: 14px; }
.correct-body { max-width: 600px; margin: auto; padding: 12px 16px calc(16px + env(safe-area-inset-bottom)); }
.sheet-head { display: flex; justify-content: space-between; align-items: center; position: sticky; top: 0; background: white; z-index: 1; }
.sheet-head button { color: var(--c-primary-text); background: none; border: none; font-size: 17px; min-height: 44px; }
h3 { margin: 0; font-size: 21px; }
p { margin: 4px 0 12px; font-size: 16px; color: var(--c-text-2); }
.c-line { display: flex; align-items: center; gap: 10px; margin: 10px 0; }
.c-line span { white-space: nowrap; }
input { flex: 1; min-width: 0; min-height: 48px; padding: 6px 8px; border: 1px solid var(--c-field); border-radius: 10px; background: white; }
.c-bg { font-size: 22px; }
.trend-label { margin-bottom: 6px; }
.c-save { margin-top: 16px; }
.measured { font-size: 18px; color: var(--c-text); }
.original, .low { padding: 12px; margin-block: 10px; border-radius: 12px; background: var(--c-primary-bg); }
.low { background: var(--c-hypo-bg); color: var(--c-hypo-text); font-weight: 600; }
a { display: block; min-height: 48px; padding: 12px; margin-bottom: 12px; border-radius: 12px; background: var(--c-primary); color: white; text-align: center; font-weight: 600; }
.detail { margin-top: 10px; background: var(--c-primary-bg); color: var(--c-primary-text); }
</style>
