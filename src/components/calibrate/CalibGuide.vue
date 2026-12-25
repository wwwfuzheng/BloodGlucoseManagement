<script setup lang="ts">
import type { CalibGuideText } from '../../ui/calibrate'

defineProps<{ guide: CalibGuideText }>()
</script>

<template>
  <div class="guide">
    <ol><li v-for="g in guide.steps" :key="g">{{ g }}</li></ol>
    <p><strong>怎么算结果</strong>{{ guide.result }}</p>
    <div class="stop"><strong>什么时候停</strong><p v-for="s in guide.stop" :key="s">{{ s }}</p></div>
  </div>
</template>

<style scoped>
.guide { margin-top: 10px; font-size: 17px; }
ol { margin: 0; padding-left: 24px; list-style: decimal; }
li { margin: 8px 0; }
li::marker { color: var(--c-primary-text); font-weight: 600; }
p { margin: 10px 0 0; }
strong { display: block; font-weight: 600; }
.stop p { margin-top: 4px; }
.stop { margin-top: 10px; padding: 10px 12px; border-radius: 10px; background: var(--c-high-bg); color: var(--c-high-text); }
</style>
