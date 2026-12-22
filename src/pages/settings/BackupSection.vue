<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'
import { showFailToast, showSuccessToast } from 'vant'
import { BackupError, buildBackup, downloadBackup, markBackedUp, parseBackup } from '../../data/backup'
import { useRepository } from '../../data/repo'
import { useProfileStore } from '../../stores/profile'
import { useLocalDataStore } from '../../stores/localData'
import { msg, parse, saved } from './shared'
import { useDataDialogs } from './useDataDialogs'

const begin = useDataDialogs()
const router = useRouter()
const store = useProfileStore()
const local = useLocalDataStore()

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
const { busy } = storeToRefs(local)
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
  const ask = begin()
  try {
    const backup = parseBackup(await file.text())
    const choice = await ask({
      title: '导入方式', message: '覆盖会先清空现有记录和设置。合并会保留当前数据，相同编号的记录以备份为准。之后还会再确认一次。',
      confirmButtonText: '覆盖', cancelButtonText: '合并', closeOnClickOverlay: false,
    })
    if (choice === undefined) return
    const mode = choice === 'confirm' ? 'replace' : 'merge'
    const word = mode === 'replace' ? '覆盖' : '合并'
    const final = await ask({ title: '导入备份', message: `导入会${word}当前数据，确定吗？` })
    if (final !== 'confirm') return
    await local.restore(backup, mode)
    showSuccessToast('导入成功')
    if (!store.isSetup) { await router.push('/setup'); return }
  } catch (e) {
    if (local.reloadFailed) showFailToast('备份已导入，请重新读取')
    else showFailToast(e instanceof BackupError ? e.message : msg(e, '导入失败'))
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
    <p>选好间隔后，新记录的试算会在这段时间后出现在「复盘」。已有试算的核对时间不变。</p>
    <van-radio-group :model-value="reviewDelay" direction="horizontal" @update:model-value="saveDelay">
      <van-radio v-for="d in DELAYS" :key="d" :name="d" class="opt">{{ d }} 分钟</van-radio>
    </van-radio-group>
    <van-cell-group inset>
      <van-field v-model="intervalText" name="backupInterval" label="备份提醒（天）" label-align="top" type="number" />
    </van-cell-group>
    <van-button class="save" block @click="saveInterval">保存提醒间隔</van-button>
    <h3>导出与导入</h3>
    <p>点「导出备份」，把文件存到安全的地方。备份不含导入的血糖仪读数，请另存原文件。</p>
    <div class="row">
      <van-button type="primary" :disabled="busy" @click="exportNow">导出备份</van-button>
      <van-button :disabled="busy" @click="fileInput?.click()">导入备份</van-button>
    </div>
    <input ref="fileInput" type="file" accept=".json,application/json" hidden data-test="import-file" @change="onFile" />
  </div>
</template>

<style scoped>
.opt { padding: 10px 0; font-size: 17px; }
.save { margin-top: 12px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.row .van-button { flex: 1 0 120px; }
h3 { margin: 16px 0 4px; font-size: 18px; }
p { margin: 6px 0; font-size: 17px; line-height: 1.55; color: var(--c-text-2); }
</style>
