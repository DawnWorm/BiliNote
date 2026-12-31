/** 后端持久化 API 的前后端契约类型（字段与后端保持 snake_case，见架构 §8 D9）。 */

export type TaskStatusValue =
  | 'PENDING'
  | 'PARSING'
  | 'DOWNLOADING'
  | 'TRANSCRIBING'
  | 'SUMMARIZING'
  | 'FORMATTING'
  | 'SAVING'
  | 'SUCCESS'
  | 'FAILED'

export const TERMINAL_STATUSES: readonly TaskStatusValue[] = ['SUCCESS', 'FAILED']

/** 旧数据中的非标准状态读入时归一化，避免历史缓存把进行中任务当作终态。 */
export function normalizeTaskStatus(value: string | null | undefined): TaskStatusValue {
  const aliases: Record<string, TaskStatusValue> = {
    FAILD: 'FAILED',
    FAIL: 'FAILED',
    ERROR: 'FAILED',
    RUNNING: 'PARSING',
    COMPLETED: 'SUCCESS',
    DONE: 'SUCCESS',
  }
  const upper = String(value ?? '').toUpperCase()
  if (aliases[upper]) return aliases[upper]
  const allowed: TaskStatusValue[] = [
    'PENDING', 'PARSING', 'DOWNLOADING', 'TRANSCRIBING', 'SUMMARIZING',
    'FORMATTING', 'SAVING', 'SUCCESS', 'FAILED',
  ]
  return allowed.includes(upper as TaskStatusValue) ? (upper as TaskStatusValue) : 'PENDING'
}

export function isTerminalStatus(value: string | null | undefined): boolean {
  return TERMINAL_STATUSES.includes(normalizeTaskStatus(value))
}

export interface TranscriptionRecord {
  id: string
  task_id: string
  user_id: string
  source_type: 'online' | 'offline' | 'local'
  platform: string
  video_id: string | null
  video_url: string | null
  title: string | null
  cover_url: string | null
  local_file_path: string | null
  duration: number
  status: TaskStatusValue
  error_message: string | null
  config_snapshot: Record<string, unknown> | null
  transcript_path: string | null
  batch_id: string | null
  created_at: string | null
  updated_at: string | null
  finished_at: string | null
  /** 仅详情接口返回 */
  notes?: Note[]
}

export interface Note {
  id: string
  task_id: string
  /** 权威多分类集合（来自后端关联表 note_category_links，按 task_id 解析）。 */
  category_ids: string[]
  /** legacy 非权威单值镜像，等于 `category_ids[0] ?? null`，本轮保留不删。 */
  category_id: string | null
  user_id: string
  title: string | null
  content: string | null
  version: number
  is_current: boolean
  style: string | null
  model_name: string | null
  created_at: string | null
  updated_at: string | null
  /** 原视频关联信息（来自 transcription_records，只读） */
  source_type: 'online' | 'offline' | 'local'
  platform: string
  video_url: string | null
  local_file_path: string | null
}

export interface NoteCategory {
  id: string
  name: string
  parent_id: string | null
  sort_order: number
  user_id: string
  note_count: number
  created_at: string | null
  updated_at: string | null
}

export interface PageResult<T> {
  items: T[]
  total: number
  page: number
  page_size: number
}

export interface TranscriptionQuery {
  keyword?: string
  status?: string
  source_type?: string
  category_id?: string
  start_at?: string
  end_at?: string
  page?: number
  page_size?: number
  sort?: string
}

export interface NoteQuery {
  /** 多选分类（OR 命中任一）；序列化时逐个 append 重复同名参数。 */
  category_ids?: string[]
  /** legacy 单值筛选，仍可用。 */
  category_id?: string
  keyword?: string
  task_id?: string
  page?: number
  page_size?: number
  sort?: string
  include_all_versions?: boolean
}

export interface NoteCreatePayload {
  task_id: string
  title?: string | null
  content: string
  /** 权威多分类；未传=不改分类，[]=清空转未分类。 */
  category_ids?: string[]
  /** legacy 单值，兼容旧调用方。 */
  category_id?: string | null
  style?: string | null
  model_name?: string | null
}

export interface NoteUpdatePayload {
  title?: string | null
  content?: string | null
  /** 权威多分类；未传=不改分类，[]=清空转未分类。 */
  category_ids?: string[]
  /** legacy 单值，兼容旧调用方。 */
  category_id?: string | null
  style?: string | null
  model_name?: string | null
}

/**
 * 「未分类」的权威哨兵（架构决策 D6）：与后端 `UNCATEGORIZED_TOKENS` 中的
 * 权威项一致。后端另兼容 none/null/uncategorized/未分类，前端统一只发本常量。
 */
export const UNCATEGORIZED = '__uncategorized__'

/** 是否「未分类」筛选值（兼容 store 与 URL 里可能残留的旧哨兵写法）。 */
export function isUncategorized(value: string | null | undefined): boolean {
  return value === UNCATEGORIZED || value === 'uncategorized' || value === 'none'
}

export interface LocalFileRef {
  url: string
  path: string
  name?: string
  size?: number
}

export interface LocalGenerateConfig {
  model_name: string
  provider_id: string
  quality: 'fast' | 'medium' | 'slow'
  style: string
  format: string[]
  extras?: string
  video_understanding?: boolean
  video_interval?: number
  grid_size?: number[]
  /** 是否在笔记中生成原片截图（需同时开启视频理解，且格式包含 screenshot）。 */
  screenshot?: boolean
}

export interface LocalGenerateResult {
  batch_id: string
  task_ids: string[]
}

export interface BatchProgressItem {
  task_id: string
  status: string
  title: string | null
  error_message: string | null
  source_type: string
  created_at: string | null
}

export interface BatchProgress {
  batch_id: string
  total: number
  success: number
  failed: number
  running: number
  items: BatchProgressItem[]
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '-'
  const date = new Date(value.endsWith('Z') ? value : `${value}Z`)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function statusLabel(value: string | null | undefined): string {
  switch (normalizeTaskStatus(value)) {
    case 'PENDING': return '排队中'
    case 'PARSING': return '解析链接'
    case 'DOWNLOADING': return '下载中'
    case 'TRANSCRIBING': return '转录中'
    case 'SUMMARIZING': return '总结中'
    case 'FORMATTING': return '格式化中'
    case 'SAVING': return '保存中'
    case 'SUCCESS': return '完成'
    case 'FAILED': return '失败'
    default: return '未知'
  }
}

export function sourceLabel(value: string | null | undefined): string {
  if (value === 'offline' || value === 'local') return '本地'
  return '在线'
}
