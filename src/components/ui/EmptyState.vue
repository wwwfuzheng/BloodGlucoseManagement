<script setup lang="ts">
defineProps<{ title: string; desc?: string }>()
</script>

<template>
  <div class="empty-state">
    <svg class="empty-icon" width="54" height="54" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3.5c3.2 4 5.5 6.6 5.5 9.8a5.5 5.5 0 0 1-11 0c0-3.2 2.3-5.8 5.5-9.8z" />
      <path d="M9.5 14.5c.3 1.3 1.2 2.2 2.5 2.5" />
    </svg>
    <div class="empty-title">{{ title }}</div>
    <div v-if="desc" class="empty-desc">{{ desc }}</div>
  </div>
</template>

<style scoped>
.empty-state { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 28px 14px; color: var(--c-primary); }
.empty-title { margin-top: 8px; font-size: 18px; font-weight: 600; color: var(--c-text); }
.empty-desc { margin-top: 8px; text-wrap: pretty; font-size: 16px; line-height: 1.5; color: var(--c-text-2); }
</style>
