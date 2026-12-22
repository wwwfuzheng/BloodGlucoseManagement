import { defineStore } from 'pinia'
import { ref } from 'vue'
import { useRepository } from '../data/repo'

/** 复盘页和底栏使用同一次读取。导入或清理后，之前发出的读取不能覆盖新角标。 */
export const useReviewBadge = defineStore('reviewBadge', () => {
  const count = ref<number | '!'>(0)
  let sequence = 0

  function setCount(value: number) {
    sequence++
    count.value = value
  }

  async function loadDue(now = Date.now()) {
    const request = ++sequence
    try {
      const due = await useRepository().listDueReviews(now)
      if (request === sequence) count.value = due.length
      return due
    } catch {
      if (request === sequence) count.value = '!'
      return undefined
    }
  }
  return { count, setCount, loadDue }
})
