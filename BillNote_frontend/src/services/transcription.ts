import request from '@/utils/request'
import type {
  PageResult,
  TranscriptionQuery,
  TranscriptionRecord,
} from '@/types/library'

function toSearchParams(query: TranscriptionQuery = {}): URLSearchParams {
  const params = new URLSearchParams()
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return
    params.set(key, String(value))
  })
  return params
}

/** 转写记录分页列表。拦截器已解包，直接返回 data。 */
export const listTranscriptions = (query: TranscriptionQuery = {}): Promise<PageResult<TranscriptionRecord>> =>
  request.get('/transcriptions', { params: toSearchParams(query) })

/** 记录详情（自带 notes 全部版本）。 */
export const getTranscription = (taskId: string): Promise<TranscriptionRecord> =>
  request.get(`/transcriptions/${encodeURIComponent(taskId)}`)

export const createTranscription = (payload: Partial<TranscriptionRecord> & { task_id: string }): Promise<TranscriptionRecord> =>
  request.post('/transcriptions', payload)

export const patchTranscription = (taskId: string, payload: Partial<TranscriptionRecord>): Promise<TranscriptionRecord> =>
  request.patch(`/transcriptions/${encodeURIComponent(taskId)}`, payload)

export const removeTranscription = (taskId: string): Promise<{ deleted: number }> =>
  request.delete(`/transcriptions/${encodeURIComponent(taskId)}`)

/** 只把任务重置为 PENDING；重试参数由调用方从详情 config_snapshot 组装。 */
export const retryTranscription = (taskId: string): Promise<{ task_id: string }> =>
  request.post(`/transcriptions/${encodeURIComponent(taskId)}/retry`)
