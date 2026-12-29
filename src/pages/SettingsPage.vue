<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showFailToast } from 'vant'
import PageHeader from '../components/ui/PageHeader.vue'
import { INSULINS } from '../engine/insulins'
import { shortInsulinName } from '../ui/insulinLabel'
import { dawnParts } from '../ui/paramText'
import { useProfileStore } from '../stores/profile'
import { useLocalDataStore } from '../stores/localData'
import ParamsSection from './settings/ParamsSection.vue'
import TargetsSection from './settings/TargetsSection.vue'
import HabitsSection from './settings/HabitsSection.vue'
import FoodsSection from './settings/FoodsSection.vue'
import BackupSection from './settings/BackupSection.vue'
import LocalDataSection from './settings/LocalDataSection.vue'
import AdvancedSection from './settings/AdvancedSection.vue'
import OtherSection from './settings/OtherSection.vue'

const store = useProfileStore()
const local = useLocalDataStore()
const router = useRouter()
/** 手风琴：一次只展开一组，'' 表示全部收起 */
const openName = ref(useRoute()?.query.section === 'params' ? 'params' : '')
// 收起上面一组后，新展开的这组可能被挤出屏幕：等折叠动画结束再把它的标题滚进视野
watch(openName, name => {
  if (!name) return
  setTimeout(() => {
    const el = document.querySelector(`[data-group="${name}"]`)
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, 320)
})
async function retryRead() {
  if (local.busy) return
  local.busy = true
  try {
    await local.reloadAfterImport()
    if (!store.isSetup) await router.replace('/setup')
  } catch {
    showFailToast('暂时无法读取，请稍后重试')
  } finally {
    local.busy = false
  }
}

const paramsSummary = computed(() => {
  const p = store.params
  if (!p) return ''
  const breakfast = p.icrBreakfast === undefined ? ' ' : `（早餐 ${p.icrBreakfast}）`
  const dawn = p.dawn ? `· 早上会升约 ${dawnParts(p.dawn.points).total} ` : ''
  return `1 单位抵 ${p.icr} 克碳水${breakfast}${dawn}· 降 ${p.isf}`
})
const targetsSummary = computed(() => {
  const t = store.profile?.targets
  return t ? `目标 ${t.target.toFixed(1)} · 安全下限 ${t.safeLow.toFixed(1)}` : ''
})
const habitsSummary = computed(() => {
  const p = store.profile
  if (!p) return ''
  const b = p.basalHabit
  return `${shortInsulinName(INSULINS[p.bolusInsulinId])} + ${shortInsulinName(INSULINS[b.insulinId])} ${b.times.join('、')} × ${b.unitsPerDose}`
})
const foodsSummary = computed(() => {
  const ids = store.profile?.stapleFoodIds ?? []
  const names = ids.map(id => store.allFoods.find(f => f.id === id)?.name).filter((n): n is string => !!n)
  return names.length ? `常吃：${names.join('、')}` : '常吃：未选'
})
const backupSummary = computed(() => {
  const p = store.profile
  return p ? `复盘 ${p.reviewDelayMin / 60} 小时后 · 每 ${p.backupIntervalDays} 天提醒备份` : ''
})
</script>

<template>
  <main class="page settings">
    <PageHeader title="设置" />
    <section v-if="!store.loaded && local.reloadFailed" class="card" role="alert">
      <h2 class="section-title">备份已导入，读取失败</h2>
      <p>暂时无法显示设置。请重新读取本机数据，无需再次导入备份。</p>
      <van-button block type="primary" :disabled="local.busy" @click="retryRead">重新读取</van-button>
    </section>
    <p v-else-if="!store.loaded && local.busy" role="status">正在读取本机数据…</p>
    <van-collapse v-else-if="store.loaded && store.profile" v-model="openName" accordion class="groups">
      <van-collapse-item name="params" data-group="params" title="计算系数" :value="paramsSummary"><ParamsSection /></van-collapse-item>
      <van-collapse-item name="targets" data-group="targets" title="目标值" :value="targetsSummary"><TargetsSection /></van-collapse-item>
      <van-collapse-item name="habits" data-group="habits" title="用药与习惯" :value="habitsSummary"><HabitsSection /></van-collapse-item>
      <van-collapse-item name="foods" data-group="foods" title="食物" :value="foodsSummary"><FoodsSection /></van-collapse-item>
      <van-collapse-item name="backup" data-group="backup" title="复盘与备份" :value="backupSummary"><BackupSection /></van-collapse-item>
      <van-collapse-item name="data" data-group="data" title="本机数据管理" value="清除记录或全部清空">
        <LocalDataSection @backup="openName = 'backup'" />
      </van-collapse-item>
      <van-collapse-item name="advanced" data-group="advanced" title="高级：胰岛素曲线" value=""><AdvancedSection /></van-collapse-item>
      <van-collapse-item name="other" data-group="other" title="其他" value=""><OtherSection /></van-collapse-item>
    </van-collapse>
  </main>
</template>

<style scoped>
.groups { border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow-card); }
.groups :deep(.van-collapse-item__title) {
  display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 8px; align-items: center;
  min-height: 56px; padding-block: 14px;
}
.groups :deep(.van-collapse-item__title .van-cell__title) { color: var(--c-text); font-size: 18px; font-weight: 600; }
.groups :deep(.van-collapse-item__title .van-cell__right-icon) { grid-column: 2; grid-row: 1 / span 2; }
.groups :deep(.van-collapse-item__title .van-cell__value) {
  grid-column: 1; text-align: left; font-size: 16px; color: var(--c-text-2);
  white-space: normal; overflow-wrap: anywhere;
}
/* 展开的标题栏：浅主色底 + 主色标题，和下面的内容区分开 */
.groups :deep(.van-collapse-item__title--expanded) { background: var(--c-primary-bg); }
.groups :deep(.van-collapse-item__title--expanded .van-cell__title) { color: var(--c-primary-text); }
.groups :deep(.van-collapse-item__title--expanded .van-cell__value) { color: var(--c-primary-text); }
/* 内容区：页面底色，里面的白色表单分组像卡片一样浮在上面 */
.groups :deep(.van-collapse-item__content) {
  padding: 12px 16px 16px; background: var(--c-bg); color: var(--c-text);
  border-top: 1px solid var(--c-border);
  --van-cell-group-inset-padding: 0; /* 内部白色表单与段落左右对齐，不再二次缩进 */
}
</style>
