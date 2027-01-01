<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { showConfirmDialog, showFailToast, showSuccessToast } from 'vant'
import { afternoonBasal, basalStatus, basalStoppedLow, CALIB, forRatio, recentTests, testDurationMin, type CalibKind } from '../engine/calibrate'
import { DAWN_TEST } from '../engine/dawnTest'
import { INSULINS } from '../engine/insulins'
import { paramsOf } from '../engine/params'
import { habitEstimate } from '../ui/candidate'
import { dawnStatus } from '../ui/dawnText'
import { keptText } from '../ui/paramText'
import { useCalibrateStore } from '../stores/calibrate'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import {
  basalNotes, blockText, guide, KIND_NAME, KIND_PURPOSE, limitedText, LOW_STOP_TEXT, lowJustNow, OBSERVE_TEXT, paramLine,
  SCATTERED_TEXT, skippedBreakfastText, skippedDawnText, stepStatus, testLine, UNCHECKED_BASAL_TEXT,
} from '../ui/calibrate'
import { confirmNearEstimate } from './confirmParams'
import PageHeader from '../components/ui/PageHeader.vue'
import CalibGuide from '../components/calibrate/CalibGuide.vue'
import CalibRunning from '../components/calibrate/CalibRunning.vue'
import CalibStartForm from '../components/calibrate/CalibStartForm.vue'
import DawnBackfill from '../components/calibrate/DawnBackfill.vue'
import DawnResult from '../components/calibrate/DawnResult.vue'

const KINDS: CalibKind[] = ['basal', 'dawn', 'meal', 'correction']
const calib = useCalibrateStore()
const profile = useProfileStore()
const records = useRecordsStore()
const route = useRoute()
const reviewOrigin = computed(() => typeof route.meta.reviewOrigin === 'string' ? route.meta.reviewOrigin : undefined)

const now = ref(Date.now())
const loaded = ref(false)
const loadFailed = ref(false)
const open = ref<CalibKind | undefined>()
let timer: ReturnType<typeof setInterval> | undefined

async function reload() {
  now.value = Date.now()
  try { await calib.load(now.value); loadFailed.value = false; loaded.value = true } catch { loadFailed.value = true }
}
const onVisible = () => { if (document.visibilityState === 'visible') void reload() }
onMounted(() => {
  timer = setInterval(() => { now.value = Date.now() }, 30_000)
  document.addEventListener('visibilitychange', onVisible)
  void reload()
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})

// 开始后表单收起。不能靠子组件 emit：测试一存下它就被卸载了，事件发不出来
watch(() => calib.running?.id, id => { if (id !== undefined) { open.value = undefined; now.value = Date.now() } })
/** 刚因为偏低停掉的（1 小时内）：一直显示怎么补糖，刷新页面也还在 */
const lowStopped = computed(() => calib.tests.some(t => lowJustNow(t, records.bg, profile.targets.safeLow, now.value)))

const insulin = computed(() => INSULINS[profile.profile?.bolusInsulinId ?? 'aspart'])
const hours = (kind: CalibKind) =>
  Math.round(testDurationMin(kind, profile.catalog[insulin.value.id].model) / 60 * 10) / 10
const result = computed(() => calib.result(now.value))
/** 第 2 步现在的情况 */
const dawn = computed(() => calib.dawn(now.value))
const EFFORT: Record<CalibKind, string> = {
  basal: '测 1 次', dawn: `测 ${DAWN_TEST.needed} 个早上`, meal: `测 ${CALIB.needed} 次`, correction: `测 ${CALIB.needed} 次`,
}
const steps = computed(() => {
  const r = result.value, p = profile.profile
  if (!r || !p || !dawn.value) return []
  const mine = recentTests(calib.tests, now.value, insulin.value.id)
  const dawnWord = dawnStatus(dawn.value, profile.params?.dawn)
  // 早上测出稳也算第 1 步通过，但启用「早上会升」只认下午的，所以还能再测
  const wantAfternoon = afternoonBasal(calib.tests, now.value, p.basalHabit) !== 'pass'
  const again: Record<CalibKind, boolean> = { basal: wantAfternoon, dawn: true, meal: false, correction: false }
  return KINDS.map((kind, i) => {
    const locked = forRatio(kind) && r.basal === 'fail'
    const status = kind === 'dawn' ? dawnWord : stepStatus(kind, r)
    return {
      kind, no: i + 1, status, locked, tests: mine.filter(t => t.kind === kind && t.status !== 'running'),
      guide: guide(kind, {
        hours: hours(kind), bolusHours: hours('meal'), mealDelay: insulin.value.family === 'regular' ? 30 : 0, targets: profile.targets,
      }),
      effort: `${kind === 'basal' ? '' : '每次 '}${hours(kind)} 小时，${EFFORT[kind]}`,
      canStart: !p.candidate && !calib.running && !locked && (!status.done || again[kind]) && open.value !== kind,
      unusable: forRatio(kind) ? r.unusable[kind] : 0,
      skippedDawn: forRatio(kind) ? r.skippedDawn[kind] : 0,
      notes: kind === 'basal' ? basalNotes(r.basal, basalStatus(mine.filter(t => t.kind !== 'dawn')), basalStoppedLow(mine)) : [],
    }
  })
})
const showResult = computed(() => {
  const r = result.value
  return !!r && r.basal !== 'fail' && (r.icr.count > 0 || r.isf.count > 0 || r.skippedBreakfast > 0)
})
const scattered = computed(() => result.value?.icr.status === 'scattered' || result.value?.isf.status === 'scattered')

