<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { showFailToast } from 'vant'
import type { EpochMs } from '../engine/types'
import { basalReminderDue } from '../engine/basal'
import { localDateKey, localTimeOn } from '../engine/time'
import { buildBackup, downloadBackup, markBackedUp, needsBackupReminder } from '../data/backup'
import { useRepository } from '../data/repo'
import { SCHEMA_VERSION, type CalibRecord, type Meta } from '../data/schema'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import { useTrialStore } from '../stores/trial'
import { KIND_NAME, untilText } from '../ui/calibrate'

const props = defineProps<{ now: EpochMs }>()
const profile = useProfileStore()
const records = useRecordsStore()
const trial = useTrialStore()
const meta = ref<Meta | undefined>()
const busy = ref(false)
/** 进行中的专项校准：提醒别吃东西、别打针，到时间后提醒去填结果 */
const calib = ref<CalibRecord | undefined>()

// 读取失败时按「没备份过、今天没点还没打」处理：提醒照常出现，不会悄悄消失
onMounted(async () => {
  try { meta.value = await useRepository().getMeta() } catch { meta.value = { key: 'meta', schemaVersion: SCHEMA_VERSION } }
  try { calib.value = (await useRepository().listCalibTests()).filter(t => t.status === 'running').pop() } catch { /* 读不到就不提醒 */ }
})
const calibText = computed(() => {
  const t = calib.value
  if (!t) return ''
  const name = `专项校准（${KIND_NAME[t.kind]}）`
  return props.now >= t.dueAt
    ? `${name}到时间了`
    : `${name}进行中：${untilText(t.dueAt, props.now)} 之前不要${t.kind === 'meal' ? '再' : ''}吃东西、打短效。低于 ${profile.targets.safeLow.toFixed(1)} 时先补糖`
})

const basalDue = computed(() => {
  const p = profile.profile
  if (!p || !meta.value) return null
  if (meta.value.basalReminderDismissedOn === localDateKey(props.now)) return null
  const recorded = records.doses.filter(d => d.role === 'basal')
  return basalReminderDue(p.basalHabit, recorded, props.now)
})
const backupDays = computed(() => {
  const p = profile.profile
  if (!p || !meta.value) return undefined
  if (!needsBackupReminder(meta.value.lastBackupAt, p.setupAt, p.backupIntervalDays, props.now)) return undefined
  return Math.floor((props.now - (meta.value.lastBackupAt ?? p.setupAt)) / 86_400_000)
})

async function logBasal() {
  const p = profile.profile
  const hhmm = basalDue.value
  if (!p || !hhmm || busy.value) return
  busy.value = true
  try {
    await records.addDose({
      time: localTimeOn(props.now, hhmm), insulinId: p.basalHabit.insulinId,
      units: p.basalHabit.unitsPerDose, role: 'basal', source: 'manual',
    }, props.now)
    void trial.loadReviews(Date.now())
    await trial.loadMeta()
  } catch (e) {
    showFailToast(e instanceof Error ? e.message : '补记失败')
  } finally { busy.value = false }
}
async function dismissBasal() {
  if (busy.value) return
  busy.value = true
  try {
    const repo = useRepository()
    const next: Meta = { ...(await repo.getMeta()), basalReminderDismissedOn: localDateKey(props.now) }
    await repo.saveMeta(next)
    meta.value = next
    void trial.loadReviews(Date.now())
    await trial.loadMeta() // 预测从现在起按漏打计算
  } catch (e) {
    showFailToast(e instanceof Error ? e.message : '保存失败')
  } finally { busy.value = false }
}
async function backupNow() {
  if (busy.value) return
  busy.value = true
  try {
    const repo = useRepository()
    const file = await buildBackup(repo, props.now)
    const ok = await downloadBackup(file)
    if (ok) await markBackedUp(repo, props.now)
    meta.value = await repo.getMeta()
  } catch (e) {
    showFailToast(e instanceof Error ? e.message : '备份失败')
  } finally { busy.value = false }
}
</script>

<template>
  <div class="banners">
    <div v-if="calib" class="banner calib">
      <div>{{ calibText }}</div>
      <!-- hash 路由，直接用链接 -->
      <a class="calib-link" href="#/calibrate">{{ now >= calib.dueAt ? '去填结果' : '去看看' }}</a>
    </div>
    <div v-if="basalDue" class="banner">
      <div>今天 {{ basalDue }} 的长效打了吗？</div>
      <div class="actions">
        <van-button size="small" type="primary" :disabled="busy" @click="logBasal">打了，按习惯补记</van-button>
        <van-button size="small" :disabled="busy" @click="dismissBasal">还没打</van-button>
      </div>
    </div>
    <div v-if="backupDays !== undefined" class="banner">
      <div>已经 {{ backupDays }} 天没有备份了</div>
      <div class="actions"><van-button size="small" type="primary" :disabled="busy" @click="backupNow">立即备份</van-button></div>
    </div>
  </div>
</template>

<style scoped>
.banners:empty { display: none; }
.banners { display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px; }
.banner { background: var(--c-high-bg); border: 1px solid var(--c-high-border); border-radius: 10px; padding: 10px 12px; color: var(--c-high-text); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.calib-link { display: inline-flex; align-items: center; min-height: 44px; color: var(--c-primary-text); font-weight: 600; text-decoration: none; }
</style>
