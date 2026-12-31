import { useEffect, useRef, useState } from 'react'
import { Button, Space, Spin, Tag } from 'antd'
import { ArrowLeft, ListTree, Pencil } from 'lucide-react'
import SharedMarkdown, { getMarkdownBaseURL } from '@/components/notes/SharedMarkdown'
import MediaActionButtons from '@/components/notes/MediaActionButtons'
import NoteToc from '@/components/notes/NoteToc'
import { selectCurrentVersion } from '@/utils/noteVersion'
import { listNoteVersions } from '@/services/note'
import { formatDateTime } from '@/types/library'
import type { Note, NoteCategory } from '@/types/library'

interface NotePreviewViewProps {
  /** 进入视图时已知的笔记（列表卡片数据），先用它渲染，再拉全版本。 */
  note: Note
  categories: NoteCategory[]
  /** 返回笔记管理列表（清 view 参数，恢复筛选与滚动）。 */
  onBack: () => void
  /** 切到覆盖式编辑视图（view=edit）。 */
  onEdit: (note: Note) => void
}

/**
 * 笔记预览详情视图（R-05）：笔记管理路由内的全屏覆盖子视图（非弹层）。
 * 顶部固定「返回笔记管理」+「编辑」入口；正文用全站唯一渲染源
 * `SharedMarkdown`，版本选取用 `selectCurrentVersion`——与转写结果预览、
 * 编辑实时预览逐字一致（PRD §6.1）。
 */
const NotePreviewView = ({ note, categories, onBack, onEdit }: NotePreviewViewProps) => {
  const [versions, setVersions] = useState<Note[]>([note])
  const [loading, setLoading] = useState(true)
  const [showToc, setShowToc] = useState(true)
  const markdownRootRef = useRef<HTMLDivElement | null>(null)
  const baseURL = getMarkdownBaseURL()

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    listNoteVersions(note.id)
      .then(list => {
        if (!cancelled && list.length > 0) setVersions(list)
      })
      .catch(error => {
        console.warn('[note-preview] 加载版本失败，降级用卡片数据渲染', error)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [note.id])

  const current = selectCurrentVersion(versions) ?? note
  const categoryNames = (current.category_ids ?? []).map(
    id => categories.find(category => category.id === id)?.name ?? id,
  )

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-white px-4 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <Button icon={<ArrowLeft className="h-4 w-4" />} onClick={onBack}>
            返回笔记管理
          </Button>
          <span className="truncate text-sm font-medium text-neutral-800">
            {current.title || '未命名笔记'}
          </span>
          <span className="shrink-0 text-xs text-neutral-400">
            v{current.version} · {formatDateTime(current.updated_at)}
          </span>
          <span className="flex flex-wrap gap-1">
            {categoryNames.length === 0 ? (
              <Tag bordered={false}>未分类</Tag>
            ) : (
              categoryNames.map(name => (
                <Tag key={name} bordered={false} color="blue">
                  {name}
                </Tag>
              ))
            )}
          </span>
        </div>
        <Space>
          <MediaActionButtons
            taskId={current.task_id}
            sourceType={current.source_type}
            videoUrl={current.video_url}
            localFilePath={current.local_file_path}
          />
          <Button
            icon={<ListTree className="h-4 w-4" />}
            type={showToc ? 'default' : 'text'}
            onClick={() => setShowToc(value => !value)}
            title={showToc ? '隐藏目录' : '显示目录'}
          >
            目录
          </Button>
          <Button type="primary" icon={<Pencil className="h-4 w-4" />} onClick={() => onEdit(current)}>
            编辑
          </Button>
        </Space>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto px-6 py-4">
          {loading ? (
            <div className="flex h-full items-center justify-center">
              <Spin />
            </div>
          ) : (
            <SharedMarkdown
              content={current.content ?? ''}
              baseURL={baseURL}
              rootRef={markdownRootRef}
            />
          )}
        </div>
        {showToc && !loading && (
          <NoteToc content={current.content ?? ''} markdownRootRef={markdownRootRef} />
        )}
      </div>
    </div>
  )
}

export default NotePreviewView
