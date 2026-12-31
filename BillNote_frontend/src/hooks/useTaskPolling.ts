import { useEffect, useRef } from 'react'
import { useTaskStore } from '@/store/taskStore'
import { useLibraryStore } from '@/store/useLibraryStore'
import { get_task_status } from '@/services/note.ts'
import { isTerminalStatus, normalizeTaskStatus } from '@/types/library'
import toast from 'react-hot-toast'

/**
 * 在线任务轮询：状态来自后端（DB 优先），终态任务从 IDB 缓存剔除并刷新资料库镜像。
 * 当前预览任务保留在缓存中，避免 MarkdownViewer 丢失正文。
 */
export const useTaskPolling = (interval = 3000) => {
  const tasks = useTaskStore(state => state.tasks)
  const updateTaskContent = useTaskStore(state => state.updateTaskContent)
  const removeTaskLocal = useTaskStore(state => state.removeTaskLocal)

  const tasksRef = useRef(tasks)
  useEffect(() => {
    tasksRef.current = tasks
  }, [tasks])

  useEffect(() => {
    const refreshLibrary = () => {
      useLibraryStore.getState().refreshAll().catch(error => {
        console.warn('[polling] 刷新资料库失败', error)
      })
    }

    const evictIfNotPreview = (taskId: string) => {
      if (useTaskStore.getState().currentTaskId !== taskId) {
        removeTaskLocal(taskId)
      }
    }

    const timer = setInterval(async () => {
      const pendingTasks = tasksRef.current.filter(
        task => !isTerminalStatus(task.status),
      )
      if (pendingTasks.length === 0) return

      for (const task of pendingTasks) {
        try {
          const res = await get_task_status(task.id, true)
          const status = normalizeTaskStatus(res?.status)

          if (status && status !== task.status) {
            if (status === 'SUCCESS') {
              const result = res?.result ?? {}
              const audio = result.audio_meta ?? {}
              toast.success('笔记生成成功')
              updateTaskContent(task.id, {
                status,
                markdown: result.markdown ?? '',
                transcript: (result.transcript as typeof task.transcript | undefined) ?? task.transcript,
                audioMeta: {
                  cover_url: audio.cover_url ?? task.audioMeta.cover_url,
                  duration: audio.duration ?? task.audioMeta.duration,
                  file_path: audio.file_path ?? task.audioMeta.file_path,
                  platform: audio.platform ?? task.audioMeta.platform,
                  raw_info: audio.raw_info ?? task.audioMeta.raw_info,
                  title: audio.title ?? task.audioMeta.title,
                  video_id: audio.video_id ?? task.audioMeta.video_id,
                },
              })
            } else {
              updateTaskContent(task.id, { status })
              if (status === 'FAILED') console.warn(`⚠️ 任务 ${task.id} 失败`)
            }
          }

          if (isTerminalStatus(status)) {
            evictIfNotPreview(task.id)
            refreshLibrary()
          }
        } catch (error) {
          console.error('❌ 任务轮询失败：', error)
          updateTaskContent(task.id, { status: 'FAILED' })
          evictIfNotPreview(task.id)
          refreshLibrary()
        }
      }
    }, interval)

    return () => clearInterval(timer)
  }, [interval, removeTaskLocal, updateTaskContent])
}
