import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Input, Select, Space, Tag } from 'antd'
import { ArrowLeft, Plus } from 'lucide-react'
import toast from 'react-hot-toast'
import MarkdownPreview from '@/components/notes/MarkdownPreview'
import { createCategory } from '@/services/category'
import { createNote, updateNote } from '@/services/note'
import { UNCATEGORIZED } from '@/types/library'
import type { Note, NoteCategory, TranscriptionRecord } from '@/types/library'

interface NoteEditDrawerProps {
  open: boolean
  note: Note | null
  categories: NoteCategory[]
  transcriptions: TranscriptionRecord[]
  /** 「去编辑」跨页跳转且该任务尚无笔记时，用于新建的 task_id。 */
  taskSeedId?: string | null
  onClose: () => void
  onSaved: () => void
  /** 现场新建分类后通知父级刷新侧栏计数。 */
  onCategoryCreated?: () => void
}

/**
 * 笔记编辑视图（R-01 / R-02）。
 *
 * 架构决策 D10：**保留文件名与导出名** `NoteEditDrawer` 以兼容调用方，内部实现
 * 已由 antd `Modal` 弹层改为「笔记管理路由内的全屏覆盖视图」（无遮罩、无 Drawer）。
 *
 * 分类改造：单选 `Select` → `mode="multiple"`（值即权威 `category_ids`）；下拉内
 * 支持现场「+ 新建分类」并默认勾选新建项（架构 §4.1）；选择「未分类」或清空全部
 * 勾选时提交 `category_ids: []`，后端据此清空关联、笔记落入未分类。
 */
