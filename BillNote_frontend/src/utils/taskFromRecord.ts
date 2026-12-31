/**
 * 从后端转写记录还原在线预览区所需的 Task。
 * 历史「查看」与首页 URL 定位共用同一构造逻辑，避免两处结构不一致。
 */
import { get_task_status } from '@/services/note'
import { getTranscription } from '@/services/transcription'
import type { Markdown, Task, Transcript } from '@/store/taskStore'
import { normalizeTaskStatus } from '@/types/library'
import type { TranscriptionRecord } from '@/types/library'

const EMPTY_TRANSCRIPT: Transcript = { full_text: '', language: '', raw: null, segments: [] }

/** /task_status 的 result.transcript 是未知结构，宽松归一化，缺字段时留空而不伪造内容。 */
function toTranscript(value: unknown): Transcript {
  if (!value || typeof value !== 'object') return { ...EMPTY_TRANSCRIPT, segments: [] }
  const source = value as Record<string, unknown>
  const segments = Array.isArray(source.segments)
    ? (source.segments as Transcript['segments'])
    : []
  return {
    full_text: typeof source.full_text === 'string' ? source.full_text : '',
    language: typeof source.language === 'string' ? source.language : '',
    raw: source.raw ?? null,
    segments,
  }
}

/**
 * 用列表/详情记录构造 Task。notes 映射为 MarkdownViewer 的版本数组，
 * 当前版本优先；没有笔记时退回空字符串（单版本形态）。
 */
export function buildTaskFromRecord(
  record: TranscriptionRecord,
  transcript: Transcript = EMPTY_TRANSCRIPT,
): Task {
  const config = record.config_snapshot ?? {}
  const sortedNotes = [...(record.notes ?? [])].sort((a, b) => {
    if (a.is_current !== b.is_current) return a.is_current ? -1 : 1
    const byTime = new Date(b.created_at ?? '').getTime() - new Date(a.created_at ?? '').getTime()
    return byTime !== 0 ? byTime : b.version - a.version
  })
  const versions: Markdown[] = sortedNotes.map(note => ({
    ver_id: note.id,
    content: note.content ?? '',
    style: note.style ?? '',
    model_name: note.model_name ?? '',
    created_at: note.created_at ?? '',
    // 决策 D9：透传 is_current / version，预览区据此用 selectCurrentVersion 选版
    is_current: note.is_current,
    version: note.version,
  }))

  const gridSize = Array.isArray(config.grid_size)
    ? config.grid_size.map(value => Number(value)).filter(value => Number.isFinite(value))
    : []

  return {
    id: record.task_id,
    platform: record.platform || 'bilibili',
    status: normalizeTaskStatus(record.status),
    markdown: versions.length > 0 ? versions : '',
    transcript,
    audioMeta: {
      cover_url: record.cover_url ?? '',
      duration: record.duration ?? 0,
      file_path: record.local_file_path ?? '',
      platform: record.platform || 'bilibili',
      raw_info: null,
      title: record.title ?? record.video_id ?? record.task_id,
      video_id: record.video_id ?? '',
    },
    createdAt: record.created_at ?? new Date().toISOString(),
    formData: {
      video_url: record.video_url ?? '',
      link: false,
      screenshot: config.screenshot === true,
      platform: record.platform || 'bilibili',
      quality: typeof config.quality === 'string' ? config.quality : 'medium',
      model_name: typeof config.model_name === 'string' ? config.model_name : '',
      provider_id: typeof config.provider_id === 'string' ? config.provider_id : '',
      style: typeof config.style === 'string' ? config.style : undefined,
      extras: typeof config.extras === 'string' ? config.extras : undefined,
      video_understanding: config.video_understanding === true,
      video_interval: typeof config.video_interval === 'number' ? config.video_interval : undefined,
      grid_size: gridSize.length > 0 ? gridSize : undefined,
    },
  }
}

/**
 * 拉取详情（含全部笔记版本）并结合 /task_status 的转写结果还原 Task。
 * 状态接口失败只降级为空转写，不阻断笔记定位。
 */
export async function loadTaskFromBackend(taskId: string): Promise<Task> {
  const statusResult = await get_task_status(taskId, true).catch(() => null)
  const detail = await getTranscription(taskId)
  const transcript = toTranscript(statusResult?.result?.transcript)
  return buildTaskFromRecord(detail, transcript)
}
