<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showDialog, showFailToast, showSuccessToast } from 'vant'
import { DISCLAIMER } from '../copy'
import { estimateParams } from '../engine/params'
import { checkMaxBolus, checkParams, checkTargets } from '../engine/bounds'
import { confirmNearEstimate } from './confirmParams'
import { validateCurve } from '../engine/insulinCurve'
import { INSULINS } from '../engine/insulins'
import { formatHHmm, localDateKey } from '../engine/time'
import type { CurveModel, EpochMs, InsulinId, Targets } from '../engine/types'
import {
  BackupError, buildBackup, downloadBackup, importBackup, markBackedUp, parseBackup,
} from '../data/backup'
import { newId, useRepository } from '../data/repo'
import type { Food, ParamVersion } from '../data/schema'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'

const router = useRouter()
const store = useProfileStore()
const records = useRecordsStore()

const SOURCE_LABEL: Record<ParamVersion['source'], string> = { estimated: '按习惯估算', manual: '手动设置', calibrated: '校准' }
const fmtTime = (t: EpochMs) => `${localDateKey(t).slice(5)} ${formatHHmm(t)}`
const insLabel = (id: InsulinId) => { const d = INSULINS[id]; return d.brands ? `${d.name}（${d.brands}）` : d.name }
const insOptions = (role: 'bolus' | 'basal') => Object.values(INSULINS).filter(d => d.role === role).map(d => ({ id: d.id, label: insLabel(d.id) }))
const bolusOptions = insOptions('bolus')
const basalOptions = insOptions('basal')
const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
const parse = (s: string): number => (s.trim() === '' ? NaN : Number(s))
const saved = () => showSuccessToast('已保存')

