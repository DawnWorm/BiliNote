import { FC, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import HomeLayout from '@/layouts/HomeLayout.tsx'
import NoteForm from '@/pages/HomePage/components/NoteForm.tsx'
import MarkdownViewer from '@/pages/HomePage/components/MarkdownViewer.tsx'
import { useTaskStore } from '@/store/taskStore'
import RecentHistory from '@/components/history/RecentHistory'
import { loadTaskFromBackend } from '@/utils/taskFromRecord'
type ViewStatus = 'idle' | 'loading' | 'success' | 'failed'
export const HomePage: FC = () => {
  const tasks = useTaskStore(state => state.tasks)
  const currentTaskId = useTaskStore(state => state.currentTaskId)
  const [searchParams] = useSearchParams()
  const taskIdFromUrl = searchParams.get('task_id')

  const currentTask = tasks.find(t => t.id === currentTaskId)

  // 从历史「查看」跳转过来时，URL 带 task_id；刷新后也能据此重建同一条笔记预览。
  useEffect(() => {
    if (!taskIdFromUrl) return
    const store = useTaskStore.getState()
    if (store.currentTaskId === taskIdFromUrl && store.tasks.some(task => task.id === taskIdFromUrl)) {
      return
    }
    let cancelled = false
    void loadTaskFromBackend(taskIdFromUrl)
      .then(task => {
        if (cancelled) return
        useTaskStore.setState(state => ({
          tasks: [task, ...state.tasks.filter(item => item.id !== task.id)],
          currentTaskId: task.id,
        }))
        toast.success(`已定位到历史记录「${task.audioMeta.title}」`)
      })
      .catch(error => {
        if (!cancelled) console.warn('[home] 历史定位失败', error)
      })
    return () => { cancelled = true }
  }, [taskIdFromUrl])

  const [status, setStatus] = useState<ViewStatus>('idle')

  const content = currentTask?.markdown || ''

  useEffect(() => {
    if (!currentTask) {
      setStatus('idle')
    } else if (currentTask.status === 'SUCCESS') {
      setStatus('success')
    } else if (currentTask.status === 'FAILED') {
      setStatus('failed')
    } else {
      // PENDING、PARSING、DOWNLOADING、TRANSCRIBING、SUMMARIZING 等所有进行中状态
      setStatus('loading')
    }
  }, [currentTask, currentTask?.status])

  return (
    <HomeLayout
      NoteForm={<NoteForm />}
      Preview={<MarkdownViewer status={status} content={content} />}
      History={<RecentHistory />}
    />
  )
}
