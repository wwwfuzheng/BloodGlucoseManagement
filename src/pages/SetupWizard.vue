<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { showFailToast } from 'vant'
import { INSULINS } from '../engine/insulins'
import { APP_DEFAULT_TARGETS, estimateParams } from '../engine/params'
import { checkParams } from '../engine/bounds'
import { isIosBrowser } from '../platform'
import { confirmNearEstimate } from './confirmParams'
import { DISCLAIMER } from '../copy'
import type { InsulinId } from '../engine/types'
import { useProfileStore } from '../stores/profile'
import SetupRestore from './SetupRestore.vue'
import { useLocalDataStore } from '../stores/localData'

const local = useLocalDataStore()
const router = useRouter()
const store = useProfileStore()

// 按句分段，短语尽量整体换行，保留声明的全部文字和标点。
const noticeLines = DISCLAIMER.replace(/，/g, '，\n').replace(/请/g, '\n请').replace(/。/g, '。\n\n')
  .trim().split('\n\n').map(line => line.split('\n'))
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
const T = store.profile?.targets ?? APP_DEFAULT_TARGETS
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
    case 0: return accepted.value && !local.busy
    case 2: return estimate.value !== null
    case 3: return paramsValid.value
    default: return true
  }
})

// iOS 的 Safari 和主屏幕应用不共用存储：先引导从主屏幕打开再设置
const showInstallGuide = isIosBrowser()
const continueInBrowser = ref(false)
const installFirst = computed(() => step.value === 0 && showInstallGuide && !continueInBrowser.value)

// 切换步骤后回到顶部，读屏和视线一起回到当前步骤。
const start = ref<HTMLElement>()
watch([step, installFirst], () => {
  start.value?.focus({ preventScroll: true })
  window.scrollTo(0, 0)
}, { flush: 'post' })