// ---- 系数 ----
const icrText = ref('')
const isfText = ref('')
const versions = ref<ParamVersion[]>([])
const estimate = computed(() => {
  const p = store.profile
  if (!p) return null
  return estimateParams({
    bolusHabit: p.bolusHabit, basalHabit: p.basalHabit, weightKg: p.weightKg,
    bolusFamily: INSULINS[p.bolusInsulinId].family === 'regular' ? 'regular' : 'rapid',
  })
})
async function loadVersions() { versions.value = await useRepository().listParamVersions() }
async function saveParams() {
  const icr = parse(icrText.value), isf = parse(isfText.value)
  const err = checkParams(icr, isf)
  if (err) { showFailToast(err); return }
  if (!(await confirmNearEstimate(icr, isf, estimate.value))) return
  try {
    await store.setParams(icr, isf, 'manual', Date.now())
    await loadVersions()
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}

// ---- 目标值 ----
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

// ---- 用药与习惯 ----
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
  try {
    const patch = {
      bolusInsulinId: bolusId.value,
      basalHabit: { insulinId: basalId.value, times, unitsPerDose: units },
      bolusHabit: { breakfast: meals[0]!, lunch: meals[1]!, dinner: meals[2]! },
      penStep: penStep.value, maxBolus: max,
    }
    // undefined weightKg is dropped by the store's JSON round trip, i.e. cleared
    await store.updateProfile({ ...patch, weightKg: w })
    initCurves()
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}

// ---- 胰岛素曲线 ----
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

// ---- 食物 ----
const staples = ref<string[]>([])
async function saveStaples(ids: string[]) {
  staples.value = ids
  try { await store.updateProfile({ stapleFoodIds: ids }) } catch (e) { showFailToast(msg(e, '保存失败')) }
}
const TIERS: { v: 120 | 180 | 270; label: string }[] = [{ v: 120, label: '快（约 2 小时）' }, { v: 180, label: '中（约 3 小时）' }, { v: 270, label: '慢（约 4.5 小时）' }]
const food = reactive({ id: '', name: '', unit: '', carbs: '', tier: 180 as 120 | 180 | 270 })
const editingFood = ref(false)
function resetFood() { Object.assign(food, { id: '', name: '', unit: '', carbs: '', tier: 180 }); editingFood.value = false }
function editFood(f: Food) {
  Object.assign(food, { id: f.id, name: f.name, unit: f.unit, carbs: String(f.carbsPerPortion), tier: f.absorptionMin })
  editingFood.value = true
}
async function saveFood() {
  const carbs = parse(food.carbs)
  if (food.name.trim() === '' || food.unit.trim() === '') { showFailToast('请填写食物名称和份量单位'); return }
  if (!(Number.isFinite(carbs) && carbs > 0)) { showFailToast('每份碳水必须大于 0'); return }
  try {
    const existing = store.customFoods.find(f => f.id === food.id)
    const f: Food = {
      ...(existing ?? {}), id: existing ? existing.id : newId(), name: food.name.trim(), unit: food.unit.trim(),
      portionDesc: existing?.portionDesc ?? `每${food.unit.trim()}`, carbsPerPortion: carbs, absorptionMin: food.tier, builtin: false,
    }
    await useRepository().saveFood(f)
    await store.reloadFoods()
    resetFood()
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}
async function deleteFood(f: Food) {
  try { await showConfirmDialog({ title: '删除食物', message: `删除「${f.name}」？` }) } catch { return }
  try {
    await useRepository().deleteFood(f.id)
    if (store.profile?.stapleFoodIds.includes(f.id)) await saveStaples(store.profile.stapleFoodIds.filter(x => x !== f.id))
    await store.reloadFoods()
  } catch (e) { showFailToast(msg(e, '删除失败')) }
}

// ---- 复盘与备份 ----
const DELAYS = [120, 150, 180, 210, 240]
const reviewDelay = ref(180)
const intervalText = ref('')
async function saveDelay(v: number) {
  reviewDelay.value = v
  try { await store.updateProfile({ reviewDelayMin: v }) } catch (e) { showFailToast(msg(e, '保存失败')) }
}
async function saveInterval() {
  const n = parse(intervalText.value)
  if (!(Number.isInteger(n) && n >= 1)) { showFailToast('备份提醒间隔请填写不小于 1 的整数天'); return }
  try { await store.updateProfile({ backupIntervalDays: n }); saved() } catch (e) { showFailToast(msg(e, '保存失败')) }
}
const busy = ref(false)
async function exportNow() {
  if (busy.value) return
  busy.value = true
  try {
    const repo = useRepository()
    const now = Date.now()
    const file = await buildBackup(repo, now)
    const ok = await downloadBackup(file)
    if (ok) { await markBackedUp(repo, now); showSuccessToast('已导出') }
  } catch (e) { showFailToast(msg(e, '导出失败')) } finally { busy.value = false }
}
const fileInput = ref<HTMLInputElement>()
async function onFile(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || busy.value) return
  busy.value = true
  try {
    const backup = parseBackup(await file.text())
    let mode: 'replace' | 'merge'
    try {
      await showConfirmDialog({
        title: '导入方式', message: '覆盖：清空当前数据后导入；合并：保留当前数据，相同编号的记录以备份为准。之后还会再确认一次。',
        confirmButtonText: '覆盖', cancelButtonText: '合并', closeOnClickOverlay: false,
      })
      mode = 'replace'
    } catch { mode = 'merge' }
    const word = mode === 'replace' ? '覆盖' : '合并'
    try { await showConfirmDialog({ title: '导入备份', message: `导入会${word}当前数据，确定吗？` }) } catch { return }
    await importBackup(useRepository(), backup, mode)
    await store.load()
    await records.loadRecent(Date.now())
    showSuccessToast('导入成功')
    if (!store.isSetup) { await router.push('/setup'); return }
    await refreshAll()
  } catch (e) {
    showFailToast(e instanceof BackupError ? e.message : msg(e, '导入失败'))
  } finally {
    input.value = ''
    busy.value = false
  }
}

// ---- 其他 ----
function showDisclaimer() { void showDialog({ title: '免责声明', message: DISCLAIMER, confirmButtonText: '知道了' }) }
async function rerunWizard() {
  try { await showConfirmDialog({ title: '重新运行设置向导', message: '会按新的习惯估算一版新系数，目标值、曲线、常吃主食等设置保持不变。继续吗？' }) } catch { return }
  await router.push('/setup')
}

// ---- 载入表单 ----
async function refreshAll() {
  const p = store.profile
  if (!p) return
  icrText.value = String(store.params?.icr ?? '')
  isfText.value = String(store.params?.isf ?? '')
  for (const f of TARGET_FIELDS) targetText[f.key] = String(p.targets[f.key])
  bolusId.value = p.bolusInsulinId
  basalId.value = p.basalHabit.insulinId
  basalTimes.value = p.basalHabit.times.join(',')
  basalUnits.value = String(p.basalHabit.unitsPerDose)
  hb.breakfast = String(p.bolusHabit.breakfast); hb.lunch = String(p.bolusHabit.lunch); hb.dinner = String(p.bolusHabit.dinner)
  weight.value = p.weightKg !== undefined ? String(p.weightKg) : ''
  penStep.value = p.penStep
  maxBolus.value = String(p.maxBolus)
  staples.value = [...p.stapleFoodIds]
  reviewDelay.value = p.reviewDelayMin
  intervalText.value = String(p.backupIntervalDays)
  initCurves()
  await loadVersions()
}
onMounted(refreshAll)
</script>

<template>
  <main class="page settings">
    <h1>设置</h1>
    <template v-if="store.profile">
      <section class="card">
        <h2>系数</h2>
        <p>当前来源：{{ store.params ? SOURCE_LABEL[store.params.source] : '—' }}</p>
        <p v-if="estimate">按习惯估算：ICR {{ estimate.icr }} / ISF {{ estimate.isf }}</p>
        <p v-else>按习惯估算：暂无法估算</p>
        <van-cell-group inset>
          <van-field v-model="icrText" name="icr" label="ICR（克/单位）" type="number" />
          <van-field v-model="isfText" name="isf" label="ISF（mmol/L/单位）" type="number" />
        </van-cell-group>
        <van-button class="save" type="primary" block @click="saveParams">保存系数</van-button>
        <h3>版本历史</h3>
        <ul class="history">
          <li v-for="v in versions" :key="v.id">{{ fmtTime(v.createdAt) }}　ICR {{ v.icr }} / ISF {{ v.isf }}　{{ SOURCE_LABEL[v.source] }}</li>
        </ul>
      </section>

      <section class="card">
        <h2>目标值</h2>
        <van-cell-group inset>
          <van-field v-for="f in TARGET_FIELDS" :key="f.key" v-model="targetText[f.key]" :name="'t-' + f.key" :label="f.label" type="number" />
        </van-cell-group>
        <van-button class="save" type="primary" block @click="saveTargets">保存目标值</van-button>
        <van-cell center title="校准期（目标整体上浮，更保守）">
          <template #right-icon>
            <van-switch :model-value="store.profile.calibrationMode" size="24px" @update:model-value="setCalibration" />
          </template>
        </van-cell>
      </section>

      <section class="card">
        <h2>用药与习惯</h2>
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
        <van-button class="save" type="primary" block @click="saveHabits">保存用药与习惯</van-button>
      </section>

      <section class="card">
        <h2>胰岛素曲线</h2>
        <div v-for="id in curveIds" :key="id" class="curve">
          <h3>{{ insLabel(id) }}<span v-if="store.profile.curveOverrides[id]">（已调整）</span></h3>
          <template v-if="curveText[id]">
            <van-cell-group v-if="modelType(id) === 'exponential'" inset>
              <van-field v-model="curveText[id].tp" :name="`curve-${id}-tp`" label="峰值时间 tp（分钟）" type="number" />
              <van-field v-model="curveText[id].td" :name="`curve-${id}-td`" label="作用时长 td（分钟）" type="number" />
            </van-cell-group>
            <van-cell-group v-else inset>
              <van-field v-model="curveText[id].r" :name="`curve-${id}-r`" label="上升段 r（分钟）" type="number" />
              <van-field model-value="1440" label="平台结束 p（固定）" readonly />
            </van-cell-group>
            <p v-if="curveErr[id]" class="warn" :data-test="`curve-err-${id}`">{{ curveErr[id] }}</p>
            <div class="row">
              <van-button :name="`save-curve-${id}`" type="primary" size="small" @click="saveCurve(id)">保存曲线</van-button>
              <van-button :name="`reset-curve-${id}`" size="small" @click="resetCurve(id)">恢复默认</van-button>
            </div>
          </template>
        </div>
      </section>

      <section class="card">
        <h2>食物</h2>
        <h3>常吃主食</h3>
        <van-checkbox-group :model-value="staples" @update:model-value="saveStaples">
          <van-checkbox v-for="f in store.allFoods" :key="f.id" :name="f.id" shape="square" class="opt">{{ f.name }}</van-checkbox>
        </van-checkbox-group>
        <h3>自定义食物</h3>
        <van-cell v-for="f in store.customFoods" :key="f.id" :title="f.name" :label="`每${f.unit} ${f.carbsPerPortion} 克碳水`">
          <van-button size="small" @click="editFood(f)">编辑</van-button>
          <van-button size="small" type="danger" @click="deleteFood(f)">删除</van-button>
        </van-cell>
        <p v-if="store.customFoods.length === 0">还没有自定义食物。内置食物不能修改。</p>
        <van-cell-group inset>
          <van-field v-model="food.name" name="food-name" label="名称" />
          <van-field v-model="food.unit" name="food-unit" label="份量单位" placeholder="如 个、碗" />
          <van-field v-model="food.carbs" name="food-carbs" label="每份碳水（克）" type="number" />
        </van-cell-group>
        <van-radio-group v-model="food.tier" direction="horizontal">
          <van-radio v-for="t in TIERS" :key="t.v" :name="t.v" class="opt">{{ t.label }}</van-radio>
        </van-radio-group>
        <div class="row">
          <van-button class="save" type="primary" @click="saveFood">{{ editingFood ? '保存修改' : '添加食物' }}</van-button>
          <van-button v-if="editingFood" @click="resetFood">取消编辑</van-button>
        </div>
      </section>

      <section class="card">
        <h2>复盘与备份</h2>
        <h3>复盘延迟</h3>
        <van-radio-group :model-value="reviewDelay" direction="horizontal" @update:model-value="saveDelay">
          <van-radio v-for="d in DELAYS" :key="d" :name="d" class="opt">{{ d }} 分钟</van-radio>
        </van-radio-group>
        <van-cell-group inset>
          <van-field v-model="intervalText" name="backupInterval" label="备份提醒（天）" type="number" />
        </van-cell-group>
        <van-button class="save" block @click="saveInterval">保存提醒间隔</van-button>
        <div class="row">
          <van-button type="primary" :disabled="busy" @click="exportNow">导出备份</van-button>
          <van-button :disabled="busy" @click="fileInput?.click()">导入备份</van-button>
        </div>
        <input ref="fileInput" type="file" accept=".json,application/json" hidden data-test="import-file" @change="onFile" />
      </section>

      <section class="card">
        <h2>其他</h2>
        <van-cell title="查看免责声明" is-link @click="showDisclaimer" />
        <van-cell title="重新运行设置向导" is-link @click="rerunWizard" />
      </section>
    </template>
  </main>
</template>

<style scoped>
.card { margin-top: 16px; }
.opt { padding: 10px 0; font-size: 16px; }
.save { margin-top: 12px; }
.row { display: flex; gap: 8px; margin-top: 12px; }
.warn { color: #ee0a24; }
.history { padding-left: 18px; font-size: 14px; color: #646566; }
h2 { margin: 8px 0; }
h3 { margin: 12px 0 4px; font-size: 15px; }
</style>
