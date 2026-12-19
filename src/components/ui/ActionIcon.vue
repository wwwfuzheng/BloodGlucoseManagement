<script setup lang="ts">
// 小线条图标：修改（铅笔）、删除（垃圾桶）用在记录页每一行右边，加号用在选食物的「加入」上。画法和 TabIcon 一样
defineProps<{ name: 'edit' | 'delete' | 'add' }>()
</script>

<template>
  <svg class="action-icon" width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <template v-if="name === 'edit'">
      <path d="M15.5 4.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4L15.5 4.5z" />
      <path d="M13.5 6.5l3 3" />
    </template>
    <template v-else-if="name === 'add'">
      <path d="M12 5v14M5 12h14" />
    </template>
    <template v-else>
      <path d="M4 7h16" />
      <path d="M9.5 7V4.8a.8.8 0 0 1 .8-.8h3.4a.8.8 0 0 1 .8.8V7" />
      <path d="M6.5 7l.8 12a1.6 1.6 0 0 0 1.6 1.5h6.2a1.6 1.6 0 0 0 1.6-1.5l.8-12" />
      <path d="M10 11v5.5M14 11v5.5" />
    </template>
  </svg>
</template>
