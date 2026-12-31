import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import HistoryFilterBar from '@/components/history/HistoryFilterBar'
import HistoryTable from '@/components/history/HistoryTable'
import { generateNote } from '@/services/note'
import {
  getTranscription,
  removeTranscription,
  retryTranscription,
} from '@/services/transcription'
import { useLibraryStore } from '@/store/useLibraryStore'
import { useTaskStore, type Task } from '@/store/taskStore'
import { buildTaskFromRecord, loadTaskFromBackend } from '@/utils/taskFromRecord'
import type { TranscriptionQuery, TranscriptionRecord } from '@/types/library'

/**
 * 转写历史区：分页查询 + 筛选 + 查看/重试/删除。
 *
 * 本轮（R-06 / 决策 D7）：「查看」**统一** `navigate('/?task_id=xxx')`——
 * 在线与离线（platform=local）记录走同一入口，均落到在线转写页预览；
 * 同时把 Task 置顶进 taskStore 作即时预览，Home 依据 URL 重建后，
 * 中间「生成历史」列表（RecentHistory）以同一 task_id 高亮，刷新保持。
 */
const HistoryPage = () => {
  const navigate = useNavigate()
  const transcriptions = useLibraryStore(state => state.transcriptions)
  const total = useLibraryStore(state => state.transcriptionTotal)
  const filters = useLibraryStore(state => state.filters.transcriptions)
  const loading = useLibraryStore(state => state.loading)
  const loadTranscriptions = useLibraryStore(state => state.loadTranscriptions)
  const setTranscriptionFilters = useLibraryStore(state => state.setTranscriptionFilters)
  const resetTranscriptionFilters = useLibraryStore(state => state.resetTranscriptionFilters)
  const refreshAll = useLibraryStore(state => state.refreshAll)

  useEffect(() => {
    void loadTranscriptions()
  }, [loadTranscriptions])

  const [openingId, setOpeningId] = useState<string | null>(null)

  /** 统一入口：置顶任务 + navigate('/?task_id=xxx')，刷新后据 URL 重建预览与高亮。 */
  const focusTask = (task: Task) => {
    useTaskStore.setState(state => ({
      tasks: [task, ...state.tasks.filter(item => item.id !== task.id)],
      currentTaskId: task.id,
    }))
    navigate(`/?task_id=${encodeURIComponent(task.id)}`)
  }

  const openRecord = async (record: TranscriptionRecord) => {
    if (openingId === record.task_id) return
    setOpeningId(record.task_id)
    try {
      // 详情接口带全部笔记版本（含 is_current）；/task_status 带转写原文。
      // 离线记录（platform=local）同样走该入口，由在线转写页统一预览。
      const task = await loadTaskFromBackend(record.task_id)
      focusTask(task)
      toast.success(`已定位到「${task.audioMeta.title}」的笔记`)
    } catch (error) {
      console.warn('[history] 详情加载失败，使用列表记录降级定位', error)
      focusTask(buildTaskFromRecord(record))
      toast.success(`已定位到「${record.title ?? record.video_id ?? record.task_id}」的笔记`)
    } finally {
      setOpeningId(null)
    }
  }

  const handleRetry = async (record: TranscriptionRecord) => {
    try {
      await retryTranscription(record.task_id)
      const detail = await getTranscription(record.task_id)
      const config = detail.config_snapshot ?? {}
      const modelName = typeof config.model_name === 'string' ? config.model_name : ''
      const providerId = typeof config.provider_id === 'string' ? config.provider_id : ''
      const videoUrl = typeof config.video_url === 'string' ? config.video_url : detail.video_url ?? ''
      if (!modelName || !providerId || !videoUrl) {
        toast.error('该记录缺少生成配置，请在在线转写区手动重试')
        return
      }
      const payload = {
        video_url: videoUrl,
        platform: detail.platform,
        quality: typeof config.quality === 'string' ? config.quality : 'medium',
        model_name: modelName,
        provider_id: providerId,
        task_id: record.task_id,
        format: Array.isArray(config.format) ? config.format.map(String) : [],
        style: typeof config.style === 'string' ? config.style : 'minimal',
      }
      await generateNote(payload)
      useTaskStore.getState().addPendingTask(record.task_id, detail.platform, payload)
      toast.success('任务已重新提交')
      void loadTranscriptions()
    } catch (error) {
      const reason = (error as { data?: { reason?: string } } | null)?.data?.reason
      if (reason === 'transcriber_model_not_ready') {
        toast.error('转写模型未就绪，请先到「设置 → 音频转写配置」下载模型')
      }
      console.warn('[history] 重试失败', error)
    }
  }

  const handleDelete = async (record: TranscriptionRecord) => {
    try {
      await removeTranscription(record.task_id)
      toast.success('记录已删除')
      await refreshAll()
    } catch (error) {
      console.warn('[history] 删除失败', error)
    }
  }

  const handleSubmit = (patch: Partial<TranscriptionQuery>) => {
    setTranscriptionFilters(patch)
    void loadTranscriptions(patch)
  }

  const handleReset = () => {
    resetTranscriptionFilters()
    void loadTranscriptions({ page: 1, page_size: 20, sort: '-created_at' })
  }

  return (
    <div className="h-full overflow-auto bg-neutral-50 p-6">
      <div className="mx-auto max-w-7xl space-y-4">
        <div>
          <p className="page-kicker">HISTORY · 记录</p>
          <h1 className="page-title mt-2">转写历史</h1>
          <p className="mt-2 text-xs text-muted-foreground">数据来自后端 SQLite，支持筛选、重试与删除。</p>
        </div>
        <HistoryFilterBar filters={filters} onSubmit={handleSubmit} onReset={handleReset} />
        <div className="rounded-lg border border-neutral-200 bg-white p-2">
          <HistoryTable
            records={transcriptions}
            total={total}
            page={filters.page ?? 1}
            pageSize={filters.page_size ?? 20}
            loading={loading}
            onPageChange={(page, pageSize) => {
              setTranscriptionFilters({ page, page_size: pageSize })
              void loadTranscriptions({ page, page_size: pageSize })
            }}
            onView={record => { void openRecord(record) }}
            onRetry={record => { void handleRetry(record) }}
            onDelete={record => { void handleDelete(record) }}
          />
        </div>
      </div>
    </div>
  )
}

export default HistoryPage
