<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useRepository } from './data/repo'
import TabIcon from './components/ui/TabIcon.vue'

const route = useRoute()
const dueReviews = ref(0)

watch(() => route.path, async () => {
  try {
    dueReviews.value = (await useRepository().listDueReviews(Date.now())).length
  } catch {
    dueReviews.value = 0
  }
}, { immediate: true })
</script>

<template>
  <router-view />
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
    <van-tabbar-item to="/review" :badge="dueReviews || undefined">
      <template #icon><TabIcon name="review" /></template>
      复盘
    </van-tabbar-item>
    <van-tabbar-item to="/settings">
      <template #icon><TabIcon name="settings" /></template>
      设置
    </van-tabbar-item>
  </van-tabbar>
</template>
