<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showFailToast } from 'vant'
import { INSULINS } from '../engine/insulins'
import { DEFAULT_TARGETS, estimateParams } from '../engine/params'
import { checkParams } from '../engine/bounds'
import { isIosBrowser } from '../platform'
import { confirmNearEstimate } from './confirmParams'
import { DISCLAIMER } from '../copy'
import type { InsulinId } from '../engine/types'
import { useProfileStore } from '../stores/profile'

const router = useRouter()
const store = useProfileStore()

const label = (id: InsulinId) => {
  const d = INSULINS[id]
  return d.brands ? `${d.name}（${d.brands}）` : d.name
}
const options = (role: 'bolus' | 'basal') => Object.values(INSULINS).filter(d => d.role === role).map(d => ({ id: d.id, label: label(d.id) }))
const bolusOptions = options('bolus')
const basalOptions = options('basal')

const step = ref(0)
const accepted = ref(false)
const bolusId = ref<InsulinId>('aspart')
const basalId = ref<InsulinId>('glargineU300')
const basalTime = ref('08:00')
const basalUnits = ref('')
const breakfast = ref('')
const lunch = ref('')
const dinner = ref('')
const weight = ref('')
const penStep = ref<1 | 0.5>(1)
const icrText = ref('')
const isfText = ref('')
const saving = ref(false)

const num = (s: string): number | undefined => {
  const t = s.trim()
  if (t === '') return undefined
  const n = Number(t)
  return Number.isFinite(n) && n >= 0 ? n : NaN
}
const numOr0 = (s: string) => { const n = num(s); return n === undefined ? 0 : n }
const SAFE_LOW = 5.0
const targetsLine = `目标血糖 ${DEFAULT_TARGETS.target}，餐后理想区间 ${DEFAULT_TARGETS.bandLow}–${DEFAULT_TARGETS.bandHigh}；低于 ${SAFE_LOW.toFixed(1)} 会提醒你先处理低血糖。刚开始的校准期里目标会整体高一点、更保守，积累 10 次有效复盘后可以在设置里关闭。`
const timeOk = computed(() => /^([01]\d|2[0-3]):[0-5]\d$/.test(basalTime.value.trim()))

const habits = computed(() => ({
  basal: { insulinId: basalId.value, times: [basalTime.value.trim()], unitsPerDose: numOr0(basalUnits.value) },
  bolus: { breakfast: numOr0(breakfast.value), lunch: numOr0(lunch.value), dinner: numOr0(dinner.value) },
  weightKg: num(weight.value),
}))
const inputsValid = computed(() => {
  const h = habits.value
  const nums = [h.basal.unitsPerDose, h.bolus.breakfast, h.bolus.lunch, h.bolus.dinner]
  return timeOk.value && h.basal.unitsPerDose > 0 && nums.every(n => Number.isFinite(n)) && (h.weightKg === undefined || Number.isFinite(h.weightKg))
})
const estimate = computed(() => {
  if (!inputsValid.value) return null
  return estimateParams({
    bolusHabit: habits.value.bolus, basalHabit: habits.value.basal, weightKg: habits.value.weightKg,
    bolusFamily: INSULINS[bolusId.value].family === 'regular' ? 'regular' : 'rapid',
  })
})
const icrVal = computed(() => num(icrText.value))
const isfVal = computed(() => num(isfText.value))
const paramsValid = computed(() => icrVal.value !== undefined && isfVal.value !== undefined && icrVal.value > 0 && isfVal.value > 0)

const canNext = computed(() => {
  switch (step.value) {
    case 0: return accepted.value
    case 2: return estimate.value !== null
    case 3: return paramsValid.value
    default: return true
  }
})

// iOS 的 Safari 和主屏幕应用不共用存储：先引导从主屏幕打开再设置
const showInstallGuide = isIosBrowser()
const continueInBrowser = ref(false)
const installFirst = computed(() => step.value === 0 && showInstallGuide && !continueInBrowser.value)

