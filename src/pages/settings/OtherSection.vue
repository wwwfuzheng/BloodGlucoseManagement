<script setup lang="ts">
import { useRouter } from 'vue-router'
import { showConfirmDialog, showDialog } from 'vant'
import { DISCLAIMER } from '../../copy'

const router = useRouter()
function showDisclaimer() { void showDialog({ title: '免责声明', message: DISCLAIMER, confirmButtonText: '知道了' }) }
async function rerunWizard() {
  try { await showConfirmDialog({ title: '重新运行设置向导', message: '会按新的习惯估算一版新系数，目标值、曲线、常吃主食等设置保持不变。继续吗？' }) } catch { return }
  await router.push('/setup')
}
</script>

<template>
  <div class="sec">
    <van-cell-group inset>
      <van-cell title="查看免责声明" is-link @click="showDisclaimer" />
      <van-cell title="重新运行设置向导" is-link @click="rerunWizard" />
    </van-cell-group>
  </div>
</template>