const NoteEditDrawer = ({
  open,
  note,
  categories,
  transcriptions,
  taskSeedId,
  onClose,
  onSaved,
  onCategoryCreated,
}: NoteEditDrawerProps) => {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [categoryIds, setCategoryIds] = useState<string[]>([])
  const [taskId, setTaskId] = useState('')
  const [saving, setSaving] = useState(false)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [creatingCategory, setCreatingCategory] = useState(false)
  // 现场新建的分类先并入本地候选，避免等待父级重新拉取分类列表
  const [localCategories, setLocalCategories] = useState<NoteCategory[]>([])
  // UX-02：编辑文本域滚动时右侧预览按比例同步滚动（单向 编辑→预览，避免抖动）
  const editorBoxRef = useRef<HTMLDivElement | null>(null)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const syncingRef = useRef(false)

  const options = useMemo(() => {
    const known = new Map<string, NoteCategory>()
    categories.forEach(category => known.set(category.id, category))
    localCategories.forEach(category => known.set(category.id, category))
    return Array.from(known.values())
  }, [categories, localCategories])

  useEffect(() => {
    if (!open) return
    setTitle(note?.title ?? '')
    setContent(note?.content ?? '')
    // 权威初值：note.category_ids；缺失时退化为 legacy 单值镜像
    const initial = note?.category_ids?.length
      ? [...note.category_ids]
      : note?.category_id
        ? [note.category_id]
        : []
    setCategoryIds(initial)
    setTaskId(note?.task_id ?? taskSeedId ?? transcriptions[0]?.task_id ?? '')
    setNewCategoryName('')
    setLocalCategories([])
  }, [open, note, transcriptions, taskSeedId])

  /**
   * UX-02：编辑文本域滚动 → 右侧预览按滚动比例同步（单向，避免反向抖动）。
   * 直接对原生 DOM 绑定监听：antd `Input.TextArea` 不保证透传 onScroll，
   * 且滚动发生在 textarea 内部，需读其 scrollHeight/clientHeight。
   */
  useEffect(() => {
    if (!open) return
    const box = editorBoxRef.current
    const preview = previewRef.current
    const textarea = box?.querySelector('textarea')
    if (!textarea || !preview) return

    const onScroll = () => {
      if (syncingRef.current) return
      const maxEditor = textarea.scrollHeight - textarea.clientHeight
      const maxPreview = preview.scrollHeight - preview.clientHeight
      if (maxEditor <= 0 || maxPreview <= 0) return
      syncingRef.current = true
      preview.scrollTop = (textarea.scrollTop / maxEditor) * maxPreview
      // 下一帧解除同步锁，避免连续 scroll 事件被丢弃
      requestAnimationFrame(() => {
        syncingRef.current = false
      })
    }

    textarea.addEventListener('scroll', onScroll, { passive: true })
    return () => textarea.removeEventListener('scroll', onScroll)
  }, [open, note?.id])

  /** 现场新建分类：调后端创建 → 追加候选 → 默认勾选（架构 §4.1）。 */
  const addCategory = async () => {
    const name = newCategoryName.trim()
    if (!name) {
      toast.error('请输入分类名称')
      return
    }
    setCreatingCategory(true)
    try {
      const created = await createCategory({ name, sort_order: options.length })
      setLocalCategories(prev => (prev.some(item => item.id === created.id) ? prev : [...prev, created]))
      setCategoryIds(prev => (prev.includes(created.id) ? prev : [...prev, created.id]))
      setNewCategoryName('')
      toast.success(`分类「${created.name}」已创建并勾选`)
      onCategoryCreated?.()
    } catch (error) {
      console.warn('[note] 新建分类失败', error)
    } finally {
      setCreatingCategory(false)
    }
  }

  /**
   * 多选变更。选中「未分类」哨兵时视为清空全部分类（提交 `category_ids: []`），
   * 避免把哨兵字符串当作真实分类 id 提交给后端。
   */
  const handleCategoryChange = (values: string[]) => {
    if (values.includes(UNCATEGORIZED)) {
      const last = values[values.length - 1]
      if (last === UNCATEGORIZED) {
        setCategoryIds([])
        return
      }
      setCategoryIds(values.filter(item => item !== UNCATEGORIZED))
      return
    }
    setCategoryIds(values)
  }

  const save = async () => {
    if (!note && !taskId) {
      toast.error('请选择关联的转写记录')
      return
    }
    setSaving(true)
    try {
      // 只提交权威 category_ids：[] 表示清空分类（笔记转未分类）
      if (note) {
        await updateNote(note.id, {
          title: title.trim() || '未命名笔记',
          content,
          category_ids: categoryIds,
        })
        toast.success(categoryIds.length > 0 ? '新版本已保存' : '新版本已保存（已转为未分类）')
      } else {
        await createNote({
          task_id: taskId,
          title: title.trim() || '未命名笔记',
          content,
          category_ids: categoryIds,
        })
        toast.success('笔记已创建')
      }
      onSaved()
      onClose()
    } catch (error) {
      console.warn('[note] 保存失败', error)
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white">
      {/* 顶部固定「返回笔记管理」+ 保存（子视图互斥，PRD §5.2） */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b bg-white px-4 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <Button icon={<ArrowLeft className="h-4 w-4" />} onClick={onClose}>
            返回笔记管理
          </Button>
          <span className="truncate text-sm font-medium text-neutral-700">
            {note ? `编辑笔记 · v${note.version}` : '新建笔记'}
          </span>
        </div>
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={saving} onClick={() => void save()}>
            {note ? '保存版本' : '创建'}
          </Button>
        </Space>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block min-w-[240px] flex-1">
            <span className="mb-1 block text-xs text-neutral-500">标题</span>
            <Input value={title} placeholder="笔记标题" onChange={event => setTitle(event.target.value)} />
          </label>
          <label className="block min-w-[240px] flex-1">
            <span className="mb-1 block text-xs text-neutral-500">
              分类（可多选；选「未分类」或清空即提交空数组）
            </span>
            <Select
              mode="multiple"
              allowClear
              className="w-full"
              placeholder="未分类"
              value={categoryIds}
              options={[
                ...options.map(category => ({ value: category.id, label: category.name })),
                { value: UNCATEGORIZED, label: '未分类（清空全部分类）' },
              ]}
              onChange={handleCategoryChange}
              optionRender={option => <span>{option.data.label}</span>}
              dropdownRender={menu => (
                <>
                  {menu}
                  <div className="flex items-center gap-2 border-t border-neutral-100 p-2">
                    <Input
                      size="small"
                      maxLength={64}
                      placeholder="新分类名称"
                      value={newCategoryName}
                      onChange={event => setNewCategoryName(event.target.value)}
                      onPressEnter={() => void addCategory()}
                      onMouseDown={event => event.stopPropagation()}
                    />
                    <Button
                      size="small"
                      icon={<Plus className="h-3 w-3" />}
                      loading={creatingCategory}
                      onMouseDown={event => event.preventDefault()}
                      onClick={() => void addCategory()}
                    >
                      新建分类
                    </Button>
                  </div>
                </>
              )}
            />
          </label>
          {!note && (
            <label className="block min-w-[240px] flex-1">
              <span className="mb-1 block text-xs text-neutral-500">关联转写记录</span>
              <Select
                className="w-full"
                showSearch
                placeholder="选择一条转写记录"
                value={taskId || undefined}
                options={transcriptions.map(item => ({
                  value: item.task_id,
                  label: item.title || item.video_id || item.task_id,
                }))}
                onChange={value => setTaskId(value ?? '')}
              />
            </label>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <span className="text-xs text-neutral-500">已选分类：</span>
          {categoryIds.length === 0 ? (
            <Tag bordered={false}>未分类</Tag>
          ) : (
            categoryIds.map(id => (
              <Tag key={id} bordered={false} color="blue">
                {options.find(category => category.id === id)?.name ?? id}
              </Tag>
            ))
          )}
        </div>

        <div>
          <span className="mb-1 block text-xs text-neutral-500">
            正文（Markdown）· 左侧编辑，右侧实时预览（与转写结果预览同一渲染源）
          </span>
          <div className="grid h-[calc(100vh-300px)] min-h-[420px] grid-cols-1 gap-3 md:grid-cols-2">
            {/* 包一层 div 以便拿到内部原生 textarea 做滚动同步（UX-02） */}
            <div ref={editorBoxRef} className="h-full">
              <Input.TextArea
                value={content}
                className="font-mono"
                style={{ height: '100%', resize: 'none' }}
                placeholder="# 笔记正文"
                onChange={event => setContent(event.target.value)}
              />
            </div>
            {/* 外层保持 overflow-hidden；滚动发生在 SharedMarkdown 自身 overflow-auto 容器 */}
            <div className="min-h-0 overflow-hidden rounded-md border border-neutral-200 bg-white">
              <MarkdownPreview content={content} scrollRef={previewRef} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default NoteEditDrawer