const advancing = ref(false)
async function next() {
  if (!canNext.value || advancing.value) return
  if (step.value === 3) {
    const err = checkParams(icrVal.value as number, isfVal.value as number)
    if (err) { showFailToast(err); return }
    advancing.value = true
    try {
      if (!(await confirmNearEstimate(icrVal.value as number, isfVal.value as number, estimate.value))) return
    } finally { advancing.value = false }
  }
  if (step.value === 2 && estimate.value) {
    icrText.value = String(estimate.value.icr)
    isfText.value = String(estimate.value.isf)
  }
  step.value++
}
async function finish() {
  if (saving.value) return
  const err = checkParams(icrVal.value as number, isfVal.value as number)
  if (err) { showFailToast(err); return }
  saving.value = true
  try {
    const changed = estimate.value === null || icrVal.value !== estimate.value.icr || isfVal.value !== estimate.value.isf
    await store.completeSetup({
      bolusInsulinId: bolusId.value, basalHabit: habits.value.basal, bolusHabit: habits.value.bolus,
      weightKg: habits.value.weightKg, penStep: penStep.value,
      ...(changed ? { icr: icrVal.value, isf: isfVal.value } : {}),
    }, Date.now())
    await router.push('/trial')
  } catch (e) {
    showFailToast(e instanceof Error ? e.message : '保存失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <main class="page wizard">
    <header class="brand">
      <h1>血糖试算</h1>
      <p>打针前先算一算：预测未来几小时的血糖，告诉你吃多少、打多少</p>
    </header>
    <van-steps :active="step">
      <van-step>声明</van-step>
      <van-step>胰岛素</van-step>
      <van-step>习惯</van-step>
      <van-step>系数</van-step>
      <van-step>目标</van-step>
    </van-steps>

    <section v-if="installFirst" class="card install-first">
      <h2>先添加到主屏幕，再从主屏幕打开完成设置</h2>
      <p class="big">在 iPhone 上，Safari 和主屏幕图标打开的应用各存一份数据，互不相通。在 Safari 里设置的内容，从主屏幕打开时看不到。</p>
      <ol class="big">
        <li>点 Safari 底部的分享按钮</li>
        <li>选「添加到主屏幕」，再点「添加」</li>
        <li>回到主屏幕，点「血糖试算」图标打开</li>
      </ol>
      <van-button block plain size="large" @click="continueInBrowser = true">继续在浏览器里使用</van-button>
    </section>

    <section v-else-if="step === 0" class="card">
      <h2>使用前请阅读</h2>
      <p class="big">{{ DISCLAIMER }}</p>
      <van-checkbox v-model="accepted" icon-size="28px"><span class="big">我已阅读并理解</span></van-checkbox>
    </section>

    <section v-else-if="step === 1" class="card">
      <h2>餐时短效胰岛素</h2>
      <van-radio-group v-model="bolusId">
        <van-radio v-for="o in bolusOptions" :key="o.id" :name="o.id" class="opt">{{ o.label }}</van-radio>
      </van-radio-group>
      <h2>长效（基础）胰岛素</h2>
      <van-radio-group v-model="basalId">
        <van-radio v-for="o in basalOptions" :key="o.id" :name="o.id" class="opt">{{ o.label }}</van-radio>
      </van-radio-group>
    </section>

    <section v-else-if="step === 2" class="card">
      <h2>你的习惯</h2>
      <van-cell-group inset>
        <van-field v-model="basalTime" label="长效时间" placeholder="HH:mm，如 08:00" :error="!timeOk" />
        <p class="hint">每天几点打长效，比如 08:00</p>
        <van-field v-model="basalUnits" label="长效单位" type="number" placeholder="每次几单位" />
        <p class="hint">每次打几个单位</p>
        <van-field v-model="breakfast" label="早餐短效" type="number" placeholder="单位，没有填 0" />
        <van-field v-model="lunch" label="午餐短效" type="number" placeholder="单位，没有填 0" />
        <van-field v-model="dinner" label="晚餐短效" type="number" placeholder="单位，没有填 0" />
        <p class="hint">平时这一餐大概打几个单位，不打填 0</p>
        <van-field v-model="weight" label="体重（选填）" type="number" placeholder="公斤" />
        <p class="hint">只在上面都填 0 时用来估算</p>
      </van-cell-group>
      <h2>笔刻度</h2>
      <van-radio-group v-model="penStep" direction="horizontal">
        <van-radio :name="1" class="opt">1 单位</van-radio>
        <van-radio :name="0.5" class="opt">0.5 单位</van-radio>
      </van-radio-group>
      <p v-if="timeOk && !(habits.basal.unitsPerDose > 0)" class="warn">长效单位必须大于 0。</p>
      <p v-else-if="!estimate && inputsValid" class="warn">请至少填写一项胰岛素用量，或填写体重。</p>
    </section>

    <section v-else-if="step === 3" class="card">
      <h2>估算的系数</h2>
      <p v-if="estimate" class="big">
        每日总量约 {{ estimate.tdd }} 单位。<br />
        碳水系数 ICR {{ estimate.icr }}（1 单位约抵 {{ estimate.icr }} 克碳水）<br />
        敏感系数 ISF {{ estimate.isf }}（1 单位约降 {{ estimate.isf }} mmol/L）
      </p>
      <p>这只是估算值，可以按医生建议或自己的经验修改；应用不会自动改动它。</p>
      <van-cell-group inset>
        <van-field v-model="icrText" label="碳水系数：1 单位胰岛素抵多少克碳水" label-align="top" type="number" />
        <van-field v-model="isfText" label="敏感系数：1 单位胰岛素降多少 mmol/L" label-align="top" type="number" />
      </van-cell-group>
      <p v-if="!paramsValid" class="warn">请填写大于 0 的数字。</p>
    </section>

    <section v-else class="card">
      <h2>目标值</h2>
      <p class="big">{{ targetsLine }}</p>
      <div v-if="showInstallGuide" class="install">
        <h2>添加到主屏幕</h2>
        <p>点 Safari 底部的分享按钮，再选「添加到主屏幕」，之后就能像普通应用一样打开。</p>
      </div>
    </section>

    <div v-if="!installFirst" class="actions">
      <van-button v-if="step > 0" size="large" plain @click="step--">上一步</van-button>
      <van-button v-if="step < 4" size="large" type="primary" :disabled="!canNext" :loading="advancing" @click="next">下一步</van-button>
      <van-button v-else size="large" type="primary" :loading="saving" @click="finish">完成</van-button>
    </div>
  </main>
</template>

<style scoped>
.card { margin-top: 16px; }
.big { font-size: 17px; line-height: 1.7; }
.opt { padding: 12px 0; font-size: 17px; }
.warn { color: var(--c-hypo-text); }
.brand { text-align: center; margin-bottom: 12px; }
.brand h1 { margin: 0; font-size: 22px; color: var(--c-primary); }
.brand p { margin: 4px 0 0; font-size: 14px; color: var(--c-text-2); }
.hint { margin: 0; padding: 4px 16px 8px; font-size: 14px; color: var(--c-text-2); }
.actions { display: flex; gap: 12px; margin-top: 24px; }
.actions .van-button { flex: 1; }
.install-first ol { padding-left: 22px; }
.install { margin-top: 16px; padding: 12px; background: var(--c-card); border-radius: var(--radius); }
</style>
