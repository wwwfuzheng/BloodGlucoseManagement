<script setup lang="ts">
import { routeLocationKey } from 'vue-router'
import { computed, inject, nextTick, onMounted, ref, watch } from 'vue'
import { showConfirmDialog, showFailToast, showToast } from 'vant'
import { INSULINS } from '../engine/insulins'
import { formatHHmm, groupByLocalDay, localDateKey } from '../engine/time'
import type { EpochMs, InsulinId, Trend } from '../engine/types'
import { habitDoseFor } from '../engine/params'
import { useRepository } from '../data/repo'
import type { BgReading, DoseRecord, ExerciseRecord, MealRecord, TrialRecord } from '../data/schema'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import PageHeader from '../components/ui/PageHeader.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import ActionIcon from '../components/ui/ActionIcon.vue'
import EatForm, { type EatValue } from '../components/EatForm.vue'
import TrendPicker from '../components/TrendPicker.vue'
import { mealItemText, pickedFromMeal, type PickedFood } from '../data/foods'
import { daySummary, type SummaryItem } from '../ui/daySummary'
import { shortInsulinName } from '../ui/insulinLabel'
import { buildOccasions, type Occasion, type Single } from '../ui/occasions'
import { toLocalInput } from '../ui/localTime'
import { EXERCISE_KINDS, EXERCISE_LABEL } from '../ui/exerciseLabel'

type Kind = 'dose' | 'meal' | 'exercise' | 'bg'
type Row =
  | { kind: 'dose'; time: EpochMs; id: string; rec: DoseRecord }
  | { kind: 'meal'; time: EpochMs; id: string; rec: MealRecord }
  | { kind: 'exercise'; time: EpochMs; id: string; rec: ExerciseRecord }
  | { kind: 'bg'; time: EpochMs; id: string; rec: BgReading }

const profile = useProfileStore()
const records = useRecordsStore()

const route = inject(routeLocationKey, null)
const target = computed(() => route?.query.trial)
const readingTime = computed(() => {
  const time = Number(route?.query.at)
  if (!target.value && Number.isSafeInteger(time) && time >= startOfDay(30) && time <= Date.now()) return time
})
const page = ref<HTMLElement>()
const PAGE_DAYS = 3
const days = ref(PAGE_DAYS)
const rows = ref<Row[]>([])
const trials = ref<TrialRecord[]>([])
const loadState = ref<'loading' | 'ready' | 'error'>('loading')
let loadSeq = 0

const startOfDay = (offset: number): EpochMs => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset).getTime()
}

async function loadVisible() {
  const seq = ++loadSeq
  loadState.value = 'loading'
  try {
    await readRows(seq)
    if (seq === loadSeq) loadState.value = 'ready'
  } catch (err) {
    if (seq !== loadSeq) return
    loadState.value = 'error'
    showFailToast(err instanceof Error ? err.message : '加载失败')
  }
}
async function readRows(seq: number) {
  const repo = useRepository()
  const from = startOfDay(days.value - 1)
  const to = Math.max(startOfDay(-1), Date.now() + 60 * 60_000)
  const [doses, meals, bg, exercises, allTrials] = await Promise.all([repo.listDoses(from, to), repo.listMeals(from, to), repo.listBg(from, to), repo.listExercises(from, to), repo.listTrials()])
  if (seq !== loadSeq) return
  trials.value = allTrials.filter(t => t.createdAt >= from - 60 * 60_000 && t.createdAt < to)
  rows.value = [
    ...doses.map((rec): Row => ({ kind: 'dose', time: rec.time, id: rec.id, rec })),
    ...meals.map((rec): Row => ({ kind: 'meal', time: rec.time, id: rec.id, rec })),
    ...exercises.map((rec): Row => ({ kind: 'exercise', time: rec.time, id: rec.id, rec })),
    ...bg.map((rec): Row => ({ kind: 'bg', time: rec.time, id: rec.id, rec })),
  ]
}

