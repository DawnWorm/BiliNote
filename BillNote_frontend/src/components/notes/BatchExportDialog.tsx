import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Modal, Progress, Tag } from 'antd'
import { CheckCircle2, Download, FileArchive, History, Play, RotateCw } from 'lucide-react'
import {
  createBatchExport,
  getExportStatus,
  triggerExportDownload,
  type ExportJob,
} from '@/services/export'

interface BatchExportDialogProps {
  open: boolean
  selectedTaskIds: string[]
  /** 外部保留的最近任务：关闭弹窗后重开可恢复轮询或再次下载 */
  initialJob?: ExportJob | null
  onCancel: () => void
  onJobChange?: (job: ExportJob | null) => void
  onOpenHistory?: () => void
}

/** 异步批量导出弹窗：创建任务 → 轮询进度 → 明确的结果与下载入口。 */
const BatchExportDialog = ({
  open,
  selectedTaskIds,
  initialJob,
  onCancel,
  onJobChange,
  onOpenHistory,
}: BatchExportDialogProps) => {
  const [includeScreenshots, setIncludeScreenshots] = useState(true)
  const [job, setJob] = useState<ExportJob | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const pollRef = useRef<number | null>(null)

  const stopPoll = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current)
      pollRef.current = null
    }
  }

  const initialJobRef = useRef(initialJob)
  initialJobRef.current = initialJob
  const onJobChangeRef = useRef(onJobChange)
  onJobChangeRef.current = onJobChange

  const updateJob = useCallback((next: ExportJob | null) => {
    setJob(next)
    onJobChangeRef.current?.(next)
  }, [])

  useEffect(() => {
    if (open) {
      setJob(initialJobRef.current ?? null)
    } else {
      stopPoll()
      setSubmitting(false)
    }
    return stopPoll
  }, [open])

  const exportId = job?.export_id
  const jobStatus = job?.status
  useEffect(() => {
    stopPoll()
    if (!exportId || (jobStatus !== 'PENDING' && jobStatus !== 'RUNNING')) return
    pollRef.current = window.setInterval(() => {
      void getExportStatus(exportId)
        .then(next => updateJob(next))
        .catch(() => {
          // 单次轮询失败不终止任务，下个周期继续
        })
    }, 1200)
    return stopPoll
  }, [exportId, jobStatus, updateJob])

  const startExport = async () => {
    if (selectedTaskIds.length === 0) return
    setSubmitting(true)
    try {
      const created = await createBatchExport(selectedTaskIds, includeScreenshots)
      updateJob(created)
    } finally {
      setSubmitting(false)
    }
  }

  const percent = job && job.total > 0 ? Math.round((job.done / job.total) * 100) : 0
  const running = job?.status === 'PENDING' || job?.status === 'RUNNING'
  const stats = [
    { label: '笔记', value: job?.total ?? 0, warning: false },
    { label: '已打包截图', value: job?.screenshots ?? 0, warning: false },
    { label: '缺失截图', value: job?.missing_images ?? 0, warning: (job?.missing_images ?? 0) > 0 },
  ]

  return (
    <Modal
      title={
        <div className="flex items-center gap-2">
          <FileArchive className="h-4 w-4 text-primary" />
          <span>批量导出笔记</span>
        </div>
      }
      open={open}
      onCancel={onCancel}
      footer={null}
      width={480}
    >
      <div className="space-y-4 pt-2">
        <p className="text-sm text-muted-foreground">
          已选 <span className="font-medium text-foreground">{selectedTaskIds.length}</span> 篇笔记，
          每篇导出为独立 Markdown 并打包为 ZIP。
        </p>

        {!job && (
          <div className="space-y-4 rounded-lg border bg-card p-4">
            <Checkbox
              checked={includeScreenshots}
              onChange={event => setIncludeScreenshots(event.target.checked)}
            >
              <span className="text-sm">包含原片截图（如有）</span>
            </Checkbox>
            <p className="pl-6 text-xs leading-relaxed text-muted-foreground">
              截图会打包至 images/ 目录并以相对路径引用，解压后可离线查看。
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button onClick={onCancel}>取消</Button>
              <Button
                type="primary"
                loading={submitting}
                disabled={selectedTaskIds.length === 0}
                icon={<Play className="h-4 w-4" />}
                onClick={() => void startExport()}
              >
                开始导出
              </Button>
            </div>
          </div>
        )}

        {running && (
          <div className="space-y-3 rounded-lg border bg-card p-4">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium">正在打包笔记…</span>
              <span className="text-xs text-muted-foreground">
                {job?.done} / {job?.total} 篇
              </span>
            </div>
            <Progress percent={percent} status="active" showInfo={false} />
            <p className="text-xs leading-relaxed text-muted-foreground">
              后台异步执行，无超时限制。可关闭弹窗，完成后从工具栏「下载上次导出」获取。
            </p>
          </div>
        )}

        {job?.status === 'SUCCESS' && (
          <div className="space-y-4 rounded-lg border bg-card p-4">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-light text-success">
                <CheckCircle2 className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="text-base font-medium">导出完成</div>
                <div className="text-xs text-muted-foreground">ZIP 已生成，可下载保存到本地</div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-md border bg-muted/40 px-3 py-2.5">
              {stats.map(item => (
                <div key={item.label} className="text-center">
                  <div className="flex items-center justify-center gap-1">
                    <span className="text-lg font-medium">{item.value}</span>
                    {item.warning && <Tag color="warning" bordered={false} className="m-0 px-1 text-[10px]">需留意</Tag>}
                  </div>
                  <div className="text-xs text-muted-foreground">{item.label}</div>
                </div>
              ))}
            </div>

            {job.missing_images > 0 && (
              <Alert
                type="warning"
                showIcon
                className="py-2"
                message={`有 ${job.missing_images} 张截图文件缺失`}
                description="其余截图已正常打包；缺失明细见包内 export_report.json。"
              />
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              {onOpenHistory && (
                <Button icon={<History className="h-4 w-4" />} onClick={onOpenHistory}>
                  导出历史
                </Button>
              )}
              <Button onClick={onCancel}>关闭</Button>
              <Button
                type="primary"
                icon={<Download className="h-4 w-4" />}
                onClick={() => job?.file_url && triggerExportDownload(job.export_id)}
              >
                下载 ZIP
              </Button>
            </div>
          </div>
        )}

        {job?.status === 'FAILED' && (
          <div className="space-y-4 rounded-lg border bg-card p-4">
            <Alert
              type="error"
              showIcon
              message="导出失败"
              description={job.error_message || '未知错误，请重试'}
            />
            <div className="flex justify-end gap-2">
              <Button onClick={onCancel}>关闭</Button>
              <Button type="primary" icon={<RotateCw className="h-4 w-4" />} onClick={() => void startExport()}>
                重新提交
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

export default BatchExportDialog
