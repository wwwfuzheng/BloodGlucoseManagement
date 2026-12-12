<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { showConfirmDialog, showFailToast, showToast } from 'vant'
import { INSULINS } from '../engine/insulins'
import { formatHHmm, groupByLocalDay, localDateKey } from '../engine/time'
import type { EpochMs, InsulinId } from '../engine/types'
import { habitDoseFor } from '../engine/params'
import { useRepository } from '../data/repo'
import type { BgReading, DoseRecord, MealRecord } from '../data/schema'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import PageHeader from '../components/ui/PageHeader.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import { daySummary, type SummaryItem } from '../ui/daySummary'
import { shortInsulinName } from '../ui/insulinLabel'

type Kind = 'dose' | 'meal' | 'bg'
type Row =
  | { kind: 'dose'; time: EpochMs; id: string; rec: DoseRecord }
  | { kind: 'meal'; time: EpochMs; id: string; rec: MealRecord }
  | { kind: 'bg'; time: EpochMs; id: string; rec: BgReading }

const profile = useProfileStore()
const records = useRecordsStore()

const PAGE_DAYS = 3
const days = ref(PAGE_DAYS)
const rows = ref<Row[]>([])
let loadSeq = 0

const startOfDay = (offset: number): EpochMs => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset).getTime()
}

async function loadVisible() {
  const seq = ++loadSeq
  const repo = useRepository()
  const from = startOfDay(days.value - 1)
  const to = Math.max(startOfDay(-1), Date.now() + 60 * 60_000)
  const [doses, meals, bg] = await Promise.all([repo.listDoses(from, to), repo.listMeals(from, to), repo.listBg(from, to)])
  if (seq !== loadSeq) return
  rows.value = [
    ...doses.map((rec): Row => ({ kind: 'dose', time: rec.time, id: rec.id, rec })),
    ...meals.map((rec): Row => ({ kind: 'meal', time: rec.time, id: rec.id, rec })),
    ...bg.map((rec): Row => ({ kind: 'bg', time: rec.time, id: rec.id, rec })),
  ]
}

onMounted(() => { loadVisible().catch(() => { rows.value = [] }) })
async function loadMore() {
  days.value += PAGE_DAYS
  try { await loadVisible() } catch (err) { showFailToast(err instanceof Error ? err.message : '加载失败') }
}
const readOnly = (r: Row) => r.kind === 'bg' && r.rec.source === 'review'
function onRow(r: Row) {
  if (readOnly(r)) { showToast('复盘记录请在复盘页查看'); return }
  openEdit(r)
}

const groups = computed(() => groupByLocalDay(rows.value))
function summaryOf(items: Row[]): string {
  return daySummary(items.map((r): SummaryItem =>
    r.kind === 'dose' ? { kind: 'dose', units: r.rec.units }
      : r.kind === 'meal' ? { kind: 'meal', carbs: r.rec.totalCarbs } : { kind: 'bg' }))
}
const KIND_LABEL: Record<Kind, string> = { dose: '打针', meal: '吃饭', bg: '血糖' }
const todayKey = computed(() => localDateKey(Date.now()))

function label(r: Row): string {
  const hm = formatHHmm(r.time)
  if (r.kind === 'dose') return `${hm} ${(INSULINS[r.rec.insulinId] ? shortInsulinName(INSULINS[r.rec.insulinId]) : r.rec.insulinId)} ${r.rec.units} 单位`
  if (r.kind === 'meal') {
    const names = r.rec.items.map(i => i.name).join('、')
    return `${hm} ${r.rec.totalCarbs} 克碳水${names ? `（${names}）` : ''}`
  }
  return `${hm} ${r.rec.value} mmol/L`
}

// ---- 表单 ----
const pad = (n: number) => String(n).padStart(2, '0')
const toLocalInput = (t: EpochMs) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const show = ref(false)
const editing = ref<Row | undefined>()
const kind = ref<Kind>('dose')
const timeText = ref('')
const insulinId = ref<InsulinId>('aspart')
const unitsText = ref('')
const carbsText = ref('')
const bgText = ref('')
const saving = ref(false)
const formError = ref('')
const unitsTouched = ref(false)

const insulinOptions = computed(() => {
  const p = profile.profile
  const ids = p ? [...new Set([p.bolusInsulinId, p.basalHabit.insulinId])] : []
  return ids.map(id => ({ id, name: INSULINS[id] ? shortInsulinName(INSULINS[id]) : id }))
})

