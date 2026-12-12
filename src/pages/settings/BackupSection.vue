<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showFailToast, showSuccessToast } from 'vant'
import { BackupError, buildBackup, downloadBackup, importBackup, markBackedUp, parseBackup } from '../../data/backup'
import { useRepository } from '../../data/repo'
import { useProfileStore } from '../../stores/profile'
import { useRecordsStore } from '../../stores/records'
import { msg, parse, saved } from './shared'

const emit = defineEmits<{ imported: [] }>()
const router = useRouter()
const store = useProfileStore()
const records = useRecordsStore()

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
    emit('imported')
  } catch (e) {
    showFailToast(e instanceof BackupError ? e.message : msg(e, '导入失败'))
  } finally {
    input.value = ''
    busy.value = false
  }
}
onMounted(() => {
  const p = store.profile
  if (!p) return
  reviewDelay.value = p.reviewDelayMin
  intervalText.value = String(p.backupIntervalDays)
})
</script>

<template>
  <div class="sec">
    <h3>复盘延迟</h3>
    <van-radio-group :model-value="reviewDelay" direction="horizontal" @update:model-value="saveDelay">
      <van-radio v-for="d in DELAYS" :key="d" :name="d" class="opt">{{ d }} 分钟</van-radio>
    </van-radio-group>
    <van-cell-group inset>
      <van-field v-model="intervalText" name="backupInterval" label="备份提醒（天）" label-align="top" type="number" />
    </van-cell-group>
    <van-button class="save" block @click="saveInterval">保存提醒间隔</van-button>
    <div class="row">
      <van-button type="primary" :disabled="busy" @click="exportNow">导出备份</van-button>
      <van-button :disabled="busy" @click="fileInput?.click()">导入备份</van-button>
    </div>
    <input ref="fileInput" type="file" accept=".json,application/json" hidden data-test="import-file" @change="onFile" />
  </div>
</template>

<style scoped>
.opt { padding: 10px 0; font-size: 16px; }
.save { margin-top: 12px; }
.row { display: flex; gap: 8px; margin-top: 12px; }
h3 { margin: 12px 0 4px; font-size: 15px; }
</style>
