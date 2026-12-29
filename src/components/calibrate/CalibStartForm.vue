<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { showConfirmDialog, showDialog, showFailToast } from 'vant'
import { CALIB, forRatio, type CalibKind } from '../../engine/calibrate'
import type { EpochMs, Trend } from '../../engine/types'
import { INSULINS } from '../../engine/insulins'
import { useCalibrateStore } from '../../stores/calibrate'
import { useProfileStore } from '../../stores/profile'
import { BG_STALE_MS } from '../../stores/trial'
import { bgHint, blockText, INJECTED_TEXT, noUnitsText } from '../../ui/calibrate'
import { shortInsulinName } from '../../ui/insulinLabel'
import BgInput from '../BgInput.vue'
import TrendPicker from '../TrendPicker.vue'

const props = defineProps<{ kind: CalibKind; now: EpochMs }>()
const emit = defineEmits<{ close: [] }>()
const calib = useCalibrateStore()
const profile = useProfileStore()

const bgText = ref('')
const bgAt = ref<EpochMs | undefined>()
const stale = ref(false)
const trend = ref<Trend>('flat')
const carbsText = ref('')
const units = ref<number | undefined>()
const ticks = reactive<Record<string, boolean>>({})

const num = (s: string): number | undefined => {
  const v = s.trim() === '' ? NaN : Number(s)
  return Number.isFinite(v) ? v : undefined
}
const blocks = computed(() => calib.blocks(props.kind, props.now))
const bg = computed(() => num(bgText.value))
const carbs = computed(() => num(carbsText.value))
const hint = computed(() => (bg.value === undefined ? '' : bgHint(props.kind, bg.value, trend.value, profile.targets)))
const bgOk = computed(() => bg.value !== undefined && hint.value === '')
const carbsOk = computed(() => carbs.value !== undefined && carbs.value >= CALIB.carbsMin && carbs.value <= CALIB.carbsMax)

function onBg(v: string) {
  bgText.value = v
  bgAt.value = v.trim() === '' ? undefined : Date.now()
  if (v.trim() !== '') stale.value = false
}
// 和试算页一样：血糖填了超过 15 分钟就要重新填
watch(() => props.now, now => {
  if (bgAt.value === undefined || now - bgAt.value <= BG_STALE_MS) return
  onBg('')
  stale.value = true
})

const options = computed<number[] | undefined>(() => {
  if ((props.kind !== 'meal' && props.kind !== 'correction') || !bgOk.value || (props.kind === 'meal' && !carbsOk.value)) return undefined
  return calib.options(props.kind, bg.value!, carbs.value, props.now)
})
// 血糖或克数改了，之前选的剂量可能已经不安全
watch(options, o => { if (units.value !== undefined && !o?.includes(units.value)) units.value = undefined })

const checks = computed(() => [
  { key: 'doctor', text: '医生知道并同意做这个测试' },
  { key: 'basal', text: forRatio(props.kind) ? '长效按平时的时间和剂量打了' : `今天和之前 ${CALIB.steadyDays} 天，长效的种类、时间和剂量都和现在设置里的一样` },
  { key: 'well', text: '今天没生病，也不打算运动' },
  { key: 'watch', text: '身边有快糖，会每小时看一次血糖' },
  ...(props.kind === 'correction' && bg.value !== undefined && bg.value > CALIB.ketoneBg
    ? [{ key: 'ketone', text: '查过酮体，没有' }] : []),
])
const ready = computed(() => bgOk.value && checks.value.every(c => ticks[c.key])
  && (props.kind === 'basal' || (units.value !== undefined && !!options.value?.includes(units.value))))

