import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Input, Modal, Pagination, Spin, Tag } from 'antd'
import { CheckSquare, Download, History, Plus, Search, X } from 'lucide-react'
import toast from 'react-hot-toast'
import BatchExportDialog from '@/components/notes/BatchExportDialog'
import ExportHistoryDialog from '@/components/notes/ExportHistoryDialog'
import CategorySidebar from '@/components/notes/CategorySidebar'
import NoteCard from '@/components/notes/NoteCard'
import NoteEditDrawer from '@/components/notes/NoteEditDrawer'
import NotePreviewView from '@/components/notes/NotePreviewView'
import { triggerExportDownload, type ExportJob } from '@/services/export'
import { getNote, listNoteVersions, listNotes, removeNote } from '@/services/note'
import { useLibraryStore } from '@/store/useLibraryStore'
import { formatDateTime, UNCATEGORIZED } from '@/types/library'
import type { Note } from '@/types/library'

/**
 * 笔记管理区（R-01 / R-05）：分类侧栏 + 笔记卡片列表 + 覆盖式子视图。
 *
 * 子视图导航（架构决策 D4 / D5）：用 query 参数而非子路由——
 * `?view=list|edit|preview&note_id=xxx`（新建无笔记时 `?view=edit&task_id=xxx`）。
 * 本组件常驻不卸载：编辑/预览渲染时整体替换右侧主区（无 Modal 遮罩），
 * 进入子视图前把列表滚动位置快照进 ref，返回列表时在 useLayoutEffect 回填；
 * 分类多选筛选态存于 useLibraryStore，天然保持。刷新停留在子视图（URL 重建）。
 */
