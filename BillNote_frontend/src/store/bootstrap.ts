import { get } from 'idb-keyval'
import { listCategories } from '@/services/category'
import { get_task_status, listNotes } from '@/services/note'
import { listTranscriptions } from '@/services/transcription'
import { isTerminalStatus, normalizeTaskStatus } from '@/types/library'
import { useLibraryStore } from './useLibraryStore'
import { useTaskStore } from './taskStore'

/** 启动回灌完成标记：App 在 initialized 后 await bootstrapLibrary() 再渲染路由。 */
let bootstrapped = false

export const isBootstrapped = (): boolean => bootstrapped

interface CachedTask {
  id: string
  status: string
}

/** IDB 中 zustand persist 的形态为 { state: { tasks: [...] }, version: 0 }。 */
function extractCachedTasks(raw: unknown): CachedTask[] {
  if (!raw || typeof raw !== 'object') return []
  const state = (raw as { state?: unknown }).state
  if (!state || typeof state !== 'object') return []
  const tasks = (state as { tasks?: unknown }).tasks
  if (!Array.isArray(tasks)) return []
  return tasks
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(item => ({
      id: String(item.id ?? ''),
      status: String(item.status ?? 'PENDING'),
    }))
    .filter(item => item.id.length > 0)
}

/**
 * 后端就绪后的统一回灌（R-17 / D12）：
 * 1. 先读 IDB 进行中任务，仅用于即时预览；
 * 2. 三域 API 并发拉取，整体覆盖 useLibraryStore；
 * 3. 逐项用 /task_status 核对缓存，终态项从 IDB 缓存剔除；
 * 4. 任何失败只降级（保留 IDB），不清空数据、不阻塞渲染。
 */
export async function bootstrapLibrary(): Promise<void> {
  bootstrapped = false
  let cachedTasks: CachedTask[] = []
  try {
    const raw = await get<unknown>('task-storage')
    cachedTasks = extractCachedTasks(raw)
  } catch (error) {
    console.warn('[bootstrap] 读取 IDB 缓存失败，跳过即时预览', error)
  }

  try {
    const [transcriptions, notes, categories] = await Promise.all([
      listTranscriptions({ page: 1, page_size: 200, sort: '-created_at' }),
      listNotes({ page: 1, page_size: 200, sort: '-updated_at' }),
      listCategories(),
    ])

    // 后端结果一次性覆盖前端镜像，IndexedDB 不再作为历史数据源
    useLibraryStore.getState().applyBootstrap({ transcriptions, notes, categories })

    await Promise.all(cachedTasks.map(async cached => {
      const remove = () => useTaskStore.getState().removeTaskLocal(cached.id)
      if (isTerminalStatus(cached.status)) {
        remove()
        return
      }
      try {
        const result = await get_task_status(cached.id, true)
        const status = normalizeTaskStatus(result?.status)
        if (isTerminalStatus(status)) remove()
      } catch (error) {
        // 后端明确返回任务失败（code=500）时同样剔除；网络异常则保留缓存
        const code = (error as { code?: number } | null)?.code
        if (code === 500) remove()
      }
    }))
  } catch (error) {
    console.warn('[bootstrap] 后端回灌失败，保留本地缓存降级展示', error)
  } finally {
    bootstrapped = true
  }
}
