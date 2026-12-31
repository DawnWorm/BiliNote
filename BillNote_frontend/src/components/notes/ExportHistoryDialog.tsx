import { useCallback, useEffect, useState } from 'react'
import { Button, Empty, Modal, Spin, Tag, Tooltip } from 'antd'
import { AlertCircle, CheckCircle2, Download, History, Loader2, RefreshCw } from 'lucide-react'
import { listExports, triggerExportDownload, type ExportJob } from '@/services/export'
import { formatDateTime } from '@/types/library'

interface ExportHistoryDialogProps {
  open: boolean
  onCancel: () => void
}

const statusMeta = {
  SUCCESS: { label: '已完成', color: 'success' as const },
  RUNNING: { label: '打包中', color: 'processing' as const },
  PENDING: { label: '排队中', color: 'processing' as const },
  FAILED: { label: '失败', color: 'error' as const },
}

/** 导出历史：保留最近 50 次导出任务，可逐条下载 ZIP，不相互覆盖。 */
const ExportHistoryDialog = ({ open, onCancel }: ExportHistoryDialogProps) => {
  const [items, setItems] = useState<ExportJob[]>([])
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setItems(await listExports())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  return (
    <Modal
      title={
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-primary" />
          <span>导出历史</span>
        </div>
      }
      open={open}
      onCancel={onCancel}
      footer={<Button onClick={onCancel}>关闭</Button>}
      width={560}
    >
      <div className="space-y-3 pt-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            最近 50 次批量导出；ZIP 产物在服务端保留 24 小时
          </p>
          <Button
            type="text"
            size="small"
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            loading={loading}
            onClick={() => void load()}
          >
            刷新
          </Button>
        </div>

        {loading && items.length === 0 ? (
          <div className="flex justify-center py-10">
            <Spin />
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-lg border border-dashed py-10">
            <Empty
              description={
                <span className="text-sm text-muted-foreground">
                  暂无导出记录，勾选笔记后即可批量导出
                </span>
              }
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          </div>
        ) : (
          <div className="max-h-[420px] space-y-2 overflow-auto pr-1">
            {items.map(item => {
              const meta = statusMeta[item.status] ?? statusMeta.PENDING
              return (
                <div
                  key={item.export_id}
                  className="flex items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {item.status === 'SUCCESS' ? (
                      <CheckCircle2 className="h-5 w-5 shrink-0 text-success" />
                    ) : item.status === 'FAILED' ? (
                      <AlertCircle className="h-5 w-5 shrink-0 text-danger" />
                    ) : (
                      <Loader2 className="h-5 w-5 shrink-0 animate-spin text-primary" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">导出 #{item.export_id.slice(0, 8)}</span>
                        <Tag bordered={false} color={meta.color} className="m-0 px-1.5 text-[11px]">
                          {meta.label}
                        </Tag>
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {formatDateTime(item.created_at)} · {item.total} 篇笔记 · {item.screenshots} 张截图
                        {item.missing_images > 0 && (
                          <span className="text-warning"> · 缺失 {item.missing_images} 张截图</span>
                        )}
                      </div>
                      {item.status === 'FAILED' && item.error_message && (
                        <div className="mt-0.5 truncate text-xs text-danger" title={item.error_message}>
                          {item.error_message}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0">
                    {item.status === 'SUCCESS' && item.file_url ? (
                      <Tooltip title={`下载导出 #${item.export_id.slice(0, 8)}`}>
                        <Button
                          type="primary"
                          size="small"
                          icon={<Download className="h-3.5 w-3.5" />}
                          onClick={() => triggerExportDownload(item.export_id)}
                        >
                          下载 ZIP
                        </Button>
                      </Tooltip>
                    ) : item.status === 'FAILED' ? (
                      <span className="text-xs text-muted-foreground">可重新提交</span>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {item.done} / {item.total}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Modal>
  )
}

export default ExportHistoryDialog
