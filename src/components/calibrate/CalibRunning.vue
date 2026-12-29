<script setup lang="ts">
import { computed, ref } from 'vue'
import { showConfirmDialog, showDialog, showFailToast, showSuccessToast } from 'vant'
import { forRatio } from '../../engine/calibrate'
import { wentLow } from '../../engine/dawnTest'
import type { EpochMs } from '../../engine/types'
import type { CalibRecord } from '../../data/schema'
import { formatHHmm } from '../../engine/time'
import { useRecordsStore } from '../../stores/records'
import { useCalibrateStore } from '../../stores/calibrate'
import { useProfileStore } from '../../stores/profile'
import { causeText, durationText, KIND_NAME, LOW_VOID_TEXT, readingClocks, untilText } from '../../ui/calibrate'
import DecimalInput from '../DecimalInput.vue'

const props = defineProps<{ test: CalibRecord; now: EpochMs }>()
const calib = useCalibrateStore()
const profile = useProfileStore()

const endBg = ref(''), minBg = ref(''), maxBg = ref('')
/** 早上那一步：满 1、2、3、4 小时各一个 */
const readings = ref(['', '', '', ''])
const clocks = computed(() => readingClocks(props.test.startedAt))
const records = useRecordsStore()
const endBgId = ref<string>()
const known = computed(() => records.bg.filter(b => b.time <= props.now
  && Math.floor(b.time / 60000) === Math.floor(props.test.dueAt / 60000)))
const interfered = ref(false)
const due = computed(() => props.now >= props.test.dueAt)
const started = computed(() => {
  const t = props.test
  return [`${untilText(t.startedAt, props.now)} 开始`, `起点 ${t.startBg.toFixed(1)}`,
    ...(t.units !== undefined ? [`${t.units} 单位`] : []), ...(t.carbs !== undefined ? [`${t.carbs} 克碳水`] : [])].join('，')
})
const num = (s: string): number => (s.trim() === '' ? NaN : Number(s))
const message = (e: unknown) => showFailToast(e instanceof Error ? e.message : '保存失败')

async function stopLow() {
  try { await calib.abort('low', Date.now()) } catch (e) { message(e) }
}
async function cancel() {
  try {
    await showConfirmDialog({ title: '取消这次测试', message: '这次不算，已经记下的打针、吃饭和血糖会保留。' })
  } catch { return }
  try { await calib.abort('cancelled', Date.now()) } catch (e) { message(e) }
}
async function finish() {
  try {
    const { kind } = props.test
    const values = kind === 'basal' ? { minBg: num(minBg.value), maxBg: num(maxBg.value) }
      : kind === 'dawn' ? { readings: readings.value.map(num) } : { endBg: num(endBg.value), endBgId: endBgId.value }
    const { test, cause } = await calib.finish({ ...values, interfered: interfered.value }, Date.now())
    const why = wentLow(test) ? LOW_VOID_TEXT : cause && causeText(cause)
    if (why) void showDialog({ title: '这次作废', message: why, confirmButtonText: '知道了' })
    else showSuccessToast('已保存')
  } catch (e) { message(e) }
}
</script>

