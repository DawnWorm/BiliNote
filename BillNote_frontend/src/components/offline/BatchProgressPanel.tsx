import { Progress, Tag } from 'antd'
import { useBatchProgress } from '@/hooks/useBatchProgress'
import { formatDateTime, statusLabel } from '@/types/library'

interface BatchProgressPanelProps {
  batchId: string | null
}

/** 批次聚合进度 + 失败项原因。 */
const BatchProgressPanel = ({ batchId }: BatchProgressPanelProps) => {
  const { progress, loading, error } = useBatchProgress(batchId)

  if (!batchId) {
    return <div className="rounded-lg border border-dashed border-neutral-200 p-6 text-center text-sm text-neutral-400">提交后将在此显示批次进度</div>
  }

  if (!progress) {
    return <div className="rounded-lg border border-neutral-200 p-4 text-sm text-neutral-500">{loading ? '正在加载批次进度…' : error ?? '暂无进度'}</div>
  }

  const percent = progress.total === 0 ? 0 : Math.round(((progress.success + progress.failed) / progress.total) * 100)

  return (
    <div className="space-y-3 rounded-lg border border-neutral-200 p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-neutral-700">批次 {progress.batch_id.slice(0, 8)}</span>
        <span className="text-xs text-neutral-400">共 {progress.total} 项 · 成功 {progress.success} · 失败 {progress.failed} · 进行中 {progress.running}</span>
      </div>
      <Progress percent={percent} status={progress.failed > 0 && progress.running === 0 ? 'exception' : 'active'} />
      <ul className="max-h-64 space-y-2 overflow-auto">
        {progress.items.map(item => (
          <li key={item.task_id} className="flex items-start justify-between gap-3 rounded border border-neutral-100 px-2 py-1.5">
            <div className="min-w-0">
              <div className="truncate text-xs text-neutral-700">{item.title || item.task_id}</div>
              {item.error_message && <div className="mt-0.5 text-xs text-red-500">{item.error_message}</div>}
              <div className="text-[11px] text-neutral-400">{formatDateTime(item.created_at)}</div>
            </div>
            <Tag bordered={false} color={item.status === 'SUCCESS' ? 'green' : item.status === 'FAILED' ? 'red' : 'blue'}>
              {statusLabel(item.status)}
            </Tag>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default BatchProgressPanel
