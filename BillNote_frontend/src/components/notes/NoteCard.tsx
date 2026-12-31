import { Button, Checkbox, Popconfirm, Tag } from 'antd'
import { History, Pencil, Trash2 } from 'lucide-react'
import MediaActionButtons from '@/components/notes/MediaActionButtons'
import type { Note } from '@/types/library'
import { formatDateTime } from '@/types/library'

interface NoteCardProps {
  note: Note
  /** 由 `note.category_ids` 映射出的多个分类名；为空表示「未分类」。 */
  categoryNames: string[]
  /** 点击卡片主体 → 覆盖式预览详情（R-05）。 */
  onPreview: (note: Note) => void
  /** 编辑按钮 → 覆盖式编辑视图（R-01）。 */
  onEdit: (note: Note) => void
  onDelete: (note: Note) => void
  onVersions: (note: Note) => void
  /** 批量导出选择态 */
  selectionMode?: boolean
  selected?: boolean
  onToggleSelect?: (note: Note) => void
}

function summary(content: string | null): string {
  const plain = (content ?? '').replace(/[^a-zA-Z0-9一-龥\s]/g, ' ').replace(/\s+/g, ' ').trim()
  return plain.length > 120 ? `${plain.slice(0, 120)}…` : plain || '（暂无正文）'
}

/**
 * 笔记卡片：标题 / 摘要 / 多分类标签 / 更新时间 + 编辑 / 删除 / 版本。
 * 本轮（R-01 / R-05）：卡片整体可点击进入覆盖式预览详情；展示 `category_ids`
 * 对应的多个分类名（替代原单 `categoryName`）。
 */
const NoteCard = ({
  note,
  categoryNames,
  onPreview,
  onEdit,
  onDelete,
  onVersions,
  selectionMode = false,
  selected = false,
  onToggleSelect,
}: NoteCardProps) => (
  <article
    onClick={() => (selectionMode ? onToggleSelect?.(note) : onPreview(note))}
    className={[
      'cursor-pointer rounded-lg border bg-white p-4 shadow-sm transition-shadow hover:shadow-md',
      selected ? 'border-blue-400 ring-1 ring-blue-200' : 'border-neutral-200',
    ].join(' ')}
    title={selectionMode ? '点击勾选该笔记' : '点击查看笔记详情'}
  >
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        {selectionMode && (
          <Checkbox
            checked={selected}
            onClick={event => event.stopPropagation()}
            onChange={() => onToggleSelect?.(note)}
            aria-label={`选择 ${note.title || '未命名笔记'}`}
          />
        )}
        <h3 className="truncate text-sm font-semibold text-neutral-800" title={note.title ?? ''}>
          {note.title || '未命名笔记'}
        </h3>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1">
        {categoryNames.length === 0 ? (
          <Tag bordered={false}>未分类</Tag>
        ) : (
          categoryNames.map(name => (
            <Tag key={name} bordered={false} color="blue">
              {name}
            </Tag>
          ))
        )}
      </div>
    </div>
    <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-neutral-500">{summary(note.content)}</p>
    <div className="mt-3 flex items-center justify-between">
      <span className="text-[11px] text-neutral-400">
        v{note.version} · {formatDateTime(note.updated_at)}
      </span>
      {/* 操作区阻止冒泡，避免点按钮时误触发卡片进详情 */}
      <div className="flex items-center gap-1" onClick={event => event.stopPropagation()}>
        <MediaActionButtons
          taskId={note.task_id}
          sourceType={note.source_type}
          videoUrl={note.video_url}
          localFilePath={note.local_file_path}
          compact
        />
        <Button type="text" size="small" icon={<History className="h-3 w-3" />} onClick={() => onVersions(note)}>版本</Button>
        <Button type="text" size="small" icon={<Pencil className="h-3 w-3" />} onClick={() => onEdit(note)}>编辑</Button>
        <Popconfirm
          title="确认删除该笔记的全部版本？"
          description="该笔记的所有历史版本都会被删除，其分类关联同时移除。"
          okText="删除"
          okButtonProps={{ danger: true }}
          onConfirm={() => onDelete(note)}
        >
          <Button type="text" size="small" danger icon={<Trash2 className="h-3 w-3" />} />
        </Popconfirm>
      </div>
    </div>
  </article>
)

export default NoteCard
