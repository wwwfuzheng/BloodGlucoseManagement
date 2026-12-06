<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useRepository } from './data/repo'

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
    <van-tabbar-item to="/trial" icon="calculator-o">试算</van-tabbar-item>
    <van-tabbar-item to="/records" icon="notes-o">记录</van-tabbar-item>
    <van-tabbar-item to="/review" icon="chart-trending-o" :badge="dueReviews || undefined">复盘</van-tabbar-item>
    <van-tabbar-item to="/settings" icon="setting-o">设置</van-tabbar-item>
  </van-tabbar>
</template>
