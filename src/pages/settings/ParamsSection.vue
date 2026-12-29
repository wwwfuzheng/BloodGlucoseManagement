<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { showConfirmDialog, showFailToast } from 'vant'
import { habitEstimate } from '../../ui/candidate'
import { checkParams } from '../../engine/bounds'
import { paramsOf } from '../../engine/params'
import { confirmNearEstimate } from '../confirmParams'
import { formatHHmm, localDateKey } from '../../engine/time'
import type { EpochMs, Params } from '../../engine/types'
import { useRepository } from '../../data/repo'
import type { ParamVersion } from '../../data/schema'
import { useProfileStore } from '../../stores/profile'
import { ENDS_OBSERVING } from '../../ui/dawnText'
import { breakfastDose, breakfastLine, dawnSpan, keptText, paramSummary } from '../../ui/paramText'
import ParamMeaning from '../../components/ParamMeaning.vue'
import { msg, parse, saved } from './shared'

const store = useProfileStore()
const SOURCE_LABEL: Record<ParamVersion['source'], string> = { estimated: '按习惯估算', manual: '手动设置', calibrated: '校准' }
const sourceLabel = (v: ParamVersion) => v.restoredFrom ? '恢复历史版本' : SOURCE_LABEL[v.source]
const fmtTime = (t: EpochMs) => `${localDateKey(t)} ${formatHHmm(t)}`

