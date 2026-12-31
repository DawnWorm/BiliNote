import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { generateNote } from '@/services/note.ts'
import { removeTranscription } from '@/services/transcription.ts'
import { isTerminalStatus } from '@/types/library'
import { v4 as uuidv4 } from 'uuid'
import toast from 'react-hot-toast'
import { get, set, del } from 'idb-keyval'


export type TaskStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'PARSING'
  | 'DOWNLOADING'
  | 'TRANSCRIBING'
  | 'SUMMARIZING'
  | 'FORMATTING'
  | 'SAVING'
  | 'SUCCESS'
  | 'FAILED'
  | 'FAILD' // 兼容旧数据中的拼写

export interface AudioMeta {
  cover_url: string
  duration: number
  file_path: string
  platform: string
  raw_info: any
  title: string
  video_id: string
}

export interface Segment {
  start: number
  end: number
  text: string
}

export interface Transcript {
  full_text: string
  language: string
  raw: any
  segments: Segment[]
}
export interface Markdown {
  ver_id: string
  content: string
  style: string
  model_name: string
  created_at: string
  /**
   * 后端 notes.is_current 透传（架构决策 D9）。缺失时预览区只能按 created_at
   * 猜当前版本，导致三处预览选到不同版本（PRD §6.2 不一致点 A）。
   */
  is_current?: boolean
  /** 后端 notes.version，用于 selectCurrentVersion 的次级排序。 */
  version?: number
}

export interface Task {
  id: string
  platform: string
  markdown: string|Markdown [] //为了兼容之前的笔记
  transcript: Transcript
  status: TaskStatus
  audioMeta: AudioMeta
  createdAt: string
  formData: {
    video_url: string
    link: undefined | boolean
    screenshot: undefined | boolean
    platform: string
    quality: string
    model_name: string
    provider_id: string
    style?: string
    extras?: string
    video_understanding?: boolean
    video_interval?: number
    grid_size?: number[]
  }
}

export interface BatchItem {
  key: string
  title: string
  url: string
  cover: string
  bvid: string
  cid: number | null
  page: number | null
  taskId: string | null        // null 表示尚未成功提交
  submitError: string | null   // 提交阶段失败（非任务运行失败）
}

export interface Batch {
  id: string
  createdAt: string
  source: { type: 'ugc_season' | 'pages'; id: string; title: string; url: string }
  config: Record<string, any>  // 提交时的模型/风格/格式快照，用于一致重试
  items: BatchItem[]
}

interface TaskStore {
  tasks: Task[]
  currentTaskId: string | null
  batches: Batch[]
  addPendingTask: (taskId: string, platform: string, formData: any, setAsCurrent?: boolean) => void
  updateTaskContent: (id: string, data: Partial<Omit<Task, 'id' | 'createdAt'>>) => void
  removeTask: (id: string) => void
  /** 仅从本地缓存移除，不调用后端删除（供轮询/回灌剔除终态项）。 */
  removeTaskLocal: (id: string) => void
  clearTasks: () => void
  setCurrentTask: (taskId: string | null) => void
  getCurrentTask: () => Task | null
  retryTask: (id: string, payload?: any) => void
  createBatch: (b: Omit<Batch, 'createdAt'>) => void
  attachBatchTask: (batchId: string, key: string, taskId: string) => void
  setBatchItemError: (batchId: string, key: string, error: string) => void
  clearBatch: (batchId: string) => void
}