async function showTarget() {
  const id = target.value
  const at = readingTime.value
  if (at !== undefined) days.value = Math.max(days.value, Math.ceil((startOfDay(0) - at) / 86400000) + 2)
  if (typeof id === 'string') {
    try {
      const t = await useRepository().getTrial(id)
      if (t) days.value = Math.max(days.value, Math.ceil((startOfDay(0) - t.createdAt) / 86400000) + 2)
    } catch { showFailToast('暂时找不到这次试算，请按日期查找') }
  }
  await loadVisible()
  if (id || at !== undefined) {
    await nextTick()
    const card = page.value?.querySelector('.focused')
    if (card) card.scrollIntoView?.({ block: 'center' })
    else if (loadState.value === 'ready') showToast(id ? '这次试算的原记录已找不到' : '这次实测已找不到，请按日期核对')
  }
}
onMounted(showTarget)
watch([target, readingTime], showTarget)
async function loadMore() {
  days.value += PAGE_DAYS
  await loadVisible()
}
const readOnly = (r: Row) => r.kind === 'bg' && r.rec.source === 'review'
function onRow(r: Row) {
  if (readOnly(r)) { showToast('复盘记录请在复盘页查看'); return }
  openEdit(r)
}

type Item = Occasion | Single
function focused(item: Item) {
  const at = readingTime.value
  if (item.kind === 'single') return item.type === 'bg' && item.time === at
  return item.trialId === target.value || (at !== undefined && (item.bg?.time === at || item.review?.measuredAt === at))
}
const isBasal = (d: DoseRecord) => d.role === 'basal'
const items = computed(() => buildOccasions({
  doses: rows.value.flatMap(r => (r.kind === 'dose' ? [r.rec] : [])),
  meals: rows.value.flatMap(r => (r.kind === 'meal' ? [r.rec] : [])),
  bgs: rows.value.flatMap(r => (r.kind === 'bg' ? [r.rec] : [])),
  exercises: rows.value.flatMap(r => (r.kind === 'exercise' ? [r.rec] : [])),
  trials: trials.value, now: Date.now(), isBasal,
}))
const groups = computed(() => loadState.value === 'ready' ? groupByLocalDay(items.value) : [])
function summaryOf(list: Item[]): string {
  const out: SummaryItem[] = []
  for (const it of list) {
    if (it.kind === 'single') {
      const r = it.rec
      out.push(it.type === 'dose' ? { kind: 'dose', units: (r as DoseRecord).units }
        : it.type === 'meal' ? { kind: 'meal', carbs: (r as MealRecord).totalCarbs }
          : it.type === 'exercise' ? { kind: 'exercise', minutes: (r as ExerciseRecord).durationMin } : { kind: 'bg' })
    } else {
      if (it.dose) out.push({ kind: 'dose', units: it.dose.units })
      if (it.meal) out.push({ kind: 'meal', carbs: it.meal.totalCarbs })
      if (it.exercise) out.push({ kind: 'exercise', minutes: it.exercise.durationMin })
      if (it.bg) out.push({ kind: 'bg' })
      if (it.review?.actualBg !== undefined && !it.review.countedElsewhere) out.push({ kind: 'bg' })
    }
  }
  return daySummary(out)
}
const singleRow = (s: Single): Row => ({ kind: s.type, time: s.time, id: s.rec.id, rec: s.rec } as Row)
const TREND_LABEL: Record<string, string> = { upFast: '快升', up: '上升', flat: '平稳', down: '下降', downFast: '快降' }
const trendText = (b: BgReading) => (b.trend ? ' ' + (TREND_LABEL[b.trend] ?? '') : '')
const doseText = (d: DoseRecord) => `${INSULINS[d.insulinId] ? shortInsulinName(INSULINS[d.insulinId]) : d.insulinId} ${d.units} 单位`
const mealText = (m: MealRecord) => {
  const names = m.items.map(mealItemText).join('、')
  return `${m.totalCarbs} 克碳水${names ? `（${names}）` : ''}`
}
const exerciseText = (e: ExerciseRecord) => `${EXERCISE_LABEL[e.kind]} ${e.durationMin} 分钟`
const bgText2 = (b: BgReading) => `${b.value.toFixed(1)} mmol/L${trendText(b)}`
interface Part { key: Kind; text: string; row: Row }
function partsOf(o: Occasion): Part[] {
  const p: Part[] = []
  if (o.bg) p.push({ key: 'bg', text: bgText2(o.bg), row: { kind: 'bg', time: o.bg.time, id: o.bg.id, rec: o.bg } })
  if (o.dose) p.push({ key: 'dose', text: doseText(o.dose), row: { kind: 'dose', time: o.dose.time, id: o.dose.id, rec: o.dose } })
  if (o.meal) p.push({ key: 'meal', text: mealText(o.meal), row: { kind: 'meal', time: o.meal.time, id: o.meal.id, rec: o.meal } })
  if (o.exercise) {
    const e = o.exercise
    const late = formatHHmm(e.time) !== formatHHmm(o.time) ? `（${formatHHmm(e.time)} 开始）` : ''
    p.push({ key: 'exercise', text: exerciseText(e) + late, row: { kind: 'exercise', time: e.time, id: e.id, rec: e } })
  }
  return p
}
function reviewText(o: Occasion): string {
  const r = o.review
  if (!r) return ''
  if (r.changed) return '复盘读数已修改或删除，未计入分析'
  if (r.actualBg === undefined) return '待复盘 · 去核对'
  const pred = r.predicted !== undefined ? `（预测约 ${r.predicted < 2 ? '<2' : r.predicted.toFixed(1)}）` : ''
  const time = r.measuredAt && r.measuredAt !== r.dueAt
    ? localDateKey(r.measuredAt).slice(5) + ' ' + formatHHmm(r.measuredAt) + ' '
    : `${(r.dueAt - o.time) / 3_600_000} 小时后`
  return `${time}实际 ${r.actualBg.toFixed(1)}${pred}`
}
const KIND_LABEL: Record<Kind, string> = { dose: '打针', meal: '吃东西', exercise: '运动', bg: '血糖' }
const todayKey = computed(() => localDateKey(Date.now()))

