<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { showConfirmDialog, showFailToast, showSuccessToast } from 'vant'
import { paramsOf } from '../engine/params'
import { formatHHmm, localDateKey } from '../engine/time'
import { useProfileStore, validSource } from '../stores/profile'
import { useCalibrateStore } from '../stores/calibrate'
import { adoptionBlock, habitEstimate } from '../ui/candidate'
import { compareCandidate } from '../ui/reviewInsights'
import type { ReviewRow } from '../ui/reviewEvidence'
import { keptText } from '../ui/paramText'
import { confirmNearEstimate } from '../pages/confirmParams'

const props = defineProps<{ rows: ReviewRow[] }>()
const profile = useProfileStore()
const calib = useCalibrateStore()
const candidate = computed(() => profile.profile?.candidate)
const report = computed(() => candidate.value && compareCandidate(props.rows, candidate.value, profile.params && paramsOf(profile.params)))
// 候选只改全天系数和敏感系数，早餐系数和早上会升沿用现在的
const kept = computed(() => profile.params ? keptText(paramsOf(profile.params)) : [])
const checked = ref(false)
const sourceMessage = ref('')
watch(report, async (value, _, onCleanup) => {
  checked.value = false
  const c = candidate.value, p = profile.profile
  if (!c || !p || !value) return
  let current = true
  onCleanup(() => { current = false })
  sourceMessage.value = '正在核对专项记录'
  try {
    const valid = await validSource(p, c)
    if (current) sourceMessage.value = valid ? '' : '设置或专项记录已变化，无法继续对照。请放弃这组候选。'
  } catch {
    if (current) sourceMessage.value = '读取专项记录失败，请重新打开复盘。'
  }
}, { immediate: true })
const block = computed(() => sourceMessage.value || (report.value && adoptionBlock(report.value)))

async function discard() {
  const c = candidate.value
  if (!c) return
  try {
    await showConfirmDialog({ title: '放弃候选系数', message: '停止观察，当前系数和历史记录保留。' })
  } catch { return }
  try { await calib.discard(c.id); showSuccessToast('已放弃候选') }
  catch (e) { showFailToast(e instanceof Error ? e.message : '操作失败') }
}

async function adopt() {
  const c = candidate.value, p = profile.profile, current = profile.params, comparison = report.value
  if (!c || !p || !current || !comparison || !checked.value || block.value) return
  try {
    await showConfirmDialog({
      title: '确认启用候选系数',
      message: [
        `碳水系数 ${current.icr} → ${c.icr}`, `敏感系数 ${current.isf} → ${c.isf}`, ...kept.value,
        '将新建版本，之后的试算立即按新系数算。历史试算不变。',
      ].join('\n'),
      confirmButtonText: '确认启用',
    })
  } catch { return }
  if (!await confirmNearEstimate(c.icr, c.isf, habitEstimate(p))) return
  try {
    await calib.adopt(c, checked.value, comparison, Date.now())
    showSuccessToast('已启用新版本')
  } catch (e) { showFailToast(e instanceof Error ? e.message : '启用失败') }
}
</script>

<template>
  <section class="card candidate-panel">
    <template v-if="candidate && report">
      <h2>候选系数观察中</h2>
      <p>{{ localDateKey(candidate.createdAt) }} {{ formatHHmm(candidate.createdAt) }} 开始观察，来自 {{ candidate.testIds.length }} 条专项测试记录。试算仍用当前系数。</p>
      <table>
        <thead><tr><th scope="col">对照项目</th><th scope="col">当前</th><th scope="col">候选</th></tr></thead>
        <tbody>
          <tr><th scope="row">碳水系数</th><td>{{ profile.params?.icr }}</td><td>{{ candidate.icr }}</td></tr>
          <tr><th scope="row">敏感系数</th><td>{{ profile.params?.isf }}</td><td>{{ candidate.isf }}</td></tr>
          <tr><th scope="row">平均相差</th><td>{{ report.count ? '约 ' + report.currentMae.toFixed(1) : '—' }}</td><td>{{ report.count ? '约 ' + report.candidateMae.toFixed(1) : '—' }}</td></tr>
          <tr><th scope="row">漏掉低血糖</th><td>{{ report.currentMisses }} 次</td><td>{{ report.candidateMisses }} 次</td></tr>
        </tbody>
      </table>
      <p>观察以来有 {{ report.count }} 次独立复盘可核对。平均相差按同一次实测计算，单位 mmol/L。共记录 {{ report.lowCount }} 次低血糖，有干扰的也计入风险。</p>
      <p v-for="line in kept" :key="line">{{ line }}</p>
      <p v-if="candidate.icr !== profile.params?.icr">{{ profile.params?.icrBreakfast !== undefined ? '碳水系数有变化，只用按全天系数算的午餐、晚餐等复盘核对。早餐用单独的系数，不算在内。' : '碳水系数有变化，只用有进餐的复盘核对。' }}</p>
      <p>两套预测相同的读数不算独立核对。未完成或已清理的待办，药效期间记过的低血糖也会核对。</p>
      <p>手记可能漏掉低血糖，不能证明新系数安全。照常生活和记录，不用为观察额外打针、推迟进餐或刻意升高血糖。</p>
      <p v-if="block" class="notice" role="status">{{ block }}</p>
      <template v-else>
        <van-checkbox v-model="checked">我已和医生核对系数和对照结果</van-checkbox>
        <van-button class="adopt" type="primary" block :disabled="!checked || calib.busy" @click="adopt">启用候选系数</van-button>
      </template>
      <van-button class="discard" block plain :disabled="calib.busy" @click="discard">放弃候选</van-button>
    </template>
    <template v-else>
      <h2>候选系数</h2>
      <p>复盘不会自动改系数。{{ profile.params?.dawn ? '早上会升可以在「我的系数」里按建议改小或停用' : '早餐系数可以在「我的系数」里按建议订正' }}，其他系数在设置里改。改之前都请先和医生核对。商量后，可用专项测试结果建立候选，再用之后的日常试算对照。</p>
      <router-link to="/calibrate">查看专项校准</router-link>
    </template>
  </section>
</template>

<style scoped>
h2 { margin: 0; font-size: 18px; }
p { margin: 8px 0; font-size: 16px; color: var(--c-text-2); }
table { width: 100%; border-collapse: collapse; font-size: 16px; font-variant-numeric: tabular-nums; }
th, td { text-align: right; padding: 5px 0; }
th:first-child { text-align: left; }
thead { color: var(--c-primary-text); }
.notice { color: var(--c-high-text); }
a { display: inline-flex; align-items: center; color: var(--c-primary-text); min-height: 44px; }
.van-checkbox, .van-button { min-height: 44px; margin-top: 8px; }
</style>
