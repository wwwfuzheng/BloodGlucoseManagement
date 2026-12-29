<script setup lang="ts">
import { computed, ref } from 'vue'
import { showConfirmDialog, showFailToast, showSuccessToast } from 'vant'
import { givesMore, type DawnState } from '../../engine/dawnTest'
import { useCalibrateStore } from '../../stores/calibrate'
import { dawnDialog } from '../../stores/dawn'
import { useProfileStore } from '../../stores/profile'
import { changeText, dawnLines } from '../../ui/dawnText'

/** 第 2 步测出来的结果，和启用、改大、改小、停用的按钮。改之前弹窗核对，保存时再按最新记录重算 */
const props = defineProps<{ state: DawnState }>()
const emit = defineEmits<{ reload: [] }>()
const calib = useCalibrateStore()
const profile = useProfileStore()

const inUse = computed(() => profile.params?.dawn)
const lines = computed(() => dawnLines(props.state, inUse.value))
const change = computed(() => props.state.change)
/** 测试没结束时不能启用、改大，只写结果；改小和停用随时可以 */
const action = computed(() => change.value && !(calib.running && givesMore(change.value)) ? changeText(change.value).action : undefined)
/** 从点按钮到存完：连点两下只弹一次窗 */
const asking = ref(false)

async function save() {
  const shown = change.value
  if (asking.value || calib.busy || !shown || !action.value) return
  const dialog = dawnDialog(action.value, shown, Date.now())
  if (!dialog) return
  asking.value = true
  try {
    try { await showConfirmDialog(dialog) } catch { return }
    try {
      await calib.saveDawn(shown, 'tests', Date.now())
      showSuccessToast('已保存')
    } catch (e) {
      showFailToast(e instanceof Error ? e.message : '保存失败')
      // 多半是别处改过设置或又记了东西：都重新读，再点时看到的才是最新的
      try { await profile.load() } catch { /* 读不到就先用现在的，保存时还会再核对 */ }
      emit('reload')
    }
  } finally { asking.value = false }
}
</script>

<template>
  <div v-if="lines.length > 0 || action" class="dawn-result">
    <p v-for="line in lines" :key="line">{{ line }}</p>
    <van-button v-if="action" class="save-dawn" block type="primary" :loading="asking || calib.busy" @click="save">{{ action }}</van-button>
  </div>
</template>

<style scoped>
.dawn-result { margin-top: 8px; font-size: 17px; }
p { margin: 8px 0 0; }
.save-dawn { min-height: 44px; margin-top: 12px; }
</style>
