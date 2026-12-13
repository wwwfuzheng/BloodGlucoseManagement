<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { showFailToast } from 'vant'
import type { EpochMs } from '../engine/types'
import { basalReminderDue } from '../engine/basal'
import { localDateKey, localTimeOn } from '../engine/time'
import { buildBackup, downloadBackup, markBackedUp, needsBackupReminder } from '../data/backup'
import { useRepository } from '../data/repo'
import { SCHEMA_VERSION, type Meta } from '../data/schema'
import { useProfileStore } from '../stores/profile'
import { useRecordsStore } from '../stores/records'
import { useTrialStore } from '../stores/trial'

const props = defineProps<{ now: EpochMs }>()
const profile = useProfileStore()
const records = useRecordsStore()
const trial = useTrialStore()
const meta = ref<Meta | undefined>()
const busy = ref(false)

// 读取失败时按「没备份过、今天没点还没打」处理：提醒照常出现，不会悄悄消失
onMounted(async () => {
  try { meta.value = await useRepository().getMeta() } catch { meta.value = { key: 'meta', schemaVersion: SCHEMA_VERSION } }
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
.banners { display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px; }
.banner { background: var(--c-high-bg); border: 1px solid var(--c-high-border); border-radius: 10px; padding: 10px 12px; color: var(--c-high-text); }
.actions { display: flex; gap: 8px; margin-top: 8px; }
</style>