<template>
  <section class="card running">
    <h2>{{ due ? '到时间了' : '进行中' }}：{{ KIND_NAME[test.kind] }}</h2>
    <p class="sub">{{ started }}</p>

    <template v-if="!due">
      <p class="left"><strong>{{ untilText(test.dueAt, now) }}</strong> 回来填血糖，还要 {{ durationText(test.dueAt - now) }}</p>
      <ul class="rules">
        <li v-if="test.kind === 'meal'">只吃这一餐，吃完后不再吃东西、不打短效、不运动。</li>
        <li v-else>到时间前不要吃东西、不要打短效、不要运动。{{ test.kind === 'dawn' ? '长效照平时的时间和剂量打。' : '' }}</li>
        <li v-if="test.kind === 'dawn'">每满 1 小时看一次血糖并记下来：{{ clocks.join('、') }}。</li>
        <li>{{ test.kind === 'dawn' ? '' : '每小时看一次血糖，' }}低于 {{ profile.targets.safeLow.toFixed(1) }} 就点下面的「偏低了，停止并补糖」。</li>
        <li>没偏低但觉得不舒服，点「取消这次」，按医生教的办法处理。</li>
        <li>应用关着时不会提醒，请自己定个闹钟。</li>
      </ul>
      <van-button class="stop-low" block type="danger" :disabled="calib.busy" @click="stopLow">偏低了，停止并补糖</van-button>
    </template>

    <template v-else>
      <template v-if="test.kind === 'basal'">
        <p class="sub">对照动态血糖仪的历史曲线，填 {{ formatHHmm(test.startedAt) }} 到 {{ formatHHmm(test.dueAt) }} 之间的血糖</p>
        <div class="pair">
          <label class="line">最低<input v-model="minBg" name="minBg" inputmode="decimal" autocomplete="off"></label>
          <label class="line">最高<input v-model="maxBg" name="maxBg" inputmode="decimal" autocomplete="off"></label>
        </div>
      </template>
      <template v-else-if="test.kind === 'dawn'">
        <p class="sub">对照动态血糖仪的历史曲线，填这几个时刻的血糖</p>
        <div class="grid">
          <label v-for="(at, i) in clocks" :key="at" class="line">{{ at }}
            <DecimalInput v-model="readings[i]!" :name="`r${i + 1}`" />
          </label>
        </div>
      </template>
      <template v-else>
        <label class="line">对照动态血糖仪的历史曲线，填 {{ untilText(test.dueAt, now) }} 的血糖
          <input v-model="endBg" name="endBg" inputmode="decimal" autocomplete="off" @input="endBgId = undefined">
        </label>
        <van-button v-for="b in known" :key="b.id" class="use-end" block plain type="primary"
          @click="endBg = String(b.value); endBgId = b.id">
          {{ formatHHmm(b.time) }} 已记 {{ b.value }} · {{ endBgId === b.id ? '已选中' : '用这条' }}
        </van-button>
      </template>
      <van-checkbox v-model="interfered" class="interfered" shape="square">
        {{ forRatio(test.kind) ? '期间吃了别的、又打了针、运动了或不舒服' : '期间吃了东西、打了短效、运动了或不舒服' }}
      </van-checkbox>
      <van-button class="finish" block type="primary" :loading="calib.busy" @click="finish">保存结果</van-button>
    </template>
    <button type="button" class="cancel" @click="cancel">取消这次</button>
  </section>
</template>

<style scoped>
.running { border: 1px solid var(--c-primary); }
h2 { margin: 0; font-size: 18px; font-weight: 600; }
.sub { margin: 4px 0 0; color: var(--c-text-2); font-size: 16px; }
.left { margin: 12px 0; font-size: 16px; }
.left strong { font-size: 20px; font-variant-numeric: tabular-nums; }
.rules { margin: 0 0 12px; padding-left: 20px; list-style: disc; font-size: 17px; }
.rules li { margin: 4px 0; }
.pair { display: flex; gap: 12px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 12px; }
.line { display: block; flex: 1; min-width: 0; margin: 12px 0; font-size: 16px; color: var(--c-text-2); }
.line input {
  display: block; width: 100%; min-height: 44px; margin-top: 6px; padding: 6px 10px; border: 1px solid var(--c-border);
  border-radius: 8px; background: var(--c-card); color: var(--c-text);
}
.use-end { margin-bottom: 10px; }
.interfered { min-height: 44px; margin-bottom: 8px; }
.stop-low, .finish { min-height: 44px; }
.cancel { display: block; width: 100%; min-height: 44px; margin-top: 4px; border: 0; background: none; color: var(--c-text-2); font-size: 17px; }
</style>
