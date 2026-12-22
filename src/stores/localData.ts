import { defineStore } from 'pinia'
import { BackupError, importBackup, type BackupFile } from '../data/backup'
import { useRepository, type ClearScope } from '../data/repo'
import { useCalibrateStore } from './calibrate'
import { useCgmStore } from './cgm'
import { useProfileStore } from './profile'
import { useRecordsStore } from './records'
import { useReviewBadge } from './reviewBadge'
import { useTrialStore } from './trial'

/** 备份和清理共用忙碌状态，避免在不同设置分组同时操作。 */
export const useLocalDataStore = defineStore('localData', {
  state: () => ({ busy: false, applying: false, reloadFailed: false }),
  actions: {
    resetHistory() {
      useTrialStore().$reset()
      useCalibrateStore().$reset()
      useRecordsStore().$reset()
      useReviewBadge().setCount(0)
    },
    async clear(scope: ClearScope) {
      this.applying = true
      try {
        await useRepository().clearLocalData(scope)
        this.reloadFailed = false
        this.resetHistory()
        useCgmStore().$reset()
        const profile = useProfileStore()
        if (scope === 'all') profile.$reset()
        else if (profile.profile) delete profile.profile.candidate
      } finally {
        this.applying = false
      }
    },
    /** 确认后到新数据就绪前禁止切页，避免试算在旧设置上初始化。 */
    async restore(file: BackupFile, mode: 'initial' | 'replace' | 'merge') {
      this.applying = true
      this.reloadFailed = false
      try {
        const repo = useRepository()
        if (mode === 'initial') {
          await repo.transaction(async () => {
            if (await repo.getProfile()) throw new BackupError('本机已有设置，请重新打开应用，去设置里导入。')
            await importBackup(repo, file, 'merge')
          })
        } else {
          await importBackup(repo, file, mode)
        }
        await this.reloadAfterImport()
      } finally {
        this.applying = false
      }
    },
    async reloadAfterImport() {
      // 备份不含血糖仪读数，导入不会修改这些读数。
      const profile = useProfileStore()
      profile.$reset()
      this.resetHistory()
      this.reloadFailed = false
      const now = Date.now()
      try {
        // 最后加载个人设置，确保历史刷新成功后路由才可使用新设置。
        await Promise.all([useRecordsStore().loadRecent(now), useReviewBadge().loadDue(now)])
        await profile.load()
      } catch (error) {
        // load 中途失败时，部分配置可能已写到内存。
        profile.$reset()
        this.reloadFailed = true
        throw error
      }
    },
  },
})