export const useTaskStore = create<TaskStore>()(
  persist(
    (set, get) => ({
      tasks: [],
      currentTaskId: null,
      batches: [],

      addPendingTask: (taskId: string, platform: string, formData: any, setAsCurrent = true) =>

        set(state => ({
          // 只保留非终态任务与当前预览任务，IDB 中的历史数据不再作为数据源
          tasks: [
            {
              formData: formData,
              id: taskId,
              status: 'PENDING',
              markdown: '',
              platform: platform,
              transcript: {
                full_text: '',
                language: '',
                raw: null,
                segments: [],
              },
              createdAt: new Date().toISOString(),
              audioMeta: {
                cover_url: '',
                duration: 0,
                file_path: '',
                platform: '',
                raw_info: null,
                title: '',
                video_id: '',
              },
            },
            ...state.tasks.filter(
              task => !isTerminalStatus(task.status) || task.id === state.currentTaskId,
            ),
          ],
          // 批量提交时传 false，避免循环提交把预览跳到最后一条并触发表单 reset
          currentTaskId: setAsCurrent ? taskId : state.currentTaskId,
        })),

      updateTaskContent: (id, data) =>
        set(state => {
          const updated = state.tasks.map(task => {
            if (task.id !== id) return task

            if (task.status === 'SUCCESS' && data.status === 'SUCCESS') return task

            // 如果是 markdown 字符串，封装为版本
            if (typeof data.markdown === 'string') {
              const prev = task.markdown
              const newVersion: Markdown = {
                ver_id: `${task.id}-${uuidv4()}`,
                content: data.markdown,
                style: task.formData.style || '',
                model_name: task.formData.model_name || '',
                created_at: new Date().toISOString(),
              }

              let updatedMarkdown: Markdown[]
              if (Array.isArray(prev)) {
                updatedMarkdown = [newVersion, ...prev]
              } else {
                updatedMarkdown = [
                  newVersion,
                  ...(typeof prev === 'string' && prev
                    ? [{
                      ver_id: `${task.id}-${uuidv4()}`,
                      content: prev,
                      style: task.formData.style || '',
                      model_name: task.formData.model_name || '',
                      created_at: new Date().toISOString(),
                    }]
                    : []),
                ]
              }

              return { ...task, ...data, markdown: updatedMarkdown }
            }

            return { ...task, ...data }
          })

          // 终态任务只保留当前预览项，其余从本地缓存移除
          const terminal = data.status ? isTerminalStatus(data.status) : false
          return {
            tasks: terminal && id !== state.currentTaskId
              ? updated.filter(task => task.id !== id)
              : updated,
          }
        }),


      getCurrentTask: () => {
        const currentTaskId = get().currentTaskId
        return get().tasks.find(task => task.id === currentTaskId) || null
      },
      retryTask: async (id: string, payload?: any) => {

        if (!id){
          toast.error('任务不存在')
          return
        }
        const task = get().tasks.find(task => task.id === id)
        console.log('retry',task)
        if (!task) return

        const newFormData = payload || task.formData
        try {
          await generateNote({
            ...newFormData,
            task_id: id,
          })
        } catch (e: any) {
          // 就绪门禁：转写模型未下载好。不要把任务标成 PENDING（会一直转），
          // 给提示让用户先去下载。
          if (e?.data?.reason === 'transcriber_model_not_ready') {
            toast.error(
              e?.data?.downloading
                ? '转写模型正在下载中，请稍候再重试'
                : '转写模型尚未下载，请先去「设置 → 音频转写配置」页下载',
            )
            return
          }
          console.error('重试任务失败：', e)
          return
        }

        set(state => ({
          tasks: state.tasks.map(t =>
              t.id === id
                  ? {
                    ...t,
                    formData: newFormData, // ✅ 显式更新 formData
                    status: 'PENDING',
                  }
                  : t
          ),
        }))
      },


      removeTask: async id => {
        const task = get().tasks.find(t => t.id === id)

        // 更新 Zustand 状态
        set(state => ({
          tasks: state.tasks.filter(task => task.id !== id),
          currentTaskId: state.currentTaskId === id ? null : state.currentTaskId,
        }))

        // 新接口按 task_id 级联删除记录、笔记与结果文件（幂等）
        if (task) {
          await removeTranscription(id)
        }
      },

      removeTaskLocal: id => set(state => ({
        tasks: state.tasks.filter(task => task.id !== id),
        currentTaskId: state.currentTaskId === id ? null : state.currentTaskId,
      })),

      clearTasks: () => set({ tasks: [], currentTaskId: null }),

      setCurrentTask: taskId => set({ currentTaskId: taskId }),

      /* ---- 批量看板 ---- */
      createBatch: b => set(state => ({
        batches: [{ ...b, createdAt: new Date().toISOString() }, ...state.batches],
      })),

      attachBatchTask: (batchId, key, taskId) => set(state => ({
        batches: state.batches.map(batch => batch.id !== batchId ? batch : {
          ...batch,
          items: batch.items.map(item => item.key === key
            ? { ...item, taskId, submitError: null }
            : item),
        }),
      })),

      setBatchItemError: (batchId, key, error) => set(state => ({
        batches: state.batches.map(batch => batch.id !== batchId ? batch : {
          ...batch,
          items: batch.items.map(item => item.key === key
            ? { ...item, submitError: error }
            : item),
        }),
      })),

      clearBatch: batchId => set(state => ({
        batches: state.batches.filter(batch => batch.id !== batchId),
      })),
    }),
    {
      name: 'task-storage',
      storage: createJSONStorage(() => ({
        getItem: async (name: string): Promise<string | null> => {
          const value = await get(name)
          return value ?? null
        },
        setItem: async (name: string, value: string): Promise<void> => {
          await set(name, value)
        },
        removeItem: async (name: string): Promise<void> => {
          await del(name)
        },
      })),
    }
  )
)
