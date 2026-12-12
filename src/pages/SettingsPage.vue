<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import PageHeader from '../components/ui/PageHeader.vue'
import { INSULINS } from '../engine/insulins'
import { shortInsulinName } from '../ui/insulinLabel'
import { useProfileStore } from '../stores/profile'
import ParamsSection from './settings/ParamsSection.vue'
import TargetsSection from './settings/TargetsSection.vue'
import HabitsSection from './settings/HabitsSection.vue'
import FoodsSection from './settings/FoodsSection.vue'
import BackupSection from './settings/BackupSection.vue'
import AdvancedSection from './settings/AdvancedSection.vue'
import OtherSection from './settings/OtherSection.vue'

const store = useProfileStore()
/** 手风琴：一次只展开一组，'' 表示全部收起 */
const openName = ref('')
// 收起上面一组后，新展开的这组可能被挤出屏幕：等折叠动画结束再把它的标题滚进视野
watch(openName, name => {
  if (!name) return
  setTimeout(() => {
    const el = document.querySelector(`[data-group="${name}"]`)
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, 320)
})
/** 导入备份后换掉所有分组，让表单重新读取新数据 */
const rev = ref(0)

const paramsSummary = computed(() => store.params ? `1 单位抵 ${store.params.icr} 克碳水 · 降 ${store.params.isf}` : '')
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
    <van-collapse v-if="store.profile" v-model="openName" accordion class="groups">
      <van-collapse-item name="params" data-group="params" title="计算系数" :value="paramsSummary"><ParamsSection :key="rev" /></van-collapse-item>
      <van-collapse-item name="targets" data-group="targets" title="目标值" :value="targetsSummary"><TargetsSection :key="rev" /></van-collapse-item>
      <van-collapse-item name="habits" data-group="habits" title="用药与习惯" :value="habitsSummary"><HabitsSection :key="rev" /></van-collapse-item>
      <van-collapse-item name="foods" data-group="foods" title="食物" :value="foodsSummary"><FoodsSection :key="rev" /></van-collapse-item>
      <van-collapse-item name="backup" data-group="backup" title="复盘与备份" :value="backupSummary"><BackupSection :key="rev" @imported="rev++" /></van-collapse-item>
      <van-collapse-item name="advanced" data-group="advanced" title="高级：胰岛素曲线" value=""><AdvancedSection :key="rev" /></van-collapse-item>
      <van-collapse-item name="other" data-group="other" title="其他" value=""><OtherSection /></van-collapse-item>
    </van-collapse>
  </main>
</template>

<style scoped>
.groups { border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow-card); }
.groups :deep(.van-collapse-item__title) { min-height: 44px; align-items: center; }
.groups :deep(.van-collapse-item__title .van-cell__title) { flex: none; max-width: 45%; color: var(--c-text); font-weight: 600; }
.groups :deep(.van-collapse-item__title .van-cell__value) {
  flex: 1; min-width: 0; font-size: 14px; color: var(--c-text-2);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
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
