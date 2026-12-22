<script setup lang="ts">
import { useRouter } from 'vue-router'
import { showFailToast, showSuccessToast } from 'vant'
import type { ClearScope } from '../../data/repo'
import { useLocalDataStore } from '../../stores/localData'
import { useDataDialogs } from './useDataDialogs'

defineEmits<{ backup: [] }>()
const router = useRouter()
const local = useLocalDataStore()
const begin = useDataDialogs()
const history = '打针、饮食、运动、血糖、试算和复盘、快速校准测试、观察中的候选系数、导入的血糖仪读数及长效提醒状态'
const settings = '个人设置、所有系数版本和自定义食物'
const warning = '清理后，预测无法计入近期打针、饮食和运动，可能不准确。请先补记近期情况。'

async function clear(scope: ClearScope) {
  if (local.busy) return
  local.busy = true
  const ask = begin()
  const all = scope === 'all'
  const label = all ? '全部清空重来' : '保留设置清记录'
  const result = all ? `还会删除${settings}和备份提醒信息，回到首次设置。` : `会保留${settings}。`
  try {
    const proceed = await ask({
      title: `确定要${label}？`,
      message: `将删除${history}。${result}\n建议先导出备份。备份不含导入的血糖仪读数。`,
      confirmButtonText: '继续核对',
    })
    if (proceed !== 'confirm') return
    const final = await ask({
      title: all ? '最后确认全部清空' : '最后确认清除记录',
      message: `${label}后无法撤销。${warning}\n只影响当前应用，已导出的文件会保留。`,
      confirmButtonText: all ? '确认全部清空' : '确认清记录', confirmButtonColor: 'var(--c-hypo-text)',
    })
    if (final !== 'confirm') return
    try {
      await local.clear(scope)
    } catch {
      showFailToast('清理失败，数据未改动，请重试')
      return
    }
    if (all) {
      try { await router.replace('/setup') } catch { showFailToast('已清空，请重新打开应用完成设置'); return }
    }
    showSuccessToast(all ? '已清空本机数据' : '记录已清除，设置已保留')
  } finally {
    local.busy = false
  }
}
</script>

<template>
  <div class="local-data">
    <h3>清理前，建议先备份</h3>
    <p>只清理当前应用的数据，已导出的文件不受影响。iPhone 的 Safari 和主屏幕应用各存一份。</p>
    <p>备份不含导入的血糖仪读数，请另存原文件。</p>
    <van-button block type="primary" :disabled="local.busy" @click="$emit('backup')">去备份</van-button>
    <p class="warning"><strong>清理无法撤销。</strong>{{ warning }}</p>
    <section>
      <h3>只清记录</h3>
      <p>删除{{ history }}。保留{{ settings }}。</p>
      <van-button block :disabled="local.busy" @click="clear('records')">保留设置清记录</van-button>
    </section>
    <section>
      <h3>重新开始</h3>
      <p>清除全部记录，同时删除{{ settings }}和备份提醒信息。清空后回到首次设置。</p>
      <van-button block plain type="danger" :disabled="local.busy" @click="clear('all')">全部清空重来</van-button>
    </section>
  </div>
</template>

<style scoped>
.local-data { font-size: 17px; line-height: 1.55; }
h3 { margin: 0; font-size: 18px; }
p { margin: 6px 0 12px; color: var(--c-text-2); }
.warning { margin-top: 16px; color: var(--c-hypo-text); }
section { padding: 16px; margin-top: 16px; background: var(--c-card); border-radius: var(--radius); }
</style>
