<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { showFailToast } from 'vant'
import { estimateParams } from '../../engine/params'
import { checkParams } from '../../engine/bounds'
import { confirmNearEstimate } from '../confirmParams'
import { INSULINS } from '../../engine/insulins'
import { formatHHmm, localDateKey } from '../../engine/time'
import type { EpochMs } from '../../engine/types'
import { useRepository } from '../../data/repo'
import type { ParamVersion } from '../../data/schema'
import { useProfileStore } from '../../stores/profile'
import { msg, parse, saved } from './shared'

const store = useProfileStore()
const SOURCE_LABEL: Record<ParamVersion['source'], string> = { estimated: '按习惯估算', manual: '手动设置', calibrated: '校准' }
const fmtTime = (t: EpochMs) => `${localDateKey(t).slice(5)} ${formatHHmm(t)}`

const icrText = ref('')
const isfText = ref('')
const versions = ref<ParamVersion[]>([])
const estimate = computed(() => {
  const p = store.profile
  if (!p) return null
  return estimateParams({
    bolusHabit: p.bolusHabit, basalHabit: p.basalHabit, weightKg: p.weightKg,
    bolusFamily: INSULINS[p.bolusInsulinId].family === 'regular' ? 'regular' : 'rapid',
  })
})
async function loadVersions() { versions.value = await useRepository().listParamVersions() }
async function saveParams() {
  const icr = parse(icrText.value), isf = parse(isfText.value)
  const err = checkParams(icr, isf)
  if (err) { showFailToast(err); return }
  if (!(await confirmNearEstimate(icr, isf, estimate.value))) return
  try {
    await store.setParams(icr, isf, 'manual', Date.now())
    await loadVersions()
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}
onMounted(async () => {
  icrText.value = String(store.params?.icr ?? '')
  isfText.value = String(store.params?.isf ?? '')
  await loadVersions()
})
</script>

<template>
  <div class="sec">
    <p>当前来源：{{ store.params ? SOURCE_LABEL[store.params.source] : '—' }}</p>
    <p v-if="estimate">按习惯估算：碳水系数 {{ estimate.icr }} · 敏感系数 {{ estimate.isf }}</p>
    <p v-else>按习惯估算：暂无法估算</p>
    <van-cell-group inset>
      <van-field v-model="icrText" name="icr" label="碳水系数：1 单位胰岛素抵多少克碳水" label-align="top" type="number" />
      <van-field v-model="isfText" name="isf" label="敏感系数：1 单位胰岛素降多少 mmol/L" label-align="top" type="number" />
    </van-cell-group>
    <van-button class="save" type="primary" block @click="saveParams">保存系数</van-button>
    <van-cell-group inset class="calibrate">
      <van-cell class="calibrate-entry" title="快速校准" label="分三步把两个系数测出来，约 3–5 天" is-link to="/calibrate" />
    </van-cell-group>
    <h3>版本历史</h3>
    <ul class="history">
      <li v-for="v in versions" :key="v.id">{{ fmtTime(v.createdAt) }}　碳水系数 {{ v.icr }} · 敏感系数 {{ v.isf }}　{{ SOURCE_LABEL[v.source] }}</li>
    </ul>
  </div>
</template>

<style scoped>
.save, .calibrate { margin-top: 12px; }
.history { padding-left: 0; list-style: none; font-size: 14px; color: var(--c-text-2); }
h3 { margin: 12px 0 4px; font-size: 15px; }
</style>