function resetForm() {
  timeText.value = toLocalInput(Date.now())
  insulinId.value = profile.profile?.bolusInsulinId ?? 'aspart'
  unitsText.value = ''; carbsText.value = ''; bgText.value = ''
  formError.value = ''
  unitsTouched.value = false
}
function defaultUnits(id: InsulinId): string {
  const p = profile.profile
  if (!p) return ''
  const v = (INSULINS[id]?.role ?? 'bolus') === 'basal' ? p.basalHabit.unitsPerDose : habitDoseFor(Date.now(), p.bolusHabit)
  return v > 0 ? String(v) : ''
}
watch(insulinId, (id) => { if (show.value && !editing.value && !unitsTouched.value) unitsText.value = defaultUnits(id) })
function openAdd() {
  editing.value = undefined
  kind.value = 'dose'
  resetForm()
  unitsText.value = defaultUnits(insulinId.value)
  show.value = true
}
function openEdit(r: Row) {
  editing.value = r
  kind.value = r.kind
  resetForm()
  timeText.value = toLocalInput(r.time)
  if (r.kind === 'dose') { insulinId.value = r.rec.insulinId; unitsText.value = String(r.rec.units) }
  else if (r.kind === 'meal') carbsText.value = String(r.rec.totalCarbs)
  else bgText.value = String(r.rec.value)
  show.value = true
}

const num = (s: string) => (s.trim() === '' ? NaN : Number(s))

async function save() {
  if (saving.value) return
  formError.value = ''
  const time = new Date(timeText.value).getTime()
  if (!Number.isFinite(time)) { showFailToast('请选择时间'); return }
  const now = Date.now()
  const maxBolus = profile.profile?.maxBolus
  if (kind.value === 'dose' && maxBolus !== undefined && (INSULINS[insulinId.value]?.role ?? 'bolus') === 'bolus'
    && num(unitsText.value) > maxBolus) {
    try { await showConfirmDialog({ message: '剂量超过单次上限 ' + maxBolus + ' 单位，请再确认' }) } catch { return }
  }
  saving.value = true
  try {
    const e = editing.value
    if (kind.value === 'dose') {
      const units = num(unitsText.value)
      const role = INSULINS[insulinId.value]?.role ?? 'bolus'
      if (e?.kind === 'dose') await records.updateDose({ ...e.rec, time, insulinId: insulinId.value, units, role }, now)
      else await records.addDose({ time, insulinId: insulinId.value, units, role, source: 'manual' }, now)
    } else if (kind.value === 'meal') {
      const carbs = num(carbsText.value)
      if (e?.kind === 'meal') {
        const items = carbs === e.rec.totalCarbs ? e.rec.items : [{ name: '手动记录', portions: 1, carbs }]
        await records.updateMeal({ ...e.rec, time, totalCarbs: carbs, items }, now)
      } else {
        await records.addMeal({ time, items: [{ name: '手动记录', portions: 1, carbs }], totalCarbs: carbs, absorptionMin: 180 }, now)
      }
    } else {
      const value = num(bgText.value)
      if (e?.kind === 'bg') await records.updateBg({ ...e.rec, time, value }, now)
      else await records.addBg({ time, value, source: 'manual' }, now)
    }
    show.value = false
    await loadVisible()
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '保存失败'
    showFailToast(formError.value)
  } finally {
    saving.value = false
  }
}

async function remove(r: Row) {
  try {
    await showConfirmDialog({ message: '确定删除这条记录吗？' })
  } catch { return }
  try {
    if (r.kind === 'dose') await records.deleteDose(r.id)
    else if (r.kind === 'meal') await records.deleteMeal(r.id)
    else await records.deleteBg(r.id)
    await loadVisible()
  } catch (err) {
    showFailToast(err instanceof Error ? err.message : '删除失败')
  }
}
</script>

