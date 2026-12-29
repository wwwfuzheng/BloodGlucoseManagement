<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { showConfirmDialog, showFailToast } from 'vant'
import { sameHabit } from '../../engine/basal'
import { checkMaxBolus } from '../../engine/bounds'
import { INSULINS } from '../../engine/insulins'
import type { InsulinId } from '../../engine/types'
import { useProfileStore } from '../../stores/profile'
import type { Profile } from '../../data/schema'
import { ENDS_OBSERVING } from '../../ui/dawnText'
import { insLabel, msg, parse, saved } from './shared'

const store = useProfileStore()
const insOptions = (role: 'bolus' | 'basal') => Object.values(INSULINS).filter(d => d.role === role).map(d => ({ id: d.id, label: insLabel(d.id) }))
const bolusOptions = insOptions('bolus')
const basalOptions = insOptions('basal')

const bolusId = ref<InsulinId>('aspart')
const basalId = ref<InsulinId>('glargineU300')
const basalTimes = ref('')
const basalUnits = ref('')
const hb = reactive({ breakfast: '', lunch: '', dinner: '' })
const weight = ref('')
const penStep = ref<1 | 0.5>(1)
const maxBolus = ref('')
async function saveHabits() {
  const times = basalTimes.value.split(/[,，\s]+/).filter(Boolean)
  const units = parse(basalUnits.value)
  const meals = [parse(hb.breakfast), parse(hb.lunch), parse(hb.dinner)]
  const max = parse(maxBolus.value)
  const w = weight.value.trim() === '' ? undefined : parse(weight.value)
  if (times.length === 0 || !times.every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) { showFailToast('长效时间格式应为 HH:mm'); return }
  if (!(Number.isFinite(units) && units > 0)) { showFailToast('长效单位必须大于 0'); return }
  if (!meals.every(n => Number.isFinite(n) && n >= 0)) { showFailToast('三餐短效请填写不小于 0 的数字'); return }
  const maxErr = checkMaxBolus(max)
  if (maxErr) { showFailToast(maxErr); return }
  if (w !== undefined && !(Number.isFinite(w) && w > 0)) { showFailToast('体重请填写大于 0 的数字'); return }
  const patch = {
    bolusInsulinId: bolusId.value,
    basalHabit: { insulinId: basalId.value, times, unitsPerDose: units },
    bolusHabit: { breakfast: meals[0]!, lunch: meals[1]!, dinner: meals[2]! },
    penStep: penStep.value, maxBolus: max,
  }
  // 和 store 停用「早上会升」的条件一样
  const dawn = store.params?.dawn
  if (dawn && !sameHabit(patch.basalHabit, dawn.basal)) {
    try {
      await showConfirmDialog({
        title: '保存用药与习惯',
        message: ['「早上会升」是按原来的长效测的，要重新测，会先停用。', ...(store.profile?.candidate ? [ENDS_OBSERVING] : [])].join('\n'),
      })
    } catch { return }
  }
  try {
    // undefined weightKg is dropped by the store's JSON round trip, i.e. cleared
    await store.updateProfile({ ...patch, weightKg: w })
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}
const levels: { id: NonNullable<Profile['exerciseLevel']>; label: string }[] = [
  { id: 'low', label: '偏小' }, { id: 'normal', label: '一般' }, { id: 'high', label: '偏大' },
]
const exerciseLevel = computed(() => store.profile?.exerciseLevel ?? 'normal')
async function setLevel(id: NonNullable<Profile['exerciseLevel']>) {
  try {
    await store.updateProfile({ exerciseLevel: id })
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}
onMounted(() => {
  const p = store.profile
  if (!p) return
  bolusId.value = p.bolusInsulinId
  basalId.value = p.basalHabit.insulinId
  basalTimes.value = p.basalHabit.times.join(',')
  basalUnits.value = String(p.basalHabit.unitsPerDose)
  hb.breakfast = String(p.bolusHabit.breakfast); hb.lunch = String(p.bolusHabit.lunch); hb.dinner = String(p.bolusHabit.dinner)
  weight.value = p.weightKg !== undefined ? String(p.weightKg) : ''
  penStep.value = p.penStep
  maxBolus.value = String(p.maxBolus)
})
</script>

<template>
  <div class="sec">
    <h3>短效</h3>
    <van-radio-group v-model="bolusId">
      <van-radio v-for="o in bolusOptions" :key="o.id" :name="o.id" class="opt">{{ o.label }}</van-radio>
    </van-radio-group>
    <h3>长效</h3>
    <van-radio-group v-model="basalId">
      <van-radio v-for="o in basalOptions" :key="o.id" :name="o.id" class="opt">{{ o.label }}</van-radio>
    </van-radio-group>
    <van-cell-group inset>
      <van-field v-model="basalTimes" name="basalTimes" label="长效时间" placeholder="HH:mm，多个用逗号分隔" />
      <van-field v-model="basalUnits" name="basalUnits" label="长效单位" type="number" />
      <van-field v-model="hb.breakfast" name="breakfast" label="早餐短效" type="number" />
      <van-field v-model="hb.lunch" name="lunch" label="午餐短效" type="number" />
      <van-field v-model="hb.dinner" name="dinner" label="晚餐短效" type="number" />
      <van-field v-model="weight" name="weight" label="体重（选填）" type="number" />
      <van-field v-model="maxBolus" name="maxBolus" label="单次短效上限" type="number" />
    </van-cell-group>
    <h3>笔刻度</h3>
    <van-radio-group v-model="penStep" direction="horizontal">
      <van-radio :name="1" class="opt">1 单位</van-radio>
      <van-radio :name="0.5" class="opt">0.5 单位</van-radio>
    </van-radio-group>
    <h3>运动</h3>
    <div class="seg">
      <button v-for="l in levels" :key="l.id" type="button" :class="{ on: exerciseLevel === l.id }" :aria-pressed="exerciseLevel === l.id" @click="setLevel(l.id)">{{ l.label }}</button>
    </div>
    <p class="hint">运动后实际血糖总比预测低，就选偏大；总比预测高，就选偏小。</p>
    <van-button class="save" type="primary" block @click="saveHabits">保存用药与习惯</van-button>
  </div>
</template>

<style scoped>
.opt { padding: 10px 0; font-size: 16px; }
.save { margin-top: 12px; }
.hint { margin: 0; font-size: 16px; color: var(--c-text-2); }
h3 { margin: 16px 0 8px; font-size: 18px; }
</style>
