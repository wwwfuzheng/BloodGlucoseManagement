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
  <van-tabbar v-if="route.path !== '/setup'" route fixed placeholder>
    <van-tabbar-item to="/trial">
      <template #icon="{ active }"><TabIcon name="trial" :active="active" /></template>
      试算
    </van-tabbar-item>
    <van-tabbar-item to="/records">
      <template #icon="{ active }"><TabIcon name="records" :active="active" /></template>
      记录
    </van-tabbar-item>
    <van-tabbar-item to="/review" :badge="dueReviews || undefined">
      <template #icon="{ active }"><TabIcon name="review" :active="active" /></template>
      复盘
    </van-tabbar-item>
    <van-tabbar-item to="/settings">
      <template #icon="{ active }"><TabIcon name="settings" :active="active" /></template>
      设置
    </van-tabbar-item>
  </van-tabbar>
</template>
