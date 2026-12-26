<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { showConfirmDialog, showFailToast } from 'vant'
import { habitEstimate } from '../../ui/candidate'
import { checkParams } from '../../engine/bounds'
import { paramsOf } from '../../engine/params'
import { confirmNearEstimate } from '../confirmParams'
import { formatHHmm, localDateKey } from '../../engine/time'
import type { EpochMs } from '../../engine/types'
import { useRepository } from '../../data/repo'
import type { ParamVersion } from '../../data/schema'
import { useProfileStore } from '../../stores/profile'
import ParamMeaning from '../../components/ParamMeaning.vue'
import { msg, parse, saved } from './shared'

const store = useProfileStore()
const SOURCE_LABEL: Record<ParamVersion['source'], string> = { estimated: '按习惯估算', manual: '手动设置', calibrated: '校准' }
const sourceLabel = (v: ParamVersion) => v.restoredFrom ? '恢复历史版本' : SOURCE_LABEL[v.source]
const fmtTime = (t: EpochMs) => `${localDateKey(t)} ${formatHHmm(t)}`

const icrText = ref('')
const isfText = ref('')
const versions = ref<ParamVersion[]>([])
const estimate = computed(() => store.profile && habitEstimate(store.profile))
const restoring = ref(false)
async function restore(v: ParamVersion) {
  if (restoring.value || !store.params) return
  const current = store.params
  try {
    await showConfirmDialog({
      title: '恢复系数并启用新版本',
      message: `碳水系数 ${current.icr} → ${v.icr}\n敏感系数 ${current.isf} → ${v.isf}\n请先和医生核对。仅恢复这两个系数，保存后立即生效，结束候选观察。历史记录保留。`,
      confirmButtonText: '已核对，恢复',
    })
  } catch { return }
  if (!(await confirmNearEstimate(v.icr, v.isf, estimate.value))) return
  if (restoring.value || store.params?.id !== current.id) return
  restoring.value = true
  try {
    await store.setParams(paramsOf(v), Date.now(), { restoredFrom: v.id })
    icrText.value = String(v.icr)
    isfText.value = String(v.isf)
    await loadVersions()
    saved()
  } catch (e) { showFailToast(msg(e, '恢复失败')) }
  finally { restoring.value = false }
}
async function loadVersions() { versions.value = await useRepository().listParamVersions() }
async function saveParams() {
  const icr = parse(icrText.value), isf = parse(isfText.value)
  const err = checkParams(icr, isf)
  if (err) { showFailToast(err); return }
  if (!(await confirmNearEstimate(icr, isf, estimate.value))) return
  try {
    await store.setParams({ icr, isf, icrBreakfast: store.params?.icrBreakfast }, Date.now())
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
    <div v-if="store.params" class="card"><ParamMeaning :icr="store.params.icr" :isf="store.params.isf" /></div>
    <p>当前来源：{{ store.params ? sourceLabel(store.params) : '—' }}</p>
    <p v-if="estimate">按习惯估算：碳水系数 {{ estimate.icr }} · 敏感系数 {{ estimate.isf }}</p>
    <p v-else>按习惯估算：暂无法估算</p>
    <van-cell-group inset>
      <van-field v-model="icrText" name="icr" label="碳水系数：1 单位胰岛素抵多少克碳水" label-align="top" type="number" />
      <van-field v-model="isfText" name="isf" label="敏感系数：1 单位胰岛素降多少 mmol/L" label-align="top" type="number" />
    </van-cell-group>
    <p v-if="store.profile?.candidate">保存系数或恢复历史版本会结束候选观察。</p>
    <van-button class="save" type="primary" block @click="saveParams">保存系数</van-button>
    <van-cell-group inset class="calibrate">
      <van-cell class="calibrate-entry" title="专项校准" label="分三步把这两个系数测准，开始前先和医生确认" is-link to="/calibrate" />
    </van-cell-group>
    <h3>版本历史</h3>
    <ul class="history">
      <li v-for="v in versions" :key="v.id">
        <div>
          {{ fmtTime(v.createdAt) }} · {{ sourceLabel(v) }}
          <br />碳水系数 {{ v.icr }} · 敏感系数 {{ v.isf }}
        </div>
        <strong v-if="v.id === store.params?.id">当前使用</strong>
        <button v-else type="button" :disabled="restoring" @click="restore(v)">恢复此版本</button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.save, .calibrate { margin-top: 12px; }
.history { padding-left: 0; list-style: none; font-size: 16px; color: var(--c-text-2); }
.history li { display: flex; gap: 8px; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.history strong, .history button { flex: none; color: var(--c-primary-text); }
.history button { min-height: 44px; font-size: 16px; border: 0; border-radius: 8px; background: var(--c-primary-bg); }
h3 { margin: 16px 0 8px; font-size: 18px; }
</style>