function start(kind: CalibKind) { now.value = Date.now(); open.value = kind }

async function observe() {
  const next = result.value?.proposal
  const p = profile.profile
  if (!next || !p || !profile.params) return
  const { icr, isf } = profile.params
  try {
    await showConfirmDialog({
      title: '开始观察候选系数',
      message: [
        `碳水系数 ${icr} → ${next.icr}`, `敏感系数 ${isf} → ${next.isf}`, ...keptText(paramsOf(profile.params)),
        '只用之后的日常试算做对照。当前系数和用药建议不变。',
      ].join('\n'),
    })
  } catch { return }
  if (!(await confirmNearEstimate(next.icr, next.isf, habitEstimate(p)))) return
  try {
    const at = Date.now()
    const latest = calib.result(at)?.proposal
    if (latest?.icr !== next.icr || latest.isf !== next.isf || p !== profile.profile) throw new Error('结果已变化，请重新核对')
    await calib.observe(at)
    open.value = undefined
    now.value = at
    showSuccessToast('已开始观察')
  } catch (e) { showFailToast(e instanceof Error ? e.message : '保存失败') }
}
async function restart() {
  try {
    await showConfirmDialog({ title: '重新开始', message: '之前的测试结果和观察中的候选会删掉，打针、吃饭和血糖记录保留，系数不变。' })
  } catch { return }
  try { await calib.restart(Date.now()); open.value = undefined } catch (e) { showFailToast(e instanceof Error ? e.message : '删除失败') }
}
</script>

