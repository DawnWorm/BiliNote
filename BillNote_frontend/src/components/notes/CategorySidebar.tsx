import { useState } from 'react'
import { Button, Input, Modal, Popconfirm } from 'antd'
import { Plus } from 'lucide-react'
import toast from 'react-hot-toast'
import { createCategory, removeCategory, updateCategory } from '@/services/category'
import { UNCATEGORIZED } from '@/types/library'
import type { NoteCategory } from '@/types/library'

interface CategorySidebarProps {
  categories: NoteCategory[]
  /** 多选分类筛选（OR 命中任一）；空数组表示「全部分类」不筛选。 */
  selectedIds: string[]
  uncategorizedCount: number
  /** 覆盖式设置多选分类（调用方随后触发列表刷新）。 */
  onSelect: (categoryIds: string[]) => void
  onChanged: () => void
}

/**
 * 分类侧栏：全部分类 / 未分类 / 各分类 + 新建 / 重命名 / 删除。
 *
 * 本轮改动（R-02）：单选 `selectedId` → 多选 `selectedIds`（OR 语义，点分类即
 * 增删该分类）；「未分类」使用权威哨兵 `__uncategorized__`（架构决策 D6）；
 * 删除分类文案按后端 D3 语义改为「仅移除该关联，多分类笔记只失去这一个分类」。
 */
const CategorySidebar = ({
  categories,
  selectedIds,
  uncategorizedCount,
  onSelect,
  onChanged,
}: CategorySidebarProps) => {
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<NoteCategory | null>(null)
  const [name, setName] = useState('')

  const total = categories.reduce((sum, category) => sum + category.note_count, 0) + uncategorizedCount
  const selected = new Set(selectedIds)

  const openCreate = () => {
    setEditing(null)
    setName('')
    setModalOpen(true)
  }

  const openRename = (category: NoteCategory) => {
    setEditing(category)
    setName(category.name)
    setModalOpen(true)
  }

  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error('分类名称不能为空')
      return
    }
    try {
      if (editing) {
        await updateCategory(editing.id, { name: trimmed })
      } else {
        await createCategory({ name: trimmed, sort_order: categories.length })
      }
      setModalOpen(false)
      onChanged()
    } catch (error) {
      console.warn('[category] 保存失败', error)
    }
  }

  const remove = async (category: NoteCategory) => {
    try {
      await removeCategory(category.id)
      // 分类已从后端删除，同步从多选筛选里剔除，避免残留无效筛选
      if (selected.has(category.id)) onSelect(selectedIds.filter(id => id !== category.id))
      onChanged()
      toast.success('分类已删除，笔记仅移除该分类关联')
    } catch (error) {
      console.warn('[category] 删除失败', error)
    }
  }

  /** 多选切换：已选则移除，未选则追加（列表显示命中任一分组的笔记）。 */
  const toggle = (id: string) => {
    onSelect(selected.has(id) ? selectedIds.filter(item => item !== id) : [...selectedIds, id])
  }

  const rowClass = (id: string) =>
    [
      'group flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm',
      selected.has(id) ? 'bg-blue-50 text-blue-600' : 'text-neutral-600 hover:bg-neutral-100',
    ].join(' ')

  return (
    <aside className="flex h-full w-56 shrink-0 flex-col border-r border-neutral-200 bg-white p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-medium text-neutral-700">分类</span>
        <Button type="text" size="small" icon={<Plus className="h-4 w-4" />} onClick={openCreate} />
      </div>
      <div className="flex-1 space-y-1 overflow-auto">
        <button
          type="button"
          className={[
            'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm',
            selectedIds.length === 0
              ? 'bg-blue-50 text-blue-600'
              : 'text-neutral-600 hover:bg-neutral-100',
          ].join(' ')}
          onClick={() => onSelect([])}
        >
          <span>全部分类</span>
          <span className="text-xs text-neutral-400">{total}</span>
        </button>
        <button type="button" className={rowClass(UNCATEGORIZED)} onClick={() => toggle(UNCATEGORIZED)}>
          <span>未分类</span>
          <span className="text-xs text-neutral-400">{uncategorizedCount}</span>
        </button>
        {categories.map(category => (
          <div key={category.id} className={rowClass(category.id)}>
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left"
              onClick={() => toggle(category.id)}
              title={`${category.name}（多选为「命中任一」）`}
            >
              {category.name}
            </button>
            <span className="mr-1 text-xs text-neutral-400">{category.note_count}</span>
            <div className="hidden shrink-0 gap-1 group-hover:flex">
              <Button type="link" size="small" onClick={() => openRename(category)}>改名</Button>
              <Popconfirm
                title="删除该分类？"
                description="仅移除笔记与该分类的关联，笔记本身保留；多分类笔记只失去这一个分类。"
                okText="删除"
                okButtonProps={{ danger: true }}
                onConfirm={() => void remove(category)}
              >
                <Button type="link" size="small" danger>删</Button>
              </Popconfirm>
            </div>
          </div>
        ))}
      </div>
      {selectedIds.length > 1 && (
        <p className="mt-2 shrink-0 text-[11px] leading-relaxed text-neutral-400">
          已选 {selectedIds.length} 个分类，列表显示命中任一分组的笔记
        </p>
      )}

      <Modal
        title={editing ? '重命名分类' : '新建分类'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => void submit()}
        okText="保存"
        cancelText="取消"
      >
        <Input
          value={name}
          maxLength={64}
          placeholder="分类名称"
          onChange={event => setName(event.target.value)}
          onPressEnter={() => void submit()}
        />
      </Modal>
    </aside>
  )
}

export default CategorySidebar
