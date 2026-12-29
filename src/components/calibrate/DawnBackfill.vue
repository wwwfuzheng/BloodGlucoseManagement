<script setup lang="ts">
import { computed, ref } from 'vue'
import { showFailToast, showSuccessToast, showToast } from 'vant'
import { CALIB } from '../../engine/calibrate'
import { wentLow } from '../../engine/dawnTest'
import { localDateKey, localTimeOn } from '../../engine/time'
import type { EpochMs } from '../../engine/types'
import { useCalibrateStore } from '../../stores/calibrate'
import { useProfileStore } from '../../stores/profile'
import { clockAt, readingClocks, steadyText } from '../../ui/calibrate'
import DecimalInput from '../DecimalInput.vue'

/** 补记一个早上：没在应用里开始，事后对照血糖仪的历史曲线填 */
const props = defineProps<{ now: EpochMs }>()
const emit = defineEmits<{ reload: [] }>()
const calib = useCalibrateStore()
const profile = useProfileStore()

const HOUR = 3_600_000, DAY = 24 * HOUR
const EMPTY = ['', '', '', '', '']
const open = ref(false)
const date = ref(''), time = ref('')
const readings = ref([...EMPTY])
const steady = ref(false)

// 过了 10:00，7 天前的那个早上已经超出范围，从后一天起
const firstDay = computed(() => localDateKey(props.now - CALIB.backfillDays * DAY + (24 - CALIB.dawnUntilHour) * HOUR))
const today = computed(() => localDateKey(props.now))
/** 填了时间就写出 5 个钟点，不用自己加 */
const labels = computed(() => {
  if (!time.value) return ['开始时', '满 1 小时', '满 2 小时', '满 3 小时', '满 4 小时']
  const start = startedAt() ?? localTimeOn(props.now, time.value)
  return [clockAt(start), ...readingClocks(start)]
})
function startedAt(): EpochMs | undefined {
  if (!date.value || !time.value) return undefined
  const [year, month, day] = date.value.split('-').map(Number)
  return localTimeOn(new Date(year!, month! - 1, day).getTime(), time.value)
}
const num = (s: string): number => (s.trim() === '' ? NaN : Number(s))

async function save() {
  if (calib.busy) return
  const start = startedAt()
  if (start === undefined) { showFailToast('请先填日期和开始时间'); return }
  try {
    const test = await calib.logDawn({ startedAt: start, readings: readings.value.map(num), steady: steady.value }, Date.now())
    date.value = time.value = ''
    readings.value = [...EMPTY]
    steady.value = open.value = false
    if (wentLow(test)) showToast('已记下，中途偏低，这次不算')
    else showSuccessToast('已保存')
  } catch (e) {
    showFailToast(e instanceof Error ? e.message : '保存失败')
    // 可能是别处改过设置或又记了东西：重新读，填的都留着
    try { await profile.load() } catch { /* 读不到就先用现在的，保存时还会再核对 */ }
    emit('reload')
  }
}
</script>

<template>
  <div class="backfill">
    <button type="button" class="toggle" :aria-expanded="open" @click="open = !open">补记一个早上</button>
    <div v-if="open" class="form">
      <p>{{ CALIB.backfillDays }} 天内有一个早上没吃、没打短效，也满了 4 小时，可以对照血糖仪的历史曲线补填。别的条件和「怎么测」里的一样。开始时血糖要平稳或慢慢上升，正在降或升得很快的不能用。</p>
      <div class="grid">
        <label>日期<input v-model="date" name="date" type="date" :min="firstDay" :max="today"></label>
        <label>开始时间<input v-model="time" name="time" type="time"></label>
      </div>
      <p>这几个时刻的血糖</p>
      <div class="grid">
        <label v-for="(label, i) in labels" :key="i">{{ label }}
          <DecimalInput v-model="readings[i]!" :name="`b${i}`" />
        </label>
      </div>
      <van-checkbox v-model="steady" class="steady" shape="square">{{ steadyText('那天') }}</van-checkbox>
      <van-button class="save-backfill" block plain type="primary" :loading="calib.busy" @click="save">保存这次</van-button>
    </div>
  </div>
</template>

<style scoped>
.backfill { margin-top: 8px; }
.toggle { display: block; width: 100%; min-height: 44px; border: 0; background: none; color: var(--c-primary-text); font-size: 17px; font-weight: 600; }
.form { padding-top: 8px; border-top: 1px solid var(--c-border); }
p { margin: 8px 0; font-size: 16px; color: var(--c-text-2); }
.grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px 12px; }
label { min-width: 0; font-size: 16px; color: var(--c-text-2); }
/* appearance: none：iOS 的日期、时间框默认会比格子宽，没填时还会变矮 */
input {
  display: block; width: 100%; min-width: 0; min-height: 44px; margin-top: 6px; padding: 6px 10px; border: 1px solid var(--c-border);
  border-radius: 8px; background: var(--c-card); color: var(--c-text); -webkit-appearance: none; appearance: none;
}
.steady { min-height: 44px; margin: 12px 0; }
.save-backfill { min-height: 44px; }
</style>