<template>
  <main class="page calibrate">
    <PageHeader title="专项校准">
      <router-link class="back" :to="reviewOrigin ?? '/settings'">{{ reviewOrigin ? '返回复盘' : '返回设置' }}</router-link>
    </PageHeader>

    <section v-if="loadFailed" class="card error">读取记录失败，请稍后再试</section>
    <template v-else-if="loaded && result">
      <CalibRunning v-if="calib.running" :key="calib.running.id" :test="calib.running" :now="now" />
      <section v-if="lowStopped" class="card low-stop">
        <p>{{ LOW_STOP_TEXT }}</p>
        <router-link to="/trial">去试算页记录</router-link>
      </section>
      <section v-if="profile.profile?.candidate" class="card observing">
        <h2>候选系数观察中</h2>
        <p>当前系数不变。照常试算、复盘就可以，不用额外打针或改变进餐。</p>
        <router-link to="/review?tab=params">查看对照或放弃候选</router-link>
      </section>
      <div v-else-if="!calib.running" class="intro">
        <p>一共四步，一次只做一项，测完不会自动改系数。哪一步都可以单独测，长效一直打得稳，可以直接测第 3、4 步。拿不准长效稳不稳，先做第 1 步。早上血糖会自己升的人要做第 2 步。</p>
        <p><strong>开始前先和医生确认适不适合你。</strong>测试要空着肚子等几小时，或者单独打一针，没商量好就不要做，也不要为了测试故意升高血糖。平时照常试算和复盘就够了。</p>
      </div>

      <section v-for="s in steps" :key="s.kind" class="card step" :class="`step-${s.kind}`">
        <div class="head">
          <span class="no">{{ s.no }}</span>
          <h2>{{ KIND_NAME[s.kind] }}</h2>
          <span class="status" :class="{ done: s.status.done }">{{ s.status.text }}</span>
        </div>
        <p class="purpose">{{ KIND_PURPOSE[s.kind] }}</p>
        <ul v-if="s.tests.length > 0" class="tests"><li v-for="t in s.tests" :key="t.id">{{ testLine(t) }}</li></ul>
        <p v-if="s.unusable > 0" class="note">有 {{ s.unusable }} 次算不出合理的数，没有算进去</p>
        <p v-if="s.skippedDawn > 0" class="note">{{ skippedDawnText(s.skippedDawn) }}</p>
        <p v-for="n in s.notes" :key="n" :class="s.status.done ? 'purpose' : 'note'">{{ n }}</p>
        <DawnResult v-if="s.kind === 'dawn' && dawn" :state="dawn" @reload="reload" />
        <p v-if="s.locked" class="note">{{ blockText({ code: 'basalFailed' }, now) }}</p>
        <template v-if="open === s.kind && !calib.running">
          <CalibGuide :guide="s.guide" />
          <CalibStartForm :kind="s.kind" :now="now" @close="open = undefined" />
        </template>
        <template v-else>
          <details class="how">
            <summary>怎么测（{{ s.effort }}）</summary>
            <CalibGuide :guide="s.guide" />
          </details>
          <van-button v-if="s.canStart" class="start-btn" block plain type="primary" @click="start(s.kind)">
            {{ s.tests.length > 0 || s.status.done ? '再测一次' : '开始测' }}
          </van-button>
          <DawnBackfill v-if="s.kind === 'dawn' && s.canStart" :now="now" @reload="reload" />
        </template>
      </section>

      <section v-if="showResult" class="card result">
        <h2>结果</h2>
        <p>{{ paramLine('icr', result.icr, profile.params!.icr) }}</p>
        <p>{{ paramLine('isf', result.isf, profile.params!.isf) }}</p>
        <p v-if="result.skippedBreakfast > 0" class="note">{{ skippedBreakfastText(result.skippedBreakfast) }}</p>
        <p v-if="scattered" class="note">{{ SCATTERED_TEXT }}</p>
        <template v-if="result.proposal">
          <p v-if="result.basal !== 'pass'" class="note">{{ UNCHECKED_BASAL_TEXT }}</p>
          <p v-if="limitedText(result.proposal)" class="note">{{ limitedText(result.proposal) }}</p>
          <p v-if="result.proposal.changed && !calib.running && !profile.profile?.candidate">{{ OBSERVE_TEXT }}</p>
          <van-button v-if="result.proposal.changed && !calib.running && !profile.profile?.candidate" class="save" block type="primary" :loading="calib.busy" @click="observe">
            观察候选 · 碳水系数 {{ result.proposal.icr }}、敏感系数 {{ result.proposal.isf }}
          </van-button>
          <p v-else-if="!result.proposal.changed" class="same">{{ result.proposal.limited.length > 0 ? '这批测试能改的已经改完了' : '现在的系数已经和测试结果一致' }}</p>
        </template>
      </section>

      <button v-if="calib.tests.length > 0 && !calib.running" type="button" class="restart" @click="restart">重新开始</button>
    </template>
  </main>
</template>

<style scoped>
h2 { margin: 0; font-size: 17px; font-weight: 600; }
.back, .low-stop a, .observing a { display: inline-flex; align-items: center; min-height: 44px; color: var(--c-primary-text); text-decoration: none; }
.intro { margin: 0 0 14px; color: var(--c-text-2); font-size: 17px; }
.intro p { margin: 0 0 8px; }
.intro strong { color: var(--c-text); }
.error { color: var(--c-hypo-text); }
.low-stop { background: var(--c-hypo-bg); border: 1px solid var(--c-hypo-border); color: var(--c-hypo-text); box-shadow: none; }
.low-stop p { margin: 0; }
.low-stop a { font-weight: 600; }
.head { display: flex; align-items: center; gap: 8px; }
.no {
  flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--c-primary-bg); color: var(--c-primary-text);
  font-size: 16px; font-weight: 600; line-height: 24px; text-align: center;
}
.head h2 { flex: none; }
.status { margin-left: auto; min-width: 0; text-align: right; font-size: 16px; color: var(--c-text-2); }
.status.done { color: var(--c-ok-text); font-weight: 600; }
.purpose { margin: 6px 0 0; font-size: 16px; color: var(--c-text-2); }
.tests { margin: 8px 0 0; padding: 0; list-style: none; font-size: 16px; font-variant-numeric: tabular-nums; }
.note { margin: 8px 0 0; font-size: 16px; color: var(--c-high-text); }
.how { margin-top: 6px; }
.how summary { min-height: 44px; padding-block: 9px; font-weight: 600; color: var(--c-primary-text); cursor: pointer; }
.start-btn, .save { min-height: 44px; margin-top: 12px; }
.save { height: auto; padding: 10px; }
.result p { margin: 8px 0 0; }
.same { color: var(--c-ok-text); }
.restart { display: block; width: 100%; min-height: 44px; border: 0; background: none; color: var(--c-text-2); font-size: 17px; }
</style>
