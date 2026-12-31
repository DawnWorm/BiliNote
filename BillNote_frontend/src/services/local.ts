import type { AxiosProgressEvent } from 'axios'
import request from '@/utils/request'
import type {
  BatchProgress,
  LocalFileRef,
  LocalGenerateConfig,
  LocalGenerateResult,
} from '@/types/library'

/** 单个本地文件上传，onProgress 用于展示逐文件进度。 */
export const uploadLocalFile = (
  file: File,
  onProgress?: (percent: number) => void,
): Promise<LocalFileRef> => {
  const formData = new FormData()
  formData.append('file', file)
  return request.post('/local/upload', formData, {
    timeout: 120000,
    onUploadProgress: (event: AxiosProgressEvent) => {
      if (!onProgress || !event.total) return
      onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)))
    },
  })
}

export const generateLocal = (
  files: LocalFileRef[],
  config: LocalGenerateConfig,
  batchId?: string,
): Promise<LocalGenerateResult> => request.post('/local/generate', { files, config, batch_id: batchId })

export const getBatch = (batchId: string): Promise<BatchProgress> =>
  request.get(`/local/batches/${encodeURIComponent(batchId)}`)
