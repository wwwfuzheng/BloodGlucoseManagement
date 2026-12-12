<script setup lang="ts">
defineProps<{ name: 'trial' | 'curve' | 'records' | 'review' | 'settings' }>()
</script>

<template>
  <svg class="tab-icon" width="24" height="24" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <template v-if="name === 'trial'">
      <path d="M12 3c3.4 4.2 6 7 6 10.2a6 6 0 0 1-12 0C6 10 8.6 7.2 12 3z" />
      <path d="M8.8 15.2l2-1.8 1.6 1.2 2.2-2.4" />
    </template>
    <template v-else-if="name === 'curve'">
      <path d="M3 20h18" />
      <path d="M4 16l4.5-5 4 3 7.5-8" />
    </template>
    <template v-else-if="name === 'records'">
      <rect x="5" y="3.5" width="14" height="17" rx="2.5" />
      <path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4" />
    </template>
    <template v-else-if="name === 'review'">
      <path d="M4 20h16" />
      <path d="M6 20v-5M12 20v-8M18 20v-11" />
      <path d="M5 8l2.2 2.2L11 6" />
    </template>
    <template v-else>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" />
      <circle cx="12" cy="12" r="6.6" />
    </template>
  </svg>
</template>
