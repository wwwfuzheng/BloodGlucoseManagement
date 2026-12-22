<script setup lang="ts">
import { watch } from 'vue'
import { useRoute } from 'vue-router'
import { useLocalDataStore } from './stores/localData'
import { useReviewBadge } from './stores/reviewBadge'
import TabIcon from './components/ui/TabIcon.vue'

const route = useRoute()
const reviews = useReviewBadge()
const local = useLocalDataStore()

watch(() => route.path, path => {
  if (path !== '/review' && path !== '/setup') void reviews.loadDue()
}, { immediate: true })
</script>

<template>
  <router-view />
  <van-overlay :show="local.applying" :z-index="5000" class="app-busy">
    <div role="status">正在更新本机数据，请稍候…</div>
  </van-overlay>
  <van-tabbar v-if="route.path !== '/setup'" class="app-tabbar" route fixed placeholder>
    <van-tabbar-item to="/trial">
      <template #icon><TabIcon name="trial" /></template>
      试算
    </van-tabbar-item>
    <van-tabbar-item to="/curve">
      <template #icon><TabIcon name="curve" /></template>
      曲线
    </van-tabbar-item>
    <van-tabbar-item to="/records">
      <template #icon><TabIcon name="records" /></template>
      记录
    </van-tabbar-item>
    <van-tabbar-item to="/review" :badge="reviews.count || undefined">
      <template #icon><TabIcon name="review" /></template>
      复盘
    </van-tabbar-item>
    <van-tabbar-item to="/settings">
      <template #icon><TabIcon name="settings" /></template>
      设置
    </van-tabbar-item>
  </van-tabbar>
</template>

<style scoped>
.app-busy { display: grid; place-items: center; color: white; font-size: 18px; }
</style>
