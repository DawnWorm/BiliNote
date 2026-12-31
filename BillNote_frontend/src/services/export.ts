import request from '@/utils/request'

export interface ExportJob {
  export_id: string
  status: 'PENDING' | 'RUNNING' | 'SUCCESS' | 'FAILED'
  total: number
  done: number
  missing_images: number
  screenshots: number
  file_url: string | null
  error_message: string | null
  created_at: string | null
  finished_at: string | null
}

/** 提交异步批量导出任务，立即返回 export_id。 */
export const createBatchExport = (
  taskIds: string[],
  includeScreenshots = true,
): Promise<ExportJob> =>
  request.post('/exports/batch', {
    task_ids: taskIds,
    include_screenshots: includeScreenshots,
  })

/** 查询异步导出进度。 */
export const getExportStatus = (exportId: string): Promise<ExportJob> =>
  request.get(`/exports/${exportId}`)

/** 导出历史列表（最近 50 条，倒序）。 */
export const listExports = (): Promise<ExportJob[]> => request.get('/exports')

/** 下载直链（避开 axios 超时，由浏览器直接接收 ZIP 文件流）。 */
export const getExportDownloadUrl = (exportId: string): string => {
  const base = String(import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '')
  return `${base}/exports/${exportId}/download`
}

/** 触发浏览器下载 ZIP，不离开当前页面。 */
export const triggerExportDownload = (exportId: string): void => {
  const anchor = document.createElement('a')
  anchor.href = getExportDownloadUrl(exportId)
  anchor.download = `bilinote_export_${exportId.slice(0, 8)}.zip`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}
