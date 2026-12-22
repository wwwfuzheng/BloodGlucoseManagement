<script setup lang="ts">
import { ref } from 'vue'
import { pageGuides } from '../../ui/pageGuides'

defineProps<{ title: keyof typeof pageGuides }>()
const showHelp = ref(false)
</script>

<template>
  <header class="page-header">
    <h1>{{ title === '试算' ? '血糖试算' : title }}</h1>
    <button class="how-to" type="button" aria-haspopup="dialog" @click="showHelp = true">
      <van-icon name="question-o" aria-hidden="true" />怎么用
    </button>
    <slot />
  </header>
  <van-popup v-if="showHelp" v-model:show="showHelp" round position="bottom"
    :aria-label="title + '怎么用'" class="page-guide">
    <div class="guide-inner">
      <div class="guide-title">
        <h2>{{ title }}怎么用</h2>
        <button type="button" @click="showHelp = false">关闭</button>
      </div>
      <ol>
        <li v-for="[heading, detail] in pageGuides[title]" :key="heading">
          <h3>{{ heading }}</h3>
          <p>{{ detail }}</p>
        </li>
      </ol>
      <van-button block type="primary" @click="showHelp = false">知道了</van-button>
    </div>
  </van-popup>
</template>

<style scoped>
.page-header { display: flex; align-items: center; gap: 8px; min-height: 48px; margin-bottom: 14px; flex-wrap: wrap; }
.page-header h1 { margin: 0; font-size: 26px; line-height: 1.3; font-weight: 700; }
.how-to, .guide-title button {
  display: inline-flex; align-items: center; gap: 5px; background: transparent; border: 0;
  min-height: 44px; margin-left: auto; padding: 0 6px; font-size: 17px; font-weight: 600; color: var(--c-primary-text);
}
.how-to .van-icon { font-size: 21px; }
.page-guide { max-height: 85vh; max-height: 85dvh; }
.guide-inner { max-width: 600px; margin: auto; padding: 0 20px calc(20px + env(safe-area-inset-bottom)); }
.guide-title { display: flex; align-items: center; padding: 12px 0; position: sticky; top: 0; background: white; border-bottom: 1px solid var(--c-border); }
h2, h3 { margin: 0; font-size: 21px; }
h3 { font-size: 18px; }
ol { margin: 0; padding: 0; list-style: none; counter-reset: step; }
li { padding: 18px 0 0 40px; counter-increment: step; }
li::before { content: counter(step); float: left; margin-left: -40px; background: var(--c-primary-bg); color: var(--c-primary-text); font-weight: 700; width: 30px; line-height: 30px; text-align: center; border-radius: 50%; }
p { margin: 4px 0 0; color: var(--c-text-2); }
ol + .van-button { margin-top: 20px; }
</style>
