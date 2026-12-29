<script setup lang="ts">
import { cleanDecimal } from '../ui/decimal'

/** 填小数的输入框：逗号、句号当作小数点 */
defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()
function onInput(e: Event) {
  const el = e.target as HTMLInputElement
  const v = cleanDecimal(el.value)
  if (el.value !== v) el.value = v
  emit('update:modelValue', v)
}
</script>

<template>
  <input type="text" inputmode="decimal" autocomplete="off" :value="modelValue" @input="onInput">
</template>
