import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Empty, Spin, Tag, Tooltip } from 'antd'
import { RefreshCw } from 'lucide-react'
import { getTranscription, listTranscriptions } from '@/services/transcription'
import { useTaskStore } from '@/store/taskStore'
import { formatDateTime, statusLabel } from '@/types/library'
import type { TranscriptionRecord } from '@/types/library'

/**
 * 在线区内嵌的「最近 10 条」快捷预览，统一读后端 API（Q6）。
 *
 * 本轮改动：
 * - R-06 / 架构决策 D7：点「查看」统一 `navigate('/?task_id=xxx')`，由 Home 读 URL
 *   重建预览；选中高亮以 `currentTaskId` / URL `?task_id=` 为**唯一选中源**，组件
 *   不再维护独立 selected state；刷新后 URL 仍带 task_id，高亮自然保持。
 * - UX-01：若被查看的记录不在最近 10 条内，额外按 id 拉取该条并**置顶插入**，
 *   保证「在最近的十条中查出这一条，然后选中」；总数仍保持 10；记录已删则忽略。
 * - 选中项自动滚入可视区，避免高亮项在列表外看不见。
 */
const RecentHistory = () => {
  const [items, setItems] = useState<TranscriptionRecord[]>([])
  const [loading, setLoading] = useState(false)
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const taskIdFromUrl = searchParams.get('task_id')
  // currentTaskId 与 URL task_id 同源（Home.tsx 依据 URL setCurrentTask），取其一即可
  const currentTaskId = useTaskStore(state => state.currentTaskId)
  const highlightId = taskIdFromUrl ?? currentTaskId
  // 选中项 ref：高亮可能来自置顶插入项，需要滚入可视区
  const activeRef = useRef<HTMLButtonElement | null>(null)

  const load = useCallback(async (targetId?: string | null) => {
    setLoading(true)
    try {
      const page = await listTranscriptions({ page: 1, page_size: 10, sort: '-created_at' })
      let list = page.items
      // UX-01：目标记录不在最近 10 条时补拉并置顶（保持总数 10）
      if (targetId && !list.some(record => record.task_id === targetId)) {
        try {
          const pinned = await getTranscription(targetId)
          if (pinned) {
            list = [pinned, ...list.filter(record => record.task_id !== pinned.task_id)].slice(0, 10)
          }
        } catch (error) {
          // 记录可能已删除：静默忽略，不打断最近列表
          console.warn('[RecentHistory] 补拉目标记录失败（可能已删除）', error)
        }
      }
      setItems(list)
    } catch (error) {
      console.warn('[RecentHistory] 加载最近记录失败', error)
    } finally {
      setLoading(false)
    }
  }, [])

  // highlightId 变化（含刷新后 URL 重建）时重新加载并把目标记录置顶
  useEffect(() => {
    void load(highlightId)
  }, [load, highlightId])

  // 高亮项自动滚入可视区（block: 'nearest' 不打断用户当前滚动位置）
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [items, highlightId])

  const openRecord = (record: TranscriptionRecord) => {
    navigate(`/?task_id=${encodeURIComponent(record.task_id)}`)
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-neutral-100 px-3 py-2">
        <span className="text-xs text-neutral-500">最近 10 条（来自后端）</span>
        <Tooltip title="刷新">
          <Button
            type="text"
            size="small"
            icon={<RefreshCw className="h-3 w-3" />}
            onClick={() => void load(highlightId)}
          />
        </Tooltip>
      </div>
      <div className="flex-1 overflow-auto">
        <Spin spinning={loading} size="small">
          {items.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无转写记录" />
          ) : (
            <ul className="divide-y divide-neutral-100">
              {items.map(record => {
                const active = record.task_id === highlightId
                return (
                  <li key={record.task_id}>
                    <button
                      type="button"
                      ref={active ? activeRef : undefined}
                      onClick={() => openRecord(record)}
                      aria-selected={active}
                      className={[
                        'w-full px-3 py-2 text-left transition-colors',
                        active ? 'bg-blue-50 ring-1 ring-inset ring-blue-200' : 'hover:bg-neutral-50',
                      ].join(' ')}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={[
                            'truncate text-xs',
                            active ? 'font-medium text-blue-700' : 'text-neutral-800',
                          ].join(' ')}
                        >
                          {record.title || record.video_id || record.task_id}
                        </span>
                        <Tag
                          bordered={false}
                          color={record.status === 'SUCCESS' ? 'green' : record.status === 'FAILED' ? 'red' : 'blue'}
                        >
                          {statusLabel(record.status)}
                        </Tag>
                      </div>
                      <div className="mt-1 text-[11px] text-neutral-400">
                        {formatDateTime(record.created_at)}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </Spin>
      </div>
    </div>
  )
}

export default RecentHistory