async function retryRestore() {
  if (local.busy) return
  local.busy = true
  try {
    await local.reloadAfterImport()
    await router.replace('/trial')
  } catch {
    showFailToast('读取失败，请重试')
  } finally {
    local.busy = false
  }
}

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
    <header ref="start" tabindex="-1" class="brand">
      <div v-if="step === 0" class="welcome">
        <div>
          <h1>血糖试算</h1>
          <p>打针、吃饭前，先估一估<br>未来几小时的血糖变化</p>
        </div>
        <img src="../assets/meter.svg" alt="">
      </div>
      <template v-if="!installFirst">
        <div class="step-info" aria-live="polite">
          <strong>{{ store.isSetup ? '重新设置' : '首次设置' }}</strong>
          <span>第 {{ step + 1 }} 步，共 5 步</span>
        </div>
        <div class="progress" aria-hidden="true">
          <span v-for="i in 5" :key="i" :class="{ done: i <= step + 1 }" />
        </div>
      </template>
    </header>

    <section v-if="local.reloadFailed && !store.loaded" class="card" role="alert">
      <h2>备份已恢复，读取失败</h2>
      <p>请重新读取本机数据，无需再次导入备份。</p>
      <van-button block type="primary" :disabled="local.busy" @click="retryRestore">重新读取</van-button>
    </section>
    <section v-else-if="installFirst" class="card install-first">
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
      <h2 class="read-title"><van-icon name="shield-o" aria-hidden="true" />使用前请阅读</h2>
      <div class="notice">
        <p v-for="(line, i) in noticeLines" :key="i">
          <span v-for="part in line" :key="part">{{ part }}</span>
        </p>
      </div>
      <van-checkbox v-model="accepted" :disabled="local.busy" class="accept" shape="square" icon-size="26px">
        我已阅读并理解
      </van-checkbox>
      <p class="prompt" aria-live="polite">{{ accepted ? '点「下一步」，对照药盒选药。' : '请先勾选，再点「下一步」。' }}</p>
    </section>

    <section v-else-if="step === 1" class="card">
      <h2>选择你在用的胰岛素</h2>
      <p>请对照药盒或笔身上的名称，短效、长效各选一种。找不到或不确定时，请先问医生。</p>
      <h3>餐时短效胰岛素</h3>
      <van-radio-group v-model="bolusId">
        <van-radio v-for="o in bolusOptions" :key="o.id" :name="o.id" class="opt">{{ o.label }}</van-radio>
      </van-radio-group>
      <h3>长效（基础）胰岛素</h3>
      <van-radio-group v-model="basalId">
        <van-radio v-for="o in basalOptions" :key="o.id" :name="o.id" class="opt">{{ o.label }}</van-radio>
      </van-radio-group>
    </section>

    <section v-else-if="step === 2" class="card">
      <h2>填写平时的用量</h2>
      <p>照着平时的记录填。三餐的短效留空会按 0 算，请逐项核对。</p>
      <h3>长效 · {{ INSULINS[basalId].name }}</h3>
      <van-cell-group inset>
        <van-field v-model="basalTime" type="time" label="长效时间" placeholder="HH:mm，如 08:00" :error="!timeOk" />
        <p class="hint">每天几点打长效，比如 08:00</p>
        <van-field v-model="basalUnits" label="长效单位" type="number" placeholder="每次几单位" />
        <p class="hint">每次打几个单位</p>
      </van-cell-group>
      <h3>短效 · {{ INSULINS[bolusId].name }}</h3>
      <van-cell-group inset>
        <van-field v-model="breakfast" label="早餐短效" type="number" placeholder="单位，没有填 0" />
        <van-field v-model="lunch" label="午餐短效" type="number" placeholder="单位，没有填 0" />
        <van-field v-model="dinner" label="晚餐短效" type="number" placeholder="单位，没有填 0" />
        <p class="hint">平时这一餐大概打几个单位，不打填 0</p>
        <van-field v-model="weight" label="体重（选填）" type="number" placeholder="公斤" />
        <p class="hint">体重用公斤填写，不清楚可以留空。</p>
      </van-cell-group>
      <h3>笔刻度</h3>
      <p>看一下胰岛素笔，最小一格是多少单位？</p>
      <van-radio-group v-model="penStep" direction="horizontal">
        <van-radio :name="1" class="opt">1 单位</van-radio>
        <van-radio :name="0.5" class="opt">0.5 单位</van-radio>
      </van-radio-group>
      <p v-if="!timeOk" class="warn" role="alert">请先选好每天打长效的时间。</p>
      <p v-else-if="!(habits.basal.unitsPerDose > 0)" class="warn">请填写每次打的长效单位，数字要大于 0。</p>
      <p v-else-if="!inputsValid" class="warn">请检查各项用量和体重，填入有效的数字。</p>
      <p v-else-if="!estimate && inputsValid" class="warn">请至少填写一项胰岛素用量，或填写体重。</p>
    </section>

    <section v-else-if="step === 3" class="card">
      <h2>估算的系数</h2>
      <p v-if="estimate" class="big">
        每日总量约 {{ estimate.tdd }} 单位。<br />
        碳水系数 {{ estimate.icr }}（1 单位约抵 {{ estimate.icr }} 克碳水）<br />
        敏感系数 {{ estimate.isf }}（1 单位约降 {{ estimate.isf }} mmol/L）
      </p>
      <p>这是根据平时用量估计的。请和医生核对，不确定时先别改。点最后一步的「完成」才会保存。</p>
      <van-cell-group inset>
        <van-field v-model="icrText" label="碳水系数：1 单位胰岛素抵多少克碳水" label-align="top" type="number" />
        <van-field v-model="isfText" label="敏感系数：1 单位胰岛素降多少 mmol/L" label-align="top" type="number" />
      </van-cell-group>
      <p v-if="!paramsValid" class="warn">请填写大于 0 的数字。</p>
    </section>

    <section v-else class="card">
      <h2>最后核对一次</h2>
      <dl class="recap">
        <dt>短效</dt><dd>{{ label(bolusId) }}<br>早 {{ habits.bolus.breakfast }}、午 {{ habits.bolus.lunch }}、晚 {{ habits.bolus.dinner }} 单位</dd>
        <dt>长效</dt><dd>{{ label(basalId) }}<br>{{ basalTime }} 打 {{ habits.basal.unitsPerDose }} 单位</dd>
        <dt>笔刻度</dt><dd>每格 {{ penStep }} 单位</dd>
        <dt>系数</dt><dd>碳水系数 {{ icrVal }}<br>敏感系数 {{ isfVal }}</dd>
      </dl>
      <p v-if="store.params?.icrBreakfast !== undefined" class="warn">早餐碳水系数会清空，需要时再到复盘里看推荐。</p>
      <p v-if="store.params?.dawn" class="warn">「早上会升」会停用，需要时到专项校准重新测。</p>
      <h3>目标值（mmol/L）</h3>
      <p>目标血糖 {{ T.target.toFixed(1) }}，餐后理想区间 {{ T.bandLow.toFixed(1) }}–{{ T.bandHigh.toFixed(1) }}。</p>
      <p>当前血糖低于安全下限 {{ T.safeLow.toFixed(1) }} 时会提示偏低。低于低血糖线 {{ T.hypo.toFixed(1) }} 时会暂停试算，提醒你先处理低血糖。</p>
      <p v-if="store.profile?.calibrationMode !== false">校准期内试算目标会稍高一些。现用系数积累 10 次有效复盘后，请和医生核对目标值。应用不会自动切换。</p>
      <p v-else>校准期已关闭，试算会使用上面的目标值。</p>
      <p v-if="showInstallGuide" class="warn">你选择了在浏览器里使用，请始终从同一个入口打开。主屏幕图标和 Safari 的数据互不相通。</p>
      <p class="tip">需要修改就点「上一步」。核对好后点「完成」，保存设置并进入试算。</p>
    </section>

    <div v-if="!installFirst && (!local.reloadFailed || store.loaded)" class="actions">
      <van-button v-if="step > 0" size="large" plain :disabled="advancing || saving" @click="step--">上一步</van-button>
      <van-button v-if="step < 4" size="large" type="primary" :disabled="!canNext" :loading="advancing" @click="next">下一步 <van-icon name="arrow" aria-hidden="true" /></van-button>
      <van-button v-else size="large" type="primary" :loading="saving" @click="finish">完成</van-button>
    </div>
    <SetupRestore v-if="step === 0 && !installFirst && !store.isSetup && !local.reloadFailed" :accepted="accepted" />
  </main>