<template>
  <main class="page records-page">
    <PageHeader title="记录">
      <button type="button" class="add-btn" @click="openAdd">补记</button>
    </PageHeader>

    <EmptyState v-if="groups.length === 0" title="这段时间还没有记录" desc="点右上角「补记」添加一条" />
    <section v-for="g in groups" :key="g.date" class="day">
      <h3 class="day-title">
        <span class="day-date">{{ g.date }}<span v-if="g.date === todayKey">（今天）</span></span>
        <span class="day-sum">{{ summaryOf(g.items) }}</span>
      </h3>
      <div class="day-card">
        <van-swipe-cell v-for="r in g.items" :key="r.kind + r.id">
          <van-cell class="record-row" :title="label(r)" :is-link="!readOnly(r)" @click="onRow(r)">
            <template #icon><span class="badge" :class="'badge-' + r.kind">{{ KIND_LABEL[r.kind] }}</span></template>
            <template v-if="readOnly(r)" #right-icon><van-tag plain type="primary">复盘</van-tag></template>
          </van-cell>
          <template v-if="!readOnly(r)" #right>
            <van-button square type="danger" class="delete-btn" text="删除" @click="remove(r)" />
          </template>
        </van-swipe-cell>
      </div>
    </section>

    <div class="more"><van-button size="small" class="more-btn" @click="loadMore">加载更早</van-button></div>

    <van-popup v-model:show="show" position="bottom" round class="record-form">
      <div class="form-body">
        <div class="form-head">
          <h3>{{ editing ? '编辑记录' : '补记' }}</h3>
          <button type="button" class="cancel-btn" @click="show = false">取消</button>
        </div>
        <div v-if="!editing" class="kinds">
          <button type="button" class="kind-dose" :class="{ on: kind === 'dose' }" @click="kind = 'dose'">打针</button>
          <button type="button" class="kind-meal" :class="{ on: kind === 'meal' }" @click="kind = 'meal'">吃饭</button>
          <button type="button" class="kind-bg" :class="{ on: kind === 'bg' }" @click="kind = 'bg'">血糖</button>
        </div>
        <label class="line">时间<input v-model="timeText" class="f-time" type="datetime-local"></label>
        <template v-if="kind === 'dose'">
          <label class="line">胰岛素
            <select v-model="insulinId" class="f-insulin">
              <option v-for="o in insulinOptions" :key="o.id" :value="o.id">{{ o.name }}</option>
            </select>
          </label>
          <label class="line">剂量<span class="field"><input v-model="unitsText" class="f-units" @input="unitsTouched = true" inputmode="decimal"><span class="suffix">单位</span></span></label>
        </template>
        <label v-else-if="kind === 'meal'" class="line">碳水<span class="field"><input v-model="carbsText" class="f-carbs" inputmode="decimal"><span class="suffix">克</span></span></label>
        <label v-else class="line">血糖<span class="field"><input v-model="bgText" class="f-bg" inputmode="decimal"><span class="suffix">mmol/L</span></span></label>
        <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>
        <van-button block type="primary" class="save-btn" :disabled="saving" @click="save">保存</van-button>
      </div>
    </van-popup>
  </main>
</template>

<style scoped>
.add-btn { min-height: 44px; padding: 0 8px; border: 0; background: none; font-size: 16px; font-weight: 600; color: var(--c-primary); }
.day-title { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; margin: 12px 0 6px; font-size: 14px; font-weight: 600; color: var(--c-text-2); }
.day-sum { font-size: 13px; font-weight: 400; color: var(--c-text-2); text-align: right; }
.day-card { background: var(--c-card); border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow-card); }
.record-row { min-height: 48px; align-items: center; font-size: 15px; color: var(--c-text); }
.badge { align-self: center; margin-right: 8px; padding: 1px 8px; border-radius: 10px; font-size: 12px; white-space: nowrap; }
.badge-dose { background: var(--c-primary-bg); color: var(--c-primary-text); }
.badge-meal { background: var(--c-low-bg); color: var(--c-low-text); }
.badge-bg { background: var(--c-hypo-bg); color: var(--c-hypo-text); }
.more { text-align: center; margin: 16px 0; }
.form-body { padding: 16px; }
.form-head { display: flex; justify-content: space-between; align-items: center; }
.form-head h3 { margin: 0; font-size: 18px; font-weight: 600; color: var(--c-text); }
.cancel-btn { min-height: 44px; padding: 0 8px; border: 0; background: none; font-size: 16px; color: var(--c-text-2); }
.kinds { display: flex; gap: 8px; margin: 4px 0 12px; }
.kinds button { flex: 1; min-height: 44px; font-size: 15px; border: 1px solid var(--c-border); border-radius: 8px; background: var(--c-card); color: var(--c-text); }
.kinds button.on { border-color: var(--c-primary); color: var(--c-primary); }
.line { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin: 10px 0; font-size: 15px; color: var(--c-text); }
.line input, .line select { flex: 1; min-width: 0; min-height: 44px; box-sizing: border-box; padding: 6px 8px; font-size: 16px; border: 1px solid var(--c-border); border-radius: 8px; background: var(--c-card); color: var(--c-text); }
.field { flex: 1; display: flex; align-items: center; gap: 6px; min-width: 0; }
.suffix { font-size: 14px; color: var(--c-text-2); white-space: nowrap; }
.form-error { margin: 8px 0 0; font-size: 14px; color: var(--c-hypo-text); }
.delete-btn { height: 100%; }
.save-btn { margin-top: 12px; min-height: 44px; }
</style>