function label(r: Row): string {
  const hm = formatHHmm(r.time)
  if (r.kind === 'dose') return `${hm} ${(INSULINS[r.rec.insulinId] ? shortInsulinName(INSULINS[r.rec.insulinId]) : r.rec.insulinId)} ${r.rec.units} 单位`
  if (r.kind === 'meal') {
    const names = r.rec.items.map(mealItemText).join('、')
    return `${hm} ${r.rec.totalCarbs} 克碳水${names ? `（${names}）` : ''}`
  }
  if (r.kind === 'exercise') return `${hm} ${exerciseText(r.rec)}`
  return `${hm} ${r.rec.value} mmol/L${trendText(r.rec)}`
}

// ---- 表单 ----
const show = ref(false)
const editing = ref<Row | undefined>()
const kind = ref<Kind>('dose')
const timeText = ref('')
const insulinId = ref<InsulinId>('aspart')
const unitsText = ref('')
const eatValue = ref<EatValue | undefined>()
const eatKey = ref(0) // 每次打开表单重建 EatForm
const eatInitial = ref<{ items: PickedFood[] } | { grams: number } | undefined>()
const bgText = ref('')
const trend = ref<Trend | undefined>('flat') // 修改没记过趋势的血糖时为空，不替用户填「平稳」
const exKind = ref<ExerciseRecord['kind']>('walk')
const durationText = ref('30')
const saving = ref(false)
const formError = ref('')
const unitsTouched = ref(false)