</template>

<style scoped>
.wizard { padding-bottom: calc(24px + env(safe-area-inset-bottom)); }
.brand { margin-bottom: 20px; outline: none; }
.welcome { display: flex; justify-content: space-between; align-items: center; gap: 4px; margin-bottom: 12px; }
.welcome img { width: 35%; max-width: 154px; }
.brand h1 { margin: 0; font-size: 32px; letter-spacing: 1px; }
.brand p { margin: 4px 0; line-height: 1.55; font-size: 16px; }
.step-info { display: flex; align-items: center; justify-content: space-between; color: var(--c-primary-text); }
.step-info strong { font-size: 19px; }
.progress { margin-top: 9px; display: flex; gap: 7px; }
.progress span { flex: 1; height: 7px; border-radius: 8px; background: #c8d8ee; }
.progress .done { background: var(--c-primary); }
.card { padding: 20px; --van-cell-group-inset-padding: 0; --van-cell-horizontal-padding: 8px; }
h2 { font-size: 22px; margin: 0; }
.read-title { display: flex; align-items: center; gap: 8px; }
.read-title .van-icon { font-size: 28px; color: var(--c-primary); }
h3 { margin: 20px 0 8px; font-size: 18px; }
p { margin: 8px 0 12px; color: var(--c-text-2); }
.notice { margin: 12px 0 18px; }
.notice span { display: inline-block; max-width: 100%; }
.notice p { color: var(--c-text); line-height: 1.6; margin: 0 0 8px; }
.notice p:last-child, .warn { background: var(--c-hypo-bg); color: var(--c-hypo-text); padding: 10px 12px; border-radius: 10px; font-weight: 550; }
.accept { padding: 12px; border: 1.5px solid var(--c-field); border-radius: 12px; font-size: 18px; font-weight: 600; }
.accept[aria-checked=true], .opt[aria-checked=true] { background: var(--c-primary-bg); border-color: var(--c-primary); --van-radio-label-color: var(--c-primary-text); }
.prompt { margin: 10px 0 0; font-size: 16px; }
.opt { padding: 12px; border: 1px solid var(--c-border); margin-bottom: 8px; border-radius: 10px; }
.van-radio-group--horizontal { gap: 8px; }
.van-radio-group--horizontal .opt { flex: 1 0 auto; margin: 0; }
.hint { margin: 0; padding: 4px 8px 10px; font-size: 16px; }
.van-cell-group { border: 1px solid var(--c-border); }
.wizard :deep(.van-field__label:not(.van-field__label--top)) { width: 6em; margin-right: 6px; }
.recap { margin: 12px 0; padding: 14px; background: var(--c-primary-bg); border-radius: 12px; display: grid; grid-template-columns: auto 1fr; gap: 14px 10px; }
dt { color: var(--c-primary-text); font-weight: 600; }
dd { margin: 0; }
.tip { color: var(--c-primary-text); font-weight: 550; margin-bottom: 0; }
.actions { display: flex; gap: 12px; }
.actions .van-button { flex: 1; }
.actions .van-button--primary { flex-grow: 1.6; }
.install-first ol { padding-left: 24px; list-style: decimal; }
.install-first li { margin-bottom: 12px; padding-left: 4px; }
@media (max-width: 359px) {
  .card { padding: 14px; }
  .welcome img { width: 32%; }
}
</style>
