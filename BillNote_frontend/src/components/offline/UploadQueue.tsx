import { Button, Popconfirm, Progress, Tag } from 'antd'
import { RotateCw, Trash2 } from 'lucide-react'

export interface UploadItem {
  key: string
  file: File
  name: string
  size: number
  status: 'pending' | 'uploading' | 'uploaded' | 'failed'
  progress: number
  error: string | null
  url: string | null
  path: string | null
}

interface UploadQueueProps {
  items: UploadItem[]
  onRemove: (key: string) => void
  onRetryItem: (item: UploadItem) => void
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const statusColor: Record<UploadItem['status'], string> = {
  pending: 'default',
  uploading: 'processing',
  uploaded: 'success',
  failed: 'error',
}

const statusText: Record<UploadItem['status'], string> = {
  pending: '待上传',
  uploading: '上传中',
  uploaded: '已上传',
  failed: '失败',
}

/** 逐文件上传队列：名称 / 大小 / 状态 / 进度条 / 失败原因。 */
const UploadQueue = ({ items, onRemove, onRetryItem }: UploadQueueProps) => {
  if (items.length === 0) {
    return <div className="rounded-lg border border-dashed border-neutral-200 p-6 text-center text-sm text-neutral-400">尚未选择本地文件</div>
  }

  return (
    <ul className="divide-y divide-neutral-100 rounded-lg border border-neutral-200">
      {items.map(item => (
        <li key={item.key} className="flex items-center gap-3 px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm text-neutral-800" title={item.name}>{item.name}</span>
              <Tag bordered={false} color={statusColor[item.status]}>{statusText[item.status]}</Tag>
              <span className="shrink-0 text-xs text-neutral-400">{formatSize(item.size)}</span>
            </div>
            {(item.status === 'uploading' || item.status === 'uploaded') && (
              <Progress percent={item.progress} size="small" showInfo={false} className="mb-0 mt-1" />
            )}
            {item.error && <div className="mt-1 text-xs text-red-500">{item.error}</div>}
          </div>
          {item.status === 'failed' && (
            <Button type="text" size="small" icon={<RotateCw className="h-3 w-3" />} onClick={() => onRetryItem(item)} />
          )}
          {/* R-07 #6：单条删除补二次确认，取消不执行 */}
          <Popconfirm
            title="从队列移除该文件？"
            description="仅移出上传队列，不影响后端已提交的任务。"
            okText="移除"
            okButtonProps={{ danger: true }}
            onConfirm={() => onRemove(item.key)}
          >
            <Button type="text" size="small" danger icon={<Trash2 className="h-3 w-3" />} />
          </Popconfirm>
        </li>
      ))}
    </ul>
  )
}

export default UploadQueue
