import request from '@/utils/request'
import toast from 'react-hot-toast'
import type {
  Note,
  NoteCreatePayload,
  NoteQuery,
  NoteUpdatePayload,
  PageResult,
} from '@/types/library'

/* ---------- 合集 / 分 P 列表类型 ---------- */
export interface CollectionVideoItem {
  key: string
  bvid: string
  cid: number | null
  page: number | null
  title: string
  cover: string
  duration: number
  url: string
}

export interface CollectionResult {
  source_type: 'ugc_season' | 'pages'
  source_id: string
  title: string
  cover: string
  bvid: string
  mid: number | null
  total: number
  truncated: boolean
  items: CollectionVideoItem[]
}

/** 拉取视频所属 UGC 合集（无则回退分 P 列表）；拦截器在 code===0 时直接返回 data */
export const fetchCollectionVideos = (videoUrl: string) =>
  request.post('/collection_videos', { video_url: videoUrl }) as Promise<CollectionResult>

/** silent=true 时不弹逐条成功 toast（批量场景由调用方统一汇总提示） */
export const generateNote = async (data: {
  video_url: string
  platform: string
  quality: string
  model_name: string
  provider_id: string
  task_id?: string
  format: Array<string>
  style: string
  extras?: string
  video_understanding?: boolean
  video_interval?: number
  grid_size?: Array<number>
  [key: string]: unknown
}, silent = false) => {
  try {
    const response = await request.post('/generate_note', data)

    if (!response) return null
    if (!silent) toast.success('笔记生成任务已提交！')

    return response as unknown as { task_id: string }
  } catch (e: unknown) {
    console.error('❌ 请求出错', e)
    throw e // 抛出错误以便调用方处理
  }
}

export const delete_task = async ({ video_id, platform }: { video_id: string; platform: string }) => {
  try {
    const data = {
      video_id,
      platform,
    }
    const res = await request.post('/delete_task', data)


      toast.success('任务已成功删除')
      return res
  } catch (e) {
    toast.error('请求异常，删除任务失败')
    console.error('❌ 删除任务失败:', e)
    throw e
  }
}

export interface TaskStatusResult {
  status: string
  result?: {
    markdown?: string
    transcript?: unknown
    audio_meta?: {
      cover_url?: string
      duration?: number
      file_path?: string
      platform?: string
      raw_info?: unknown
      title?: string
      video_id?: string
    }
  }
  message?: string
  task_id?: string
}

export const get_task_status = async (task_id: string, silent = false): Promise<TaskStatusResult> => {
  try {
    // 拦截器在 code=0 时已解包为 data；Axios 声明仍为 AxiosResponse，这里显式校正
    const response = await request.get('/task_status/' + task_id)
    return response as unknown as TaskStatusResult
  } catch (e) {
    if (!silent) {
      console.error('❌ 请求出错', e)
      toast.error('笔记生成失败，请稍后重试')
    }
    throw e // 抛出错误以便调用方处理
  }
}

/* ---------- 笔记管理（后端持久化） ---------- */

/**
 * 构造笔记列表查询串。
 *
 * 数组参数（多选分类 `category_ids`）逐个 `append` 成重复同名参数
 * （`?category_ids=a&category_ids=b`），后端 `NoteListQuery` 以
 * `Annotated[NoteListQuery, Query()]` 解析并做 OR 命中；空数组不写入，
 * 避免被后端当作「筛选未分类」。
 */
function noteSearchParams(query: NoteQuery = {}): URLSearchParams {
  const params = new URLSearchParams()
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return
    if (Array.isArray(value)) {
      value
        .filter(item => item !== undefined && item !== null && String(item) !== '')
        .forEach(item => params.append(key, String(item)))
      return
    }
    params.set(key, String(value))
  })
  return params
}

export const listNotes = (query: NoteQuery = {}): Promise<PageResult<Note>> =>
  request.get('/notes', { params: noteSearchParams(query) })

export const getNote = (noteId: string): Promise<Note> =>
  request.get(`/notes/${encodeURIComponent(noteId)}`)

export const listNoteVersions = (noteId: string): Promise<Note[]> =>
  request.get(`/notes/${encodeURIComponent(noteId)}/versions`)

export const createNote = (payload: NoteCreatePayload): Promise<Note> =>
  request.post('/notes', payload)

export const updateNote = (noteId: string, payload: NoteUpdatePayload): Promise<Note> =>
  request.put(`/notes/${encodeURIComponent(noteId)}`, payload)

export const removeNote = (noteId: string): Promise<{ deleted: number }> =>
  request.delete(`/notes/${encodeURIComponent(noteId)}`)