const insulinOptions = computed(() => {
  const p = profile.profile
  const ids = p ? [...new Set([p.bolusInsulinId, p.basalHabit.insulinId])] : []
  return ids.map(id => ({ id, name: (profile.catalog[id].role === 'basal' ? '长效' : '短效') + ' · ' + shortInsulinName(profile.catalog[id]) }))
})

function resetForm() {
  timeText.value = toLocalInput(Date.now())
  insulinId.value = profile.profile?.bolusInsulinId ?? 'aspart'
  unitsText.value = ''; bgText.value = ''; trend.value = 'flat'
  eatValue.value = undefined; eatInitial.value = undefined; eatKey.value++
  exKind.value = 'walk'; durationText.value = '30'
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
  else if (r.kind === 'meal') {
    const picked = pickedFromMeal(r.rec.items, profile.allFoods)
    eatInitial.value = picked ? { items: picked } : { grams: r.rec.totalCarbs }
  }
  else if (r.kind === 'exercise') { exKind.value = r.rec.kind; durationText.value = String(r.rec.durationMin) }
  else { bgText.value = String(r.rec.value); trend.value = r.rec.trend }
  show.value = true
}
async function removeFromForm() {
  const e = editing.value
  if (!e) return
  if (await remove(e)) show.value = false
}

const num = (s: string) => (s.trim() === '' ? NaN : Number(s))

