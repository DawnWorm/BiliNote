import { useMemo } from 'react'
import { useModelStore } from '@/store/modelStore'
import { Card } from '@/components/ui/card.tsx'
import { Badge } from '@/components/ui/badge.tsx'
import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'
import { Loader2, RotateCcw, Trash2 } from 'lucide-react'
import LazyImage from '@/components/LazyImage.tsx'
import toast from 'react-hot-toast'
import {
  useTaskStore,
  type Batch,
  type BatchItem,
  type TaskStatus,
} from '@/store/taskStore'
import { generateNote } from '@/services/note.ts'

const baseURL = String(import.meta.env.VITE_API_BASE_URL || 'api').replace(/\/$/, '')

const RUNNING_STATUSES: TaskStatus[] = [
  'PENDING', 'RUNNING', 'PARSING', 'DOWNLOADING', 'TRANSCRIBING',
  'SUMMARIZING', 'FORMATTING', 'SAVING',
]

type ItemState = 'SUCCESS' | 'FAILED' | 'RUNNING' | 'SUBMITTING' | 'SUBMIT_FAILED' | 'DELETED'

const statusMeta: Record<ItemState, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  SUCCESS: { label: '已完成', variant: 'default' },
  FAILED: { label: '失败', variant: 'destructive' },
  RUNNING: { label: '进行中', variant: 'secondary' },
  SUBMITTING: { label: '待提交', variant: 'outline' },
  SUBMIT_FAILED: { label: '提交失败', variant: 'destructive' },
  DELETED: { label: '任务已删除', variant: 'outline' },
}

const BatchBoard = () => {
  const batches = useTaskStore(state => state.batches)
  const tasks = useTaskStore(state => state.tasks)
  const setCurrentTask = useTaskStore(state => state.setCurrentTask)
  const retryTask = useTaskStore(state => state.retryTask)
  const addPendingTask = useTaskStore(state => state.addPendingTask)
  const attachBatchTask = useTaskStore(state => state.attachBatchTask)
  const clearBatch = useTaskStore(state => state.clearBatch)
  const modelList = useModelStore(state => state.modelList)

  const taskMap = useMemo(() => new Map(tasks.map(t => [t.id, t])), [tasks])

  const stateOf = (item: BatchItem): ItemState => {
    if (item.submitError) return 'SUBMIT_FAILED'
    if (!item.taskId) return 'SUBMITTING'
    const task = taskMap.get(item.taskId)
    if (!task) return 'DELETED'
    if (task.status === 'SUCCESS') return 'SUCCESS'
    if (task.status === 'FAILED' || task.status === 'FAILD') return 'FAILED'
    if (RUNNING_STATUSES.includes(task.status)) return 'RUNNING'
    return 'RUNNING'
  }

  const retry = async (batch: Batch, item: BatchItem) => {
    const task = item.taskId ? taskMap.get(item.taskId) : undefined
    // provider_id 不在表单 schema 里，旧批次快照可能没存；按 model_name 兜底查一次，
    // 否则后端 VideoRequest 校验必填字段缺失会返回 422。
    const providerId =
      batch.config.provider_id ||
      modelList.find(m => m.model_name === batch.config.model_name)?.provider_id
    if (!providerId) {
      toast.error('无法确定模型提供者，请到首页重新加载模型后再重试')
      return
    }
    const payload: any = {
      ...batch.config,
      provider_id: providerId,
      video_url: item.url,
      platform: 'bilibili',
      task_id: '',
    }
    if (task && (task.status === 'FAILED' || task.status === 'FAILD')) {
      retryTask(task.id, { ...payload, task_id: task.id })
      toast('已重新提交该任务')
      return
    }
    // 提交失败 / 任务已删除：重新生成一条新任务
    try {
      const { task_id } = await generateNote(payload, true)
      addPendingTask(task_id, 'bilibili', payload, false)
      attachBatchTask(batch.id, item.key, task_id)
      toast.success('已重新提交')
    } catch (e: any) {
      toast.error(e?.msg || e?.message || '重新提交失败')
    }
  }

  if (batches.length === 0) {
    return (
      <div className="px-3 py-10 text-center text-sm text-neutral-400">
        暂无批量任务。切到「单条视频」旁的「批量」标签，输入一个 B 站视频链接即可开始。
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 px-2 py-2">
      {batches.map(batch => {
        const states = batch.items.map(stateOf)
        const success = states.filter(s => s === 'SUCCESS').length
        const failed = states.filter(s => s === 'FAILED' || s === 'SUBMIT_FAILED' || s === 'DELETED').length
        const running = states.filter(s => s === 'RUNNING' || s === 'SUBMITTING').length
        const total = batch.items.length
        const progress = total ? Math.round((success / total) * 100) : 0

        return (
          <Card key={batch.id} className="gap-2 p-3">
            <div className="flex flex-col gap-1">
              <div className="line-clamp-2 text-sm font-medium text-neutral-800" title={batch.source.title}>
                {batch.source.title || '批量任务'}
              </div>
              <div className="flex items-center justify-between text-xs text-neutral-500">
                <span>{batch.source.type === 'ugc_season' ? 'UGC 合集' : '分 P 列表'}</span>
                <span>{new Date(batch.createdAt).toLocaleString('zh-CN')}</span>
              </div>
              <div className="text-xs text-neutral-600">
                成功 {success} / {total} · 失败 {failed} · 进行中 {running}
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-100">
                <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${progress}%` }} />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              {batch.items.map((item, idx) => {
                const state = states[idx]
                const meta = statusMeta[state]
                const canOpen = state === 'SUCCESS' && !!item.taskId
                const canRetry = state === 'FAILED' || state === 'SUBMIT_FAILED' || state === 'DELETED'
                return (
                  <div
                    key={item.key}
                    className={cn(
                      'flex items-center gap-2 rounded-md p-1.5',
                      canOpen && 'cursor-pointer hover:bg-neutral-50',
                    )}
                    onClick={() => {
                      if (canOpen) setCurrentTask(item.taskId)
                    }}
                  >
                    <LazyImage
                      src={
                        item.cover
                          ? `${baseURL}/image_proxy?url=${encodeURIComponent(item.cover)}`
                          : '/placeholder.png'
                      }
                      alt="封面"
                    />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="line-clamp-1 text-sm text-neutral-800" title={item.title}>
                        {item.title}
                      </span>
                      <span className="text-xs text-neutral-400" title={item.submitError || undefined}>
                        {item.submitError || `${item.bvid}${item.page ? ` · P${item.page}` : ''}`}
                      </span>
                    </div>
                    <Badge variant={meta.variant}>{meta.label}</Badge>
                    {(state === 'RUNNING' || state === 'SUBMITTING') && (
                      <Loader2 className="h-3 w-3 animate-spin text-neutral-400" />
                    )}
                    {canRetry && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        title="重试"
                        onClick={e => {
                          e.stopPropagation()
                          retry(batch, item)
                        }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-xs text-neutral-400"
                onClick={() => clearBatch(batch.id)}
              >
                <Trash2 className="mr-1 h-3 w-3" />
                清空该批次记录
              </Button>
            </div>
          </Card>
        )
      })}
    </div>
  )
}

export default BatchBoard