async function go() {
  if (!ready.value || calib.busy) return
  if (props.kind !== 'basal') {
    const name = shortInsulinName(INSULINS[profile.profile!.bolusInsulinId])
    const food = props.kind === 'meal' ? `，要吃的是 ${carbs.value} 克碳水` : '，这几个小时不吃东西'
    try {
      await showConfirmDialog({ title: '开始计时', message: `已经打了${name} ${units.value} 单位${food}。会同时记进「记录」。` })
    } catch { return }
  }
  try {
    await calib.start({
      kind: props.kind, bg: bg.value!, trend: trend.value, bgAt: bgAt.value ?? Date.now(), steady: ticks.basal,
      ...(props.kind !== 'basal' ? { units: units.value } : {}), ...(props.kind === 'meal' ? { carbs: carbs.value } : {}),
    }, Date.now())
  } catch (e) {
    const why = e instanceof Error ? e.message : '保存失败'
    if (props.kind === 'basal') showFailToast(why)
    else void showDialog({ title: '没有开始', message: `${why}。${INJECTED_TEXT}`, confirmButtonText: '知道了' })
  }
}
</script>

<template>
  <div class="start-form">
    <template v-if="blocks.length > 0">
      <p v-for="b in blocks" :key="b.code" class="why">{{ blockText(b, now) }}</p>
    </template>
    <template v-else>
      <BgInput :model-value="bgText" @update:model-value="onBg" />
      <p v-if="stale" class="why">血糖填了超过 15 分钟，请重新填。{{ kind === 'basal' ? '' : INJECTED_TEXT }}</p>
      <TrendPicker v-model="trend" />
      <p v-if="hint" class="why">{{ hint }}</p>

      <label v-if="kind === 'meal'" class="line">这一餐的碳水克数（看包装，40–50 克最好，不是食物的重量）
        <input v-model="carbsText" name="carbs" inputmode="decimal" placeholder="克" autocomplete="off">
      </label>
      <p v-if="kind === 'meal' && carbs !== undefined && !carbsOk" class="why">碳水应在 {{ CALIB.carbsMin }}–{{ CALIB.carbsMax }} 克之间</p>

      <template v-if="(kind === 'meal' || kind === 'correction') && options">
        <p v-if="options.length === 0" class="why">{{ noUnitsText(kind, profile.targets.safeLow) }}</p>
        <div v-else class="pick">
          <div class="pick-label">选打几个单位（按偏保守的估计，这几档预计不低于 {{ profile.targets.safeLow.toFixed(1) }}，仍要每小时看血糖）</div>
          <div class="units" role="group" aria-label="剂量">
            <button
              v-for="u in options" :key="u" type="button" :class="{ on: units === u }" :aria-pressed="units === u"
              @click="units = u"
            >{{ u }}</button>
            <span class="unit">单位</span>
          </div>
        </div>
      </template>

      <div class="checks">
        <van-checkbox v-for="c in checks" :key="c.key" v-model="ticks[c.key]" shape="square">{{ c.text }}</van-checkbox>
      </div>
      <van-button class="go" block type="primary" :disabled="!ready" :loading="calib.busy" @click="go">
        {{ kind === 'basal' ? '开始计时' : '针打好了，开始计时' }}
      </van-button>
    </template>
    <button type="button" class="close" @click="emit('close')">先不测</button>
  </div>
</template>

<style scoped>
.start-form { margin-top: 8px; padding-top: 12px; border-top: 1px solid var(--c-border); }
.why { margin: 8px 0; color: var(--c-high-text); font-size: 17px; }
.line { display: block; margin: 12px 0 0; font-size: 16px; color: var(--c-text-2); }
.line input {
  display: block; width: 100%; min-height: 44px; margin-top: 6px; padding: 6px 10px; border: 1px solid var(--c-border);
  border-radius: 8px; background: var(--c-card); color: var(--c-text);
}
.pick { margin-top: 12px; }
.pick-label { font-size: 16px; color: var(--c-text-2); }
.units { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
.units button {
  min-width: 64px; min-height: 44px; border: 1px solid var(--c-border); border-radius: 10px; background: var(--c-card);
  color: var(--c-text); font-size: 18px; font-weight: 600;
}
.units button.on { background: var(--c-primary); border-color: var(--c-primary); color: var(--c-card); }
.unit { color: var(--c-text-2); }
.checks { margin: 12px 0; }
.checks .van-checkbox { min-height: 44px; }
.go { min-height: 44px; }
.close { display: block; width: 100%; min-height: 44px; margin-top: 4px; border: 0; background: none; color: var(--c-text-2); font-size: 17px; }
</style>
