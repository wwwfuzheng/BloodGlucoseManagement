<script setup lang="ts">
import { onMounted, reactive } from 'vue'
import { showConfirmDialog, showFailToast } from 'vant'
import { checkTargets } from '../../engine/bounds'
import type { Targets } from '../../engine/types'
import { useProfileStore } from '../../stores/profile'
import { msg, parse, saved } from './shared'

const store = useProfileStore()
const TARGET_FIELDS: { key: keyof Targets; label: string }[] = [
  { key: 'target', label: '目标血糖' }, { key: 'bandLow', label: '理想区间下界' }, { key: 'bandHigh', label: '理想区间上界' },
  { key: 'hypo', label: '低血糖线' }, { key: 'safeLow', label: '安全下限' }, { key: 'high', label: '高血糖线' },
]
const targetText = reactive<Record<keyof Targets, string>>({ target: '', bandLow: '', bandHigh: '', hypo: '', safeLow: '', high: '' })
async function saveTargets() {
  const t = {} as Targets
  for (const f of TARGET_FIELDS) t[f.key] = parse(targetText[f.key])
  const err = checkTargets(t)
  if (err) { showFailToast(err); return }
  try { await store.updateProfile({ targets: t }); saved() } catch (e) { showFailToast(msg(e, '保存失败')) }
}
async function setCalibration(on: boolean) {
  if (!on) {
    try {
      await showConfirmDialog({ title: '关闭校准期', message: '关闭后目标值不再上浮，建议会更接近你设定的目标。确定关闭吗？' })
    } catch { return }
  }
  try { await store.updateProfile({ calibrationMode: on }) } catch (e) { showFailToast(msg(e, '保存失败')) }
}
onMounted(() => {
  const p = store.profile
  if (!p) return
  for (const f of TARGET_FIELDS) targetText[f.key] = String(p.targets[f.key])
})
</script>

<template>
  <div class="sec" v-if="store.profile">
    <p>下面的血糖单位都是 mmol/L。低于安全下限会提示偏低，低于低血糖线会暂停试算。修改前请和医生核对。</p>
    <van-cell-group inset>
      <van-field v-for="f in TARGET_FIELDS" :key="f.key" v-model="targetText[f.key]" :name="'t-' + f.key" :label="f.label" type="number" />
    </van-cell-group>
    <van-button class="save" type="primary" block @click="saveTargets">保存目标值</van-button>
    <van-cell-group inset>
      <van-cell center :title="store.profile.calibrationMode ? '校准期已开启' : '校准期已关闭'" label="开启时试算目标会稍高一些">
        <template #right-icon>
          <van-switch aria-label="校准期" :model-value="store.profile.calibrationMode" size="40px" @update:model-value="setCalibration" />
        </template>
      </van-cell>
    </van-cell-group>
  </div>
</template>

<style scoped>
p { margin: 4px 0 12px; color: var(--c-text-2); }
.save { margin: 12px 0; }
.van-switch { flex-shrink: 0; margin-left: 8px; }
</style>