const icrText = ref('')
const isfText = ref('')
const breakfastText = ref('')
function fillFields(v: { icr: number; isf: number; icrBreakfast?: number } | undefined) {
  icrText.value = String(v?.icr ?? '')
  isfText.value = String(v?.isf ?? '')
  breakfastText.value = String(v?.icrBreakfast ?? '')
}
const versions = ref<ParamVersion[]>([])
const estimate = computed(() => store.profile && habitEstimate(store.profile))
/** 正在存。保存、停用、恢复共用，连点两下不会存两版 */
const busy = ref(false)
async function restore(v: ParamVersion) {
  if (busy.value || !store.params) return
  const current = store.params
  // 早上会升不跟着恢复，免得绕过启用条件
  const from = paramsOf(current), to: Params = { ...paramsOf(v), dawn: undefined }
  try {
    await showConfirmDialog({
      title: '恢复系数并启用新版本',
      message: [
        ...paramLines(from, to),
        ...(from.dawn || v.dawn ? ['「早上会升」不会一起恢复，恢复后是停用的。要用请到专项校准重新启用。'] : []),
        '请先和医生核对。仅恢复系数，保存后立即生效，结束候选观察。历史记录保留。',
      ].join('\n'),
      confirmButtonText: '已核对，恢复',
    })
  } catch { return }
  if (!(await confirmNearEstimate(v.icr, v.isf, estimate.value))) return
  if (busy.value || store.params?.id !== current.id) return
  busy.value = true
  try {
    await store.setParams(to, Date.now(), { restoredFrom: v.id })
    fillFields(to)
    saved()
  } catch (e) { showFailToast(msg(e, '恢复失败')) }
  finally { busy.value = false }
}
/** 两个系数怎么变，和早餐系数怎么变；早餐系数没变时，写不变的那一项 */
function paramLines(from: Params, to: Params): string[] {
  const breakfast = breakfastLine(from, to)
  return [`碳水系数 ${from.icr} → ${to.icr}`, `敏感系数 ${from.isf} → ${to.isf}`, ...(breakfast ? [breakfast] : keptText(to))]
}
const endsObserving = () => (store.profile?.candidate ? [ENDS_OBSERVING] : [])
/** 现在或改后有早餐系数，或者启用了早上会升时，保存前先写明它会怎样；都没有就不弹窗 */
async function confirmSave(from: Params, to: Params): Promise<boolean> {
  const change = breakfastLine(from, to)
  if (!change && keptText(to).length === 0) return true
  const lines = [...paramLines(from, to), ...(to.dawn ? endsObserving() : [])]
  if (change) {
    lines.push(breakfastDose(from, to), '请先和医生核对。')
    // 1e-9：避免刚好四成时因为小数误差多出这一句
    if (to.icrBreakfast !== undefined && to.icr / to.icrBreakfast > 1.4 + 1e-9) {
      lines.push('比全天多打了四成以上，请再核对一遍。')
    }
  }
  try {
    await showConfirmDialog({ title: '保存系数', message: lines.join('\n') })
    return true
  } catch { return false }
}
async function saveParams() {
  const current = store.params
  if (busy.value || !current) return
  const { dawn } = current
  const icr = parse(icrText.value), isf = parse(isfText.value)
  // 留空表示不设早餐系数；填了别的内容按超范围报错。启用了早上会升就不能有
  const icrBreakfast = dawn || breakfastText.value.trim() === '' ? undefined : Number(breakfastText.value)
  const err = checkParams(icr, isf, icrBreakfast)
  if (err) { showFailToast(err); return }
  if (!(await confirmNearEstimate(icr, isf, estimate.value))) return
  const next: Params = { icr, isf, icrBreakfast, dawn }
  if (!(await confirmSave(paramsOf(current), next))) return
  if (busy.value || store.params?.id !== current.id) return
  busy.value = true
  try {
    await store.setParams(next, Date.now())
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
  finally { busy.value = false }
}
/** 只停用早上会升，用现在的系数存一版；上面填了没保存的不会一起存 */
async function stopDawn() {
  const current = store.params
  if (busy.value || !current?.dawn) return
  try {
    await showConfirmDialog({
      title: '停用「早上会升」',
      message: ['停用后，早上的参考剂量会变少。要再用，得到专项校准按当时的条件重新启用。', ...endsObserving()].join('\n'),
      confirmButtonText: '停用',
    })
  } catch { return }
  if (busy.value || store.params?.id !== current.id) return
  busy.value = true
  try {
    await store.setParams({ icr: current.icr, isf: current.isf, icrBreakfast: undefined, dawn: undefined }, Date.now())
    breakfastText.value = ''
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
  finally { busy.value = false }
}
onMounted(() => fillFields(store.params))
// 改长效习惯也会存新版本，所以不只在这里保存后才重新读
watch(() => store.params?.id, async () => { versions.value = await useRepository().listParamVersions() }, { immediate: true })
</script>

<template>
  <div class="sec">
    <div v-if="store.params" class="card"><ParamMeaning :icr="store.params.icr" :isf="store.params.isf" :icr-breakfast="store.params.icrBreakfast" :dawn="store.params.dawn" /></div>
    <p>当前来源：{{ store.params ? sourceLabel(store.params) : '—' }}</p>
    <p v-if="estimate">按习惯估算：碳水系数 {{ estimate.icr }} · 敏感系数 {{ estimate.isf }}</p>
    <p v-else>按习惯估算：暂无法估算</p>
    <van-cell-group inset>
      <van-field v-model="icrText" name="icr" label="碳水系数：1 单位胰岛素抵多少克碳水" label-align="top" type="number" />
      <van-field v-model="isfText" name="isf" label="敏感系数：1 单位胰岛素降多少 mmol/L" label-align="top" type="number" />
      <van-field v-if="!store.params?.dawn" v-model="breakfastText" name="icrBreakfast" label="早餐碳水系数（选填，04:00–10:59 吃的）" label-align="top" type="number" />
    </van-cell-group>
    <div v-if="store.params?.dawn" class="dawn-in-use">
      <p>早上会升：{{ dawnSpan(store.params.dawn) }}。已启用「早上会升」，早餐和全天用同一个碳水系数。</p>
      <router-link to="/calibrate">重新测</router-link>
      <button type="button" :disabled="busy" @click="stopDawn">停用</button>
    </div>
    <div v-else class="breakfast-help">
      <p>留空就和全天一样。</p>
      <router-link to="/review?tab=params">不知道填多少？看推荐</router-link>
      <p>如果以前为了早餐把全天的数改小过，请和医生商量要不要改回去。</p>
    </div>
    <p v-if="store.profile?.candidate">保存系数或恢复历史版本会结束候选观察。</p>
    <van-button class="save" type="primary" block @click="saveParams">保存系数</van-button>
    <van-cell-group inset class="calibrate">
      <van-cell class="calibrate-entry" title="专项校准" label="分四步：看长效稳不稳、早上会升多少，再测准全天碳水系数和敏感系数。开始前先和医生确认" is-link to="/calibrate" />
    </van-cell-group>
    <h3>版本历史</h3>
    <ul class="history">
      <li v-for="v in versions" :key="v.id">
        <div>
          {{ fmtTime(v.createdAt) }} · {{ sourceLabel(v) }}
          <br />{{ paramSummary(paramsOf(v)) }}
        </div>
        <strong v-if="v.id === store.params?.id">当前使用</strong>
        <button v-else type="button" :disabled="busy" @click="restore(v)">恢复此版本</button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.save, .calibrate { margin-top: 12px; }
.breakfast-help, .dawn-in-use { font-size: 16px; color: var(--c-text-2); }
.breakfast-help p, .dawn-in-use p { margin: 8px 0 0; }
.breakfast-help a, .dawn-in-use a { display: inline-flex; align-items: center; min-height: 44px; color: var(--c-primary-text); }
.dawn-in-use a { margin-right: 20px; }
.history { padding-left: 0; list-style: none; font-size: 16px; color: var(--c-text-2); }
.history li { display: flex; gap: 8px; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.history strong, .history button { flex: none; color: var(--c-primary-text); }
.history button, .dawn-in-use button { min-height: 44px; font-size: 16px; border: 0; border-radius: 8px; background: var(--c-primary-bg); }
.dawn-in-use button { min-width: 72px; color: var(--c-primary-text); }
h3 { margin: 16px 0 8px; font-size: 18px; }
</style>
