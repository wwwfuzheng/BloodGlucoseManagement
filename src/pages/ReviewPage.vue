<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { showConfirmDialog, showFailToast } from 'vant'
import { formatHHmm, localDateKey } from '../engine/time'
import { predictedAt, reviewStats, shouldOfferExitCalibration } from '../engine/review'
import { newId, useRepository } from '../data/repo'
import type { TrialRecord } from '../data/schema'
import { useProfileStore } from '../stores/profile'
import PageHeader from '../components/ui/PageHeader.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import ReviewChart from '../components/ReviewChart.vue'

const profile = useProfileStore()
const due = ref<TrialRecord[]>([])
const stats = ref(reviewStats([]))
const inputs = reactive<Record<string, { text: string; interfered: boolean }>>({})
const saving = reactive<Record<string, boolean>>({})
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

async function refresh() {
  const repo = useRepository()
  const [d, all] = await Promise.all([repo.listDueReviews(Date.now()), repo.listTrials()])
  for (const t of d) inputs[t.id] ??= { text: '', interfered: false }
  due.value = d
  stats.value = reviewStats(all)
}
onMounted(() => { refresh().catch(() => { due.value = [] }) })

const mmdd = (t: number) => `${localDateKey(t).slice(5)} ${formatHHmm(t)}`
function title(t: TrialRecord): string {
  const f = t.form
  const bg = f.bg !== undefined ? f.bg : '—'
  const carbs = f.carbs ? `，碳水 ${f.carbs} 克` : ''
  return `${mmdd(t.createdAt)} 试算：血糖 ${bg}，${f.units} 单位${carbs}`
}
const predicted = (t: TrialRecord) => {
  const v = predictedAt(t.prediction, t.review!.dueAt)
  // 模型值可能低于 2 甚至为负，显示最低到 "<2"
  const shown = !Number.isFinite(v) ? '—' : v < 2 ? '<2' : v.toFixed(1)
  return `预测 ${formatHHmm(t.review!.dueAt)} 约 ${shown}`
}

async function save(t: TrialRecord) {
  const id = t.id
  if (saving[id]) return
  const inp = inputs[id]!
  const actualBg = inp.text.trim() === '' ? NaN : Number(inp.text)
  if (!Number.isFinite(actualBg) || actualBg < 1.1 || actualBg > 33.3) { showFailToast('血糖应在 1.1–33.3 之间'); return }
  saving[id] = true
  try {
    const repo = useRepository()
    const now = Date.now()
    const trial = plain({ ...t, review: { ...t.review!, actualBg, interfered: inp.interfered, filledAt: now } })
    const reading = plain({ id: newId(), time: t.review!.dueAt, value: actualBg, source: 'review' as const })
    await repo.transaction(async () => {
      await repo.saveTrial(trial)
      await repo.saveBg(reading)
    })
    await refresh()
  } catch (err) {
    showFailToast(err instanceof Error ? err.message : '保存失败')
  } finally {
    saving[id] = false
  }
}

const offerExit = computed(() => shouldOfferExitCalibration(profile.profile?.calibrationMode ?? false, stats.value.clean))
async function exitCalibration() {
  try {
    await showConfirmDialog({ message: '切换后建议会按正常目标值计算，确定吗？' })
  } catch { return }
  try {
    await profile.updateProfile({ calibrationMode: false })
  } catch (err) {
    showFailToast(err instanceof Error ? err.message : '切换失败')
  }
}
const delayHours = computed(() => Math.round(((profile.profile?.reviewDelayMin ?? 180) / 60) * 10) / 10)
const signed = (x: number) => (Math.abs(x) < 0.05 ? '0.0' : (x > 0 ? '+' : '') + x.toFixed(1))
</script>

<template>
  <main class="page review-page">
    <PageHeader title="复盘" />

    <EmptyState v-if="due.length === 0" title="还没有待复盘的试算"
      :desc="`每次试算并确认后，约 ${delayHours} 小时会出现在这里，对照微泰 App 填实际血糖，用来校准预测`" />
    <van-cell-group v-for="t in due" :key="t.id" inset class="review-card">
      <van-cell :title="title(t)" :label="predicted(t)" />
      <div class="fill">
        <label class="line">对照微泰 App 的历史曲线，填 {{ formatHHmm(t.review!.dueAt) }} 的实际血糖
          <input v-model="inputs[t.id]!.text" class="f-actual" inputmode="decimal">
        </label>
        <label class="line check"><input v-model="inputs[t.id]!.interfered" class="f-interfered" type="checkbox">有干扰（运动/加餐/漏记/生病）</label>
        <van-button type="primary" size="small" class="save-btn" :disabled="saving[t.id]" @click="save(t)">保存</van-button>
      </div>
    </van-cell-group>

    <section class="stats">
      <h3 class="section-title">统计</h3>
      <p class="counts">已复盘 {{ stats.filled }} 次，有效 {{ stats.clean }} 次</p>
      <template v-if="stats.clean > 0">
        <div class="tiles">
          <div class="tile tile-clean"><div class="tile-label">有效复盘</div><div class="tile-value">{{ stats.clean }} 次</div></div>
          <div class="tile tile-mean"><div class="tile-label">平均误差</div><div class="tile-value">{{ signed(stats.meanError) }}</div></div>
          <div class="tile tile-mae"><div class="tile-label">平均绝对误差</div><div class="tile-value">{{ stats.mae.toFixed(1) }}</div></div>
        </div>
        <ReviewChart :pairs="stats.pairs" />
      </template>
      <p v-else class="none">还没有有效复盘</p>
      <div v-if="offerExit" class="exit">
        <span>已有 {{ stats.clean }} 次有效复盘，可以切换到正常目标值<br><span class="exit-stats">平均绝对误差 {{ stats.mae.toFixed(1) }}，平均误差 {{ signed(stats.meanError) }}</span></span>
        <van-button size="small" type="primary" class="exit-btn" @click="exitCalibration">切换</van-button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.review-card { margin-top: 12px; }
.fill { padding: 8px 16px 12px; }
.line { display: block; margin: 8px 0; font-size: 14px; }
.line input:not([type='checkbox']) { display: block; width: 100%; margin-top: 6px; padding: 6px; border: 1px solid var(--c-border); border-radius: 4px; box-sizing: border-box; }
.check input { margin-right: 6px; }
.stats { padding: 16px 0; }
.counts, .none { font-size: 14px; color: var(--c-text-2); margin: 8px 0; }
.tiles { display: flex; gap: 8px; margin: 12px 0; }
.tile { flex: 1; min-width: 0; background: var(--c-card); border-radius: var(--radius); box-shadow: var(--shadow-card); padding: 12px 8px; text-align: center; }
.tile-label { font-size: 14px; color: var(--c-text-2); }
.tile-value { margin-top: 4px; font-size: 20px; font-weight: 600; color: var(--c-text); }
.exit-stats { color: var(--c-text-2); font-size: 14px; }
.exit { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 12px; }
</style>