const NoteLibraryPage = () => {
  const notes = useLibraryStore(state => state.notes)
  const noteTotal = useLibraryStore(state => state.noteTotal)
  const categories = useLibraryStore(state => state.categories)
  const transcriptions = useLibraryStore(state => state.transcriptions)
  const filters = useLibraryStore(state => state.filters.notes)
  const loading = useLibraryStore(state => state.loading)
  const selectedCategoryIds = useLibraryStore(state => state.selectedCategoryIds)
  const loadNotes = useLibraryStore(state => state.loadNotes)
  const loadCategories = useLibraryStore(state => state.loadCategories)
  const loadTranscriptions = useLibraryStore(state => state.loadTranscriptions)
  const setNoteFilters = useLibraryStore(state => state.setNoteFilters)
  const setSelectedCategoryIds = useLibraryStore(state => state.setSelectedCategoryIds)

  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const view = searchParams.get('view')
  const noteIdParam = searchParams.get('note_id')
  const taskIdParam = searchParams.get('task_id')
  const inSubView = view === 'edit' || view === 'preview'

  const [keyword, setKeyword] = useState(filters.keyword ?? '')
  const [uncategorizedCount, setUncategorizedCount] = useState(0)
  const [versionNote, setVersionNote] = useState<Note | null>(null)
  const [versions, setVersions] = useState<Note[]>([])
  // 子视图数据：note_id → getNote；task_id（去编辑且尚无笔记）→ 新建种子
  const [subNote, setSubNote] = useState<Note | null>(null)
  const [subLoading, setSubLoading] = useState(false)
  // D5：进入子视图前的列表滚动快照（组件不卸载，ref 即可存活）
  const mainRef = useRef<HTMLDivElement | null>(null)
  const listScrollRef = useRef(0)
  // 批量导出：勾选态按 task_id 保留，切换分类不清空（支持跨分类多选）
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([])
  const [exportOpen, setExportOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [exportJob, setExportJob] = useState<ExportJob | null>(null)
  const notePage = filters.page ?? 1
  const notePageSize = filters.page_size ?? 20

  const refreshUncategorized = async () => {
    try {
      const page = await listNotes({ category_ids: [UNCATEGORIZED], page: 1, page_size: 1 })
      setUncategorizedCount(page.total)
    } catch (error) {
      console.warn('[notes] 统计未分类失败', error)
    }
  }

  useEffect(() => {
    void loadCategories()
    void loadTranscriptions({ page: 1, page_size: 200 })
    void refreshUncategorized()
  }, [loadCategories, loadTranscriptions])

  // 多选分类变化 → 重新加载列表（loadNotes 内部自动带上 selectedCategoryIds）
  useEffect(() => {
    void loadNotes({ page: 1 })
  }, [selectedCategoryIds, loadNotes])

  // 删除末页最后一条时自动回退一页，避免停在空白页
  useEffect(() => {
    if (!loading && notes.length === 0 && noteTotal > 0 && notePage > 1) {
      void loadNotes({ page: notePage - 1 })
    }
  }, [loading, notes.length, noteTotal, notePage, loadNotes])

  const refreshAll = async () => {
    await Promise.all([loadNotes(), loadCategories(), refreshUncategorized()])
  }

  const search = () => {
    setNoteFilters({ keyword: keyword.trim() || undefined, page: 1 })
    void loadNotes({ keyword: keyword.trim() || undefined, page: 1 })
  }

  /** 进入子视图前快照滚动位置（D5）。 */
  const enterSubView = (path: string) => {
    listScrollRef.current = mainRef.current?.scrollTop ?? 0
    navigate(path)
  }

  const goList = () => navigate('/notes')

  // 返回列表时用快照回填滚动（notes 重新加载后高度就绪，再回填一次）
  useLayoutEffect(() => {
    if (!inSubView && mainRef.current && listScrollRef.current > 0) {
      mainRef.current.scrollTop = listScrollRef.current
    }
  }, [inSubView, notes.length])

  // 子视图数据解析（跨页「去编辑」/刷新重建时 URL 是唯一来源）
  useEffect(() => {
    if (!inSubView) {
      setSubNote(null)
      return
    }

    // A) 无 note_id：新建（无 task_id）或「去编辑」按 task_id 进入——
    //    先按任务解析是否已有笔记；有则直接编辑现有笔记，无则保持新建模式
    //    （NoteEditDrawer 会通过 taskSeedId 用该 task_id 创建首条笔记）。
    if (!noteIdParam) {
      if (!taskIdParam) {
        setSubNote(null)
        setSubLoading(false)
        return
      }
      let cancelled = false
      setSubLoading(true)
      listNotes({ task_id: taskIdParam, page_size: 1 })
        .then(res => {
          if (!cancelled) setSubNote(res.items?.[0] ?? null)
        })
        .catch(error => {
          if (cancelled) return
          console.warn('[notes] 按 task_id 解析笔记失败，保持新建模式', error)
          setSubNote(null)
        })
        .finally(() => {
          if (!cancelled) setSubLoading(false)
        })
      return () => {
        cancelled = true
      }
    }

    // B) 有 note_id：按版本行 id 拉取。失败时用列表数据降级，仍无则提示并回列表。
    let cancelled = false
    setSubLoading(true)
    getNote(noteIdParam)
      .then(note => {
        if (!cancelled) setSubNote(note)
      })
      .catch(error => {
        if (cancelled) return
        console.warn('[notes] 按 note_id 拉取失败，降级用列表数据', error)
        const fallback = notes.find(item => item.id === noteIdParam) ?? null
        setSubNote(fallback)
        if (!fallback) {
          toast.error('笔记不存在或已被删除')
          goList()
        }
      })
      .finally(() => {
        if (!cancelled) setSubLoading(false)
      })
    return () => {
      cancelled = true
    }
    // notes 仅作降级数据源，不随其刷新重拉子视图
  }, [inSubView, noteIdParam, taskIdParam])

  const openCreate = () => enterSubView('/notes?view=edit')

  const openEdit = (note: Note) => enterSubView(`/notes?view=edit&note_id=${encodeURIComponent(note.id)}`)

  const openPreview = (note: Note) =>
    enterSubView(`/notes?view=preview&note_id=${encodeURIComponent(note.id)}`)

  const openVersions = async (note: Note) => {
    try {
      const list = await listNoteVersions(note.id)
      setVersions(list)
      setVersionNote(note)
    } catch (error) {
      console.warn('[notes] 加载版本失败', error)
    }
  }

  const deleteNote = async (note: Note) => {
    try {
      await removeNote(note.id)
      toast.success('笔记已删除')
      await refreshAll()
    } catch (error) {
      console.warn('[notes] 删除失败', error)
    }
  }

  const toggleSelect = (note: Note) => {
    setSelectedTaskIds(prev =>
      prev.includes(note.task_id)
        ? prev.filter(id => id !== note.task_id)
        : [...prev, note.task_id],
    )
  }

  const selectCurrentPage = () => {
    setSelectedTaskIds(prev => Array.from(new Set([...prev, ...notes.map(note => note.task_id)])))
  }

  const scopeLabel = selectedCategoryIds.length === 0
    ? '全部分类'
    : selectedCategoryIds
        .map(id => (id === UNCATEGORIZED ? '未分类' : categories.find(category => category.id === id)?.name ?? id))
        .join('、')

  /** note.category_ids → 分类名数组；legacy 行退化为单 category_id。 */
  const categoryNamesOf = (note: Note): string[] => {
    const ids = note.category_ids?.length
      ? note.category_ids
      : note.category_id
        ? [note.category_id]
        : []
    return ids.map(id => categories.find(category => category.id === id)?.name ?? id)
  }

  // ---- 覆盖式编辑视图（无遮罩，整体替换主区；文件名保留 NoteEditDrawer，D10）----
  if (view === 'edit') {
    return (
      <div className="h-full overflow-hidden bg-white">
        {subLoading ? (
          <div className="flex h-full items-center justify-center">
            <Spin />
          </div>
        ) : (
          <NoteEditDrawer
            open
            note={subNote}
            categories={categories}
            transcriptions={transcriptions}
            taskSeedId={taskIdParam}
            onClose={goList}
            onSaved={() => {
              void refreshAll()
            }}
            onCategoryCreated={() => {
              void loadCategories()
            }}
          />
        )}
      </div>
    )
  }

  // ---- 覆盖式预览详情视图（R-05）----
  if (view === 'preview') {
    const previewNote = subNote ?? notes.find(item => item.id === noteIdParam) ?? null
    return (
      <div className="h-full overflow-hidden bg-white">
        {subLoading || !previewNote ? (
          <div className="flex h-full items-center justify-center">
            {subLoading ? <Spin /> : <span className="text-sm text-neutral-400">笔记不存在或已被删除</span>}
          </div>
        ) : (
          <NotePreviewView
            note={previewNote}
            categories={categories}
            onBack={goList}
            onEdit={item => navigate(`/notes?view=edit&note_id=${encodeURIComponent(item.id)}`)}
          />
        )}
      </div>
    )
  }

  // ---- 列表主视图（无 view 参数即 list）----
  return (
    <div className="flex h-full overflow-hidden bg-neutral-50">
      <CategorySidebar
        categories={categories}
        selectedIds={selectedCategoryIds}
        uncategorizedCount={uncategorizedCount}
        onSelect={ids => {
          setSelectedCategoryIds(ids)
        }}
        onChanged={() => {
          void refreshAll()
        }}
      />
      <div ref={mainRef} className="min-w-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="page-kicker">LIBRARY · 知识库</p>
              <h1 className="page-title mt-2">笔记管理</h1>
              <p className="mt-2 text-xs text-muted-foreground">共 {noteTotal} 条当前版本笔记</p>
            </div>
            <div className="flex gap-2">
              <Input
                allowClear
                className="w-64"
                placeholder="搜索标题或正文"
                value={keyword}
                onChange={event => setKeyword(event.target.value)}
                onPressEnter={search}
              />
              <Button icon={<Search className="h-4 w-4" />} onClick={search}>查询</Button>
              {exportJob?.status === 'SUCCESS' && exportJob.file_url && (
                <Button
                  icon={<Download className="h-4 w-4" />}
                  title={`上次导出：${exportJob.total} 篇笔记、${exportJob.screenshots} 张截图`}
                  onClick={() => triggerExportDownload(exportJob.export_id)}
                >
                  下载上次导出
                </Button>
              )}
              <Button icon={<History className="h-4 w-4" />} onClick={() => setHistoryOpen(true)}>
                导出历史
              </Button>
              <Button
                icon={selectionMode ? <X className="h-4 w-4" /> : <CheckSquare className="h-4 w-4" />}
                type={selectionMode ? 'primary' : 'default'}
                onClick={() => setSelectionMode(value => !value)}
              >
                {selectionMode ? '退出选择' : '批量导出'}
              </Button>
              <Button type="primary" icon={<Plus className="h-4 w-4" />} onClick={openCreate}>新建笔记</Button>
            </div>
          </div>

          {selectionMode && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary-light px-4 py-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-3">
                <Tag color="blue" bordered={false} className="m-0 px-2 py-0.5 font-medium" aria-live="polite">
                  已选 {selectedTaskIds.length} 篇
                </Tag>
                <span className="text-xs text-muted-foreground">范围：{scopeLabel}（跨分类/跨页保留）</span>
                <Button type="link" size="small" onClick={selectCurrentPage}>全选当前页</Button>
                <Button
                  type="link"
                  size="small"
                  disabled={selectedTaskIds.length === 0}
                  onClick={() => setSelectedTaskIds([])}
                >
                  清空选择
                </Button>
              </div>
              <Button
                type="primary"
                size="small"
                icon={<Download className="h-4 w-4" />}
                disabled={selectedTaskIds.length === 0}
                onClick={() => setExportOpen(true)}
              >
                导出选中（{selectedTaskIds.length}）
              </Button>
            </div>
          )}

          {notes.length === 0 ? (
            <div className="rounded-lg border border-dashed border-neutral-200 p-12 text-center text-sm text-neutral-400">
              {loading ? '加载中…' : '该分类下暂无笔记'}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {notes.map(note => (
                <NoteCard
                  key={note.id}
                  note={note}
                  categoryNames={categoryNamesOf(note)}
                  onPreview={openPreview}
                  onEdit={openEdit}
                  onDelete={item => {
                    void deleteNote(item)
                  }}
                  onVersions={item => {
                    void openVersions(item)
                  }}
                  selectionMode={selectionMode}
                  selected={selectedTaskIds.includes(note.task_id)}
                  onToggleSelect={toggleSelect}
                />
              ))}
            </div>
          )}

          {noteTotal > 0 && (
            <div className="flex justify-end pt-2">
              <Pagination
                current={notePage}
                pageSize={notePageSize}
                total={noteTotal}
                showSizeChanger={false}
                showTotal={count => `共 ${count} 篇`}
                onChange={page => void loadNotes({ page })}
              />
            </div>
          )}
        </div>
      </div>

      <BatchExportDialog
        open={exportOpen}
        selectedTaskIds={selectedTaskIds}
        initialJob={
          exportJob?.status === 'PENDING' || exportJob?.status === 'RUNNING'
            ? exportJob
            : null
        }
        onCancel={() => setExportOpen(false)}
        onJobChange={setExportJob}
        onOpenHistory={() => {
          setExportOpen(false)
          setHistoryOpen(true)
        }}
      />

      <ExportHistoryDialog open={historyOpen} onCancel={() => setHistoryOpen(false)} />

      <Modal
        title={versionNote ? `${versionNote.title ?? '笔记'} · 版本列表` : '版本列表'}
        open={versionNote !== null}
        onCancel={() => setVersionNote(null)}
        footer={null}
        width={560}
      >
        <ul className="space-y-2">
          {versions.map(version => (
            <li key={version.id} className="rounded border border-neutral-100 px-3 py-2 text-xs">
              <div className="flex justify-between">
                <span className="font-medium">
                  v{version.version} {version.is_current && '(当前)'}
                </span>
                <span className="text-neutral-400">{formatDateTime(version.created_at)}</span>
              </div>
              <div className="mt-1 line-clamp-2 text-neutral-500">{version.content}</div>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  )
}

export default NoteLibraryPage