async function save() {
  if (saving.value) return
  formError.value = ''
  // 控件只显示到分钟。没动时间时保留秒数，复盘仍能识别原记录。
  const time = editing.value && toLocalInput(editing.value.time) === timeText.value
    ? editing.value.time : new Date(timeText.value).getTime()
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
      const v = eatValue.value
      if (!v) { formError.value = '请选择食物，或直接填碳水克数'; showFailToast(formError.value); return }
      if (e?.kind === 'meal') {
        // 以克数打开：保留原来的吸收时间；克数没改时连明细一起保留
        // 只按保存时表单所处的模式判断（克数模式发出的是单条「手动记录」），不看打开时的模式
        const fromGrams = !!eatInitial.value && 'grams' in eatInitial.value && v.items.length === 1 && !v.items[0].foodId
        const next = fromGrams
          ? (v.totalCarbs === e.rec.totalCarbs ? { items: e.rec.items, totalCarbs: e.rec.totalCarbs } : { ...v, absorptionMin: e.rec.absorptionMin })
          : v
        await records.updateMeal({ ...e.rec, time, ...next }, now)
      } else {
        await records.addMeal({ time, ...v }, now)
      }
    } else if (kind.value === 'exercise') {
      const durationMin = num(durationText.value)
      if (e?.kind === 'exercise') await records.updateExercise({ ...e.rec, time, kind: exKind.value, durationMin }, now)
      else await records.addExercise({ time, kind: exKind.value, durationMin, source: 'manual' }, now)
    } else {
      const value = num(bgText.value)
      if (e?.kind === 'bg') await records.updateBg({ ...e.rec, time, value, trend: trend.value }, now)
      else {
        const input = { time, value, trend: trend.value, source: 'manual' as const }
        let result = await records.addUniqueBg(input, now)
        if (result.status === 'conflict') {
          try {
            await showConfirmDialog({
              title: '同一分钟有不同的血糖',
              message: `已记过 ${result.bg.value}，这次填的是 ${value}。如果是记错了，请修改原记录。确实又测了一次吗？`,
              confirmButtonText: '再记一次',
            })
          } catch { return }
          result = await records.addUniqueBg(input, now, true)
        }
        if (result.status === 'exists') showToast('这次血糖已记过，沿用原记录')
      }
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

async function remove(r: Row): Promise<boolean> {
  try {
    await showConfirmDialog({ title: '删除这条记录？', message: label(r), confirmButtonText: '删除', confirmButtonColor: 'var(--c-hypo)' })
  } catch { return false }
  try {
    if (r.kind === 'dose') await records.deleteDose(r.id)
    else if (r.kind === 'meal') await records.deleteMeal(r.id)
    else if (r.kind === 'exercise') await records.deleteExercise(r.id)
    else await records.deleteBg(r.id)
    await loadVisible()
    return true
  } catch (err) {
    showFailToast(err instanceof Error ? err.message : '删除失败')
    return false
  }
}
</script>

<template>
  <main ref="page" class="page records-page">
    <PageHeader title="记录">
      <button type="button" class="add-btn" @click="openAdd">补记</button>
    </PageHeader>

    <div v-if="loadState === 'error'" class="card" role="alert">
      <p>记录读取失败，请重新读取后再核对。</p>
      <van-button block @click="loadVisible">重新读取</van-button>
    </div>
    <p v-else-if="loadState === 'loading'" role="status">正在读取记录…</p>
    <EmptyState v-else-if="groups.length === 0" title="这段时间还没有记录" desc="点右上角「补记」添加一条" />
    <section v-for="g in groups" :key="g.date" class="day">
      <h3 class="day-title">
        <span class="day-date">{{ g.date }}<span v-if="g.date === todayKey">（今天）</span></span>
        <span class="day-sum">{{ summaryOf(g.items) }}</span>
      </h3>
      <template v-for="it in g.items" :key="it.kind === 'occasion' ? 'o' + it.trialId : it.type + it.rec.id">
        <div v-if="it.kind === 'occasion'" class="occasion day-card" :class="{ focused: focused(it) }">
          <div class="occ-title">{{ it.slot }} {{ formatHHmm(it.time) }}</div>
          <div class="occ-items">
            <div v-for="p in partsOf(it)" :key="p.key" class="item-line">
              <button type="button" class="occ-item" :class="'item-' + p.key" @click="onRow(p.row)">
                <span class="badge" :class="'badge-' + p.key">{{ KIND_LABEL[p.key] }}</span><span class="occ-text">{{ p.text }}</span>
              </button>
              <button type="button" class="item-edit" :aria-label="'修改 ' + label(p.row)" @click="openEdit(p.row)"><ActionIcon name="edit" /></button>
              <button type="button" class="item-delete" :aria-label="'删除 ' + label(p.row)" @click="remove(p.row)"><ActionIcon name="delete" /></button>
            </div>
          </div>
          <a v-if="it.review" class="occ-review" :href="'#/review?trial=' + encodeURIComponent(it.trialId)">{{ reviewText(it) }}</a>
        </div>
        <div v-else class="day-card single-card item-line" :class="{ focused: focused(it) }">
          <button type="button" class="record-row" @click="onRow(singleRow(it))">
            <span class="badge" :class="'badge-' + it.type">{{ KIND_LABEL[it.type] }}</span><span class="row-text">{{ label(singleRow(it)) }}</span>
            <van-tag v-if="readOnly(singleRow(it))" plain type="primary" class="ro-tag">复盘</van-tag>
          </button>
          <template v-if="!readOnly(singleRow(it))">
            <button type="button" class="item-edit" :aria-label="'修改 ' + label(singleRow(it))" @click="openEdit(singleRow(it))">
              <ActionIcon name="edit" />
            </button>
            <button type="button" class="item-delete" :aria-label="'删除 ' + label(singleRow(it))" @click="remove(singleRow(it))">
              <ActionIcon name="delete" />
            </button>
          </template>
        </div>
      </template>
    </section>

    <div v-if="loadState === 'ready'" class="more"><van-button size="small" class="more-btn" @click="loadMore">加载更早</van-button></div>

    <van-popup v-model:show="show" position="bottom" round class="record-form">
      <div class="form-body">
        <div class="form-head">
          <h3>{{ editing ? '编辑记录' : '补记' }}</h3>
          <button type="button" class="cancel-btn" @click="show = false">取消</button>
        </div>
        <div v-if="!editing" class="kinds">
          <button type="button" class="kind-dose" :class="{ on: kind === 'dose' }" :aria-pressed="kind === 'dose'" @click="kind = 'dose'">打针</button>
          <button type="button" class="kind-meal" :class="{ on: kind === 'meal' }" :aria-pressed="kind === 'meal'" @click="kind = 'meal'">吃东西</button>
          <button type="button" class="kind-exercise" :class="{ on: kind === 'exercise' }" :aria-pressed="kind === 'exercise'" @click="kind = 'exercise'">运动</button>
          <button type="button" class="kind-bg" :class="{ on: kind === 'bg' }" :aria-pressed="kind === 'bg'" @click="kind = 'bg'">血糖</button>
        </div>
        <p class="form-guide">{{ editing ? '请核对实际时间和内容，改好后点「保存」。' : '先选要补记的内容，再把时间改为实际发生的时间。' }}</p>
        <label class="line">时间<input v-model="timeText" class="f-time" type="datetime-local"></label>
        <template v-if="kind === 'dose'">
          <label class="line">胰岛素
            <select v-model="insulinId" class="f-insulin">
              <option v-for="o in insulinOptions" :key="o.id" :value="o.id">{{ o.name }}</option>
            </select>
          </label>
          <p v-if="!editing" class="form-guide">请按当时实际打的单位数填写，别忘了核对预填值。</p>
          <label class="line">剂量<span class="field"><input v-model="unitsText" class="f-units" @input="unitsTouched = true" inputmode="decimal"><span class="suffix">单位</span></span></label>
        </template>
        <EatForm v-else-if="kind === 'meal'" :key="eatKey" :foods="profile.allFoods" :initial="eatInitial" @change="v => (eatValue = v)" />
        <template v-else-if="kind === 'exercise'">
          <div class="line">方式
            <span class="ex-kinds">
              <button
                v-for="k in EXERCISE_KINDS" :key="k.kind" type="button" :class="['ex-' + k.kind, { on: exKind === k.kind }]"
                :aria-pressed="exKind === k.kind" @click="exKind = k.kind"
              >{{ k.label }}</button>
            </span>
          </div>
          <label class="line">时长<span class="field"><input v-model="durationText" class="f-duration" inputmode="numeric"><span class="suffix">分钟</span></span></label>
        </template>
        <template v-else>
          <label class="line">血糖<span class="field"><input v-model="bgText" class="f-bg" inputmode="decimal"><span class="suffix">mmol/L</span></span></label>
          <div class="trend-label">趋势<span v-if="!trend">没记过，可以不选</span></div>
          <TrendPicker v-model="trend" />
        </template>
        <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>
        <van-button block type="primary" class="save-btn" :disabled="saving" @click="save">保存</van-button>
        <van-button v-if="editing" block plain type="danger" class="form-delete" @click="removeFromForm">删除</van-button>
      </div>
    </van-popup>
  </main>
</template>

<style scoped>
.add-btn { min-height: 46px; padding: 0 16px; border: 0; border-radius: 12px; background: var(--c-primary); font-size: 18px; font-weight: 600; color: white; }
.add-btn::before { content: '＋'; margin-right: 3px; }
.form-guide { font-size: 16px; color: var(--c-text-2); margin: 10px 0; }
.day-title { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; margin: 16px 0 10px; font-size: 16px; font-weight: 600; color: var(--c-text-2); }
.day-date { color: var(--c-text); font-size: 18px; }
.day-sum { font-size: 16px; font-weight: 400; color: var(--c-text-2); text-align: left; }
.day-card { background: var(--c-card); border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow-card); margin-bottom: 8px; }
.occasion { padding: 10px 14px; }
.occ-title { font-size: 18px; font-weight: 600; color: var(--c-text); padding-bottom: 6px; }
.occ-items { display: flex; flex-direction: column; }
/* 每一项一行：左边文字（点了也是修改），右边修改、删除两个图标 */
.item-line { display: flex; align-items: center; }
.occ-items .item-line { border-top: 1px solid var(--c-border); }
.occ-items .item-line:first-child { border-top: 0; }
.occ-item { flex: 1; min-width: 0; display: flex; align-items: center; min-height: 44px; padding: 0; border: 0; background: none; font-size: 17px; color: var(--c-text); text-align: left; }
.occ-text, .row-text { min-width: 0; }
.item-edit, .item-delete { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; padding: 0; border: 0; background: none; color: var(--c-text-3); }
.item-edit { color: var(--c-primary); margin-left: 6px; }
.item-delete { color: var(--c-hypo-text); margin-left: 4px; margin-right: -10px; }
.focused { box-shadow: 0 0 0 2px var(--c-primary); }
.occ-review { display: flex; align-items: center; min-height: 48px; font-size: 16px; color: var(--c-primary-text); font-weight: 600; }
.form-delete { margin-top: 8px; min-height: 44px; }
.single-card { padding: 0 14px; }
.record-row { flex: 1; min-width: 0; display: flex; align-items: center; min-height: 48px; padding: 0; border: 0; background: none; font-size: 17px; color: var(--c-text); text-align: left; }
.ro-tag { margin-left: auto; }
.badge { align-self: center; margin-right: 8px; padding: 1px 8px; border-radius: 10px; font-size: 16px; white-space: nowrap; }
.badge-dose { background: var(--c-primary-bg); color: var(--c-primary-text); }
.badge-meal { background: var(--c-low-bg); color: var(--c-low-text); }
.badge-exercise { background: var(--c-ok-bg); color: var(--c-ok-text); }
.badge-bg { background: var(--c-hypo-bg); color: var(--c-hypo-text); }
.more { text-align: center; margin: 16px 0; }
.form-body { padding: 16px 16px calc(16px + env(safe-area-inset-bottom)); }
.form-head { position: sticky; top: 0; z-index: 1; background: white; display: flex; justify-content: space-between; align-items: center; }
.form-head h3 { margin: 0; font-size: 18px; font-weight: 600; color: var(--c-text); }
.cancel-btn { min-height: 44px; padding: 0 8px; border: 0; background: none; font-size: 16px; color: var(--c-text-2); }
.kinds { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 4px 0 12px; }
.kinds button { flex: 1; min-height: 44px; font-size: 17px; border: 1px solid var(--c-field); border-radius: 8px; background: var(--c-card); color: var(--c-text); }
.ex-kinds { flex: 1; display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
.ex-kinds button { flex: 1; min-height: 44px; font-size: 17px; border: 1px solid var(--c-field); border-radius: 8px; background: var(--c-card); color: var(--c-text); }
.ex-kinds button.on, .kinds button.on { border-color: var(--c-primary); color: white; background: var(--c-primary); font-weight: 600; }
.line { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin: 10px 0; font-size: 17px; color: var(--c-text); }
.line input, .line select { flex: 1; min-width: 0; min-height: 44px; box-sizing: border-box; padding: 6px 8px; font-size: 16px; border: 1px solid var(--c-field); border-radius: 8px; background: var(--c-card); color: var(--c-text); }
.field { flex: 1; display: flex; align-items: center; gap: 6px; min-width: 0; }
.trend-label { margin: 10px 0 6px; font-size: 17px; color: var(--c-text); }
.trend-label span { margin-left: 8px; font-size: 16px; color: var(--c-text-2); }
.suffix { font-size: 16px; color: var(--c-text-2); white-space: nowrap; }
.form-error { margin: 8px 0 0; font-size: 16px; color: var(--c-hypo-text); }
.save-btn { margin-top: 12px; min-height: 44px; }
.ex-kinds button, .kinds button { padding: 4px 0; min-height: 48px; }
@media (max-width: 359px) { .kinds { grid-template-columns: repeat(2, 1fr); } }
</style>
