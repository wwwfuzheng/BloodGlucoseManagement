<script setup lang="ts">
import { useRoute } from 'vue-router'
const route = useRoute()
</script>

<template>
  <main class="page">
    <h1>{{ route.meta.title }}</h1>
    <p>即将推出</p>
  </main>
</template>
