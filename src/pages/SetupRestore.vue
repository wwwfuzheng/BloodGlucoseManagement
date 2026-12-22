<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { showSuccessToast } from 'vant'
import { BackupError, parseBackup, type BackupFile } from '../data/backup'
import { formatHHmm, localDateKey } from '../engine/time'
import { useLocalDataStore } from '../stores/localData'

const props = defineProps<{ accepted: boolean }>()
const local = useLocalDataStore()
const router = useRouter()
const input = ref<HTMLInputElement>()
const backup = shallowRef<BackupFile>()
const error = ref('')

async function choose() {
  const file = input.value?.files?.[0]
  if (!file || !props.accepted || local.busy) return
  local.busy = true
  error.value = ''
  try {
    const parsed = parseBackup(await file.text())
    if (!parsed.data.profile) {
      error.value = '这份备份没有个人设置，请换一个文件。'
      return
    }
    backup.value = parsed
  } catch (e) {
    error.value = e instanceof BackupError ? e.message : '无法读取，请选择血糖试算导出的备份文件。'
  } finally {
    if (input.value) input.value.value = ''
    local.busy = false
  }
}

async function restore() {
  const file = backup.value
  if (!file || !props.accepted || local.busy) return
  local.busy = true
  try {
    await local.restore(file, 'initial')
    await router.replace('/trial')
    showSuccessToast('备份已恢复')
  } catch (e) {
    // 导入提交后读取失败由首次设置页提示重试，不能重新填写覆盖备份。
    if (local.reloadFailed) return
    error.value = e instanceof BackupError ? e.message : '恢复失败，请重新选择备份文件。'
  } finally {
    backup.value = undefined
    local.busy = false
  }
}
</script>

<template>
  <button type="button" class="restore" :disabled="!accepted || local.busy" @click="input?.click()">
    已有备份？从备份恢复
  </button>
  <input ref="input" hidden type="file" accept=".json,application/json" :disabled="!accepted || local.busy" @change="choose">
  <p v-if="error" role="alert">{{ error }}</p>
  <van-popup v-if="backup" :show="true" position="bottom" round :close-on-click-overlay="!local.busy"
    @update:show="v => { if (!v && !local.busy) backup = undefined }">
    <section>
      <h2>恢复这份备份？</h2>
      <p>导出时间 {{ localDateKey(backup.exportedAt) }} {{ formatHHmm(backup.exportedAt) }}</p>
      <p>将恢复个人设置和记录，含 {{ backup.data.trials.length }} 次试算、{{ backup.data.bgReadings.length }} 条血糖记录。导入的血糖仪读数不在备份里。</p>
      <p>请确认是你自己的备份。恢复后先核对用药和系数，并补记备份后发生的情况。</p>
      <van-button block type="primary" :loading="local.busy" @click="restore">确认恢复</van-button>
      <van-button block :disabled="local.busy" @click="backup = undefined">取消恢复</van-button>
    </section>
  </van-popup>
</template>

<style scoped>
.restore { display: block; margin: 10px auto 0; padding: 8px; min-height: 48px; background: none; border: 0; color: var(--c-primary-text); font-size: 17px; }
.restore:disabled { color: var(--c-text-3); }
[role=alert] { color: var(--c-hypo-text); }
section { max-width: 600px; padding: 20px 20px calc(20px + env(safe-area-inset-bottom)); margin: auto; }
h2 { margin: 0; font-size: 22px; }
.van-button + .van-button { margin-top: 10px; }
</style>
