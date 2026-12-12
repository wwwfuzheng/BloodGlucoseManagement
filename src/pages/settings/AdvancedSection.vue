<script setup lang="ts">
import { computed, onMounted, reactive, watch } from 'vue'
import { showFailToast } from 'vant'
import { validateCurve } from '../../engine/insulinCurve'
import type { CurveModel, InsulinId } from '../../engine/types'
import { useProfileStore } from '../../stores/profile'
import { insLabel, msg, parse, saved } from './shared'

const store = useProfileStore()
const curveIds = computed<InsulinId[]>(() => {
  const p = store.profile
  if (!p) return []
  return [...new Set<InsulinId>([p.bolusInsulinId, p.basalHabit.insulinId])]
})
const curveText = reactive<Record<string, { tp: string; td: string; r: string }>>({})
const curveErr = reactive<Record<string, string>>({})
function initCurves() {
  for (const id of curveIds.value) {
    const m = store.catalog[id].model
    curveText[id] = m.type === 'exponential' ? { tp: String(m.tp), td: String(m.td), r: '' } : { tp: '', td: '', r: String(m.r) }
    curveErr[id] = ''
  }
}
const modelType = (id: InsulinId) => store.catalog[id].model.type
async function saveCurve(id: InsulinId) {
  const t = curveText[id]
  if (!t) return
  let model: CurveModel
  if (modelType(id) === 'exponential') model = { type: 'exponential', tp: parse(t.tp), td: parse(t.td) }
  else { const r = parse(t.r); model = { type: 'trapezoid', r, p: 1440, e: 1440 + r } }
  const bad = Object.values(model).some(v => typeof v === 'number' && !Number.isFinite(v))
  const err = bad ? '请填写有效的数字' : validateCurve(model)
  curveErr[id] = err ?? ''
  if (err) return
  try {
    await store.updateProfile({ curveOverrides: { ...store.profile!.curveOverrides, [id]: model } })
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}
async function resetCurve(id: InsulinId) {
  try {
    const next = { ...store.profile!.curveOverrides }
    delete next[id]
    await store.updateProfile({ curveOverrides: next })
    initCurves()
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}
onMounted(initCurves)
// 在「用药与习惯」里换了胰岛素后，重新载入对应曲线
watch(() => curveIds.value.join('|'), initCurves)
</script>

<template>
  <div class="sec" v-if="store.profile">
    <p class="hint">一般不需要改，除非医生或说明书给了不同的数值</p>
    <div v-for="id in curveIds" :key="id" class="curve">
      <h3>{{ insLabel(id) }}<span v-if="store.profile.curveOverrides[id]">（已调整）</span></h3>
      <template v-if="curveText[id]">
        <van-cell-group v-if="modelType(id) === 'exponential'" inset>
          <van-field v-model="curveText[id].tp" :name="`curve-${id}-tp`" label="起效到最强（分钟）" label-align="top" type="number" />
          <van-field v-model="curveText[id].td" :name="`curve-${id}-td`" label="作用总时长（分钟）" label-align="top" type="number" />
        </van-cell-group>
        <van-cell-group v-else inset>
          <van-field v-model="curveText[id].r" :name="`curve-${id}-r`" label="上升到平稳（分钟）" label-align="top" type="number" />
          <van-cell title="平台持续到 24 小时（固定）" />
        </van-cell-group>
        <p v-if="curveErr[id]" class="warn" :data-test="`curve-err-${id}`">{{ curveErr[id] }}</p>
        <div class="row">
          <van-button :name="`save-curve-${id}`" type="primary" size="small" @click="saveCurve(id)">保存曲线</van-button>
          <van-button :name="`reset-curve-${id}`" size="small" @click="resetCurve(id)">恢复默认</van-button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.hint { margin: 0 0 8px; font-size: 14px; color: var(--c-text-2); }
.row { display: flex; gap: 8px; margin-top: 12px; }
.warn { color: var(--c-hypo-text); }
h3 { margin: 12px 0 4px; font-size: 15px; }
</style>
