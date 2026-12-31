import { useState, useEffect, useMemo, useRef, memo, FC } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button.tsx'
import { ArrowRight, ListTree, Pencil } from 'lucide-react'
import { toast } from 'react-hot-toast'
import Error from '@/components/Lottie/error.tsx'
import Loading from '@/components/Lottie/Loading.tsx'
import Idle from '@/components/Lottie/Idle.tsx'
import StepBar from '@/pages/HomePage/components/StepBar.tsx'
import { ScrollArea } from '@/components/ui/scroll-area.tsx'
import { useTaskStore, type Markdown } from '@/store/taskStore'
import { noteStyles } from '@/constant/note.ts'
import { MarkdownHeader } from '@/pages/HomePage/components/MarkdownHeader.tsx'
import TranscriptViewer from '@/pages/HomePage/components/transcriptViewer.tsx'
import MarkmapEditor from '@/pages/HomePage/components/MarkmapComponent.tsx'
import ChatPanel from '@/pages/HomePage/components/ChatPanel.tsx'
import VideoBanner from '@/pages/HomePage/components/VideoBanner.tsx'
import SharedMarkdown, { getMarkdownBaseURL } from '@/components/notes/SharedMarkdown.tsx'
import NoteToc from '@/components/notes/NoteToc.tsx'
import { selectCurrentVersion } from '@/utils/noteVersion.ts'

interface MarkdownViewerProps {
  content: string | Markdown[]
  status: 'idle' | 'loading' | 'success' | 'failed'
}

const steps = [
  { label: '解析链接', key: 'PARSING' },
  { label: '下载音频', key: 'DOWNLOADING' },
  { label: '转写文字', key: 'TRANSCRIBING' },
  { label: '总结内容', key: 'SUMMARIZING' },
  { label: '保存完成', key: 'SUCCESS' },
]

/**
 * 转写结果预览区（R-03 / R-04）。本轮改动：
 * 1. 渲染管线整体迁入 `SharedMarkdown`（全站唯一渲染源），与编辑实时预览、
 *    笔记预览详情三处逐字一致（PRD §6.2 不一致点 B）；
 * 2. 多版本「当前版本」选取改用 `selectCurrentVersion`（is_current → 最高 version
 *    → 最新 created_at），弃用原先仅按 created_at 取最新的本地逻辑（不一致点 A）；
 * 3. 工具栏新增「去编辑」按钮，跳转笔记管理的覆盖式编辑视图（R-03）。
 * 工具栏、转写/问答面板、布局与滚动容器按架构 §5.4 留在本文件。
 */
const MarkdownViewer: FC<MarkdownViewerProps> = memo(({ status }) => {
  const [copied, setCopied] = useState(false)
  const [currentVerId, setCurrentVerId] = useState<string>('')
  const [selectedContent, setSelectedContent] = useState<string>('')
  const [modelName, setModelName] = useState<string>('')
  const [style, setStyle] = useState<string>('')
  const [createTime, setCreateTime] = useState<string>('')
  // 图片相对路径修补基址：三处预览统一由 getMarkdownBaseURL() 提供
  const baseURL = getMarkdownBaseURL()
  const navigate = useNavigate()
  const getCurrentTask = useTaskStore.getState().getCurrentTask
  const currentTask = useTaskStore(state => state.getCurrentTask())
  const taskStatus = currentTask?.status || 'PENDING'
  const retryTask = useTaskStore.getState().retryTask
  const versions: Markdown[] | null = Array.isArray(currentTask?.markdown)
    ? (currentTask!.markdown as Markdown[])
    : null
  const isMultiVersion = versions !== null
  const [showTranscribe, setShowTranscribe] = useState(false)
  const [showChat, setShowChat] = useState<false | 'half' | 'full'>(false)
  const [viewMode, setViewMode] = useState<'map' | 'preview'>('preview')
  const [showToc, setShowToc] = useState(true)
  const markdownRootRef = useRef<HTMLDivElement | null>(null)

  /**
   * 当前版本：is_current 优先，其次最高 version，最后最新 created_at。
   * 与编辑实时预览、笔记预览详情共用同一函数，保证三处默认落在同一版本。
   */
  const currentVersion = useMemo(
    () => (versions ? selectCurrentVersion(versions) : null),
    [versions, currentTask?.id],
  )

  // 任务 / 状态变化时同步工具栏元信息与正文
  useEffect(() => {
    if (!currentTask) return

    if (!isMultiVersion) {
      setCurrentVerId('') // 清空旧版本 ID
      setModelName(currentTask.formData.model_name)
      setStyle(currentTask.formData.style ?? '')
      setCreateTime(currentTask.createdAt)
      setSelectedContent((currentTask?.markdown as string) ?? '')
    } else if (currentVersion) {
      setCurrentVerId(currentVersion.ver_id)
    }
  }, [currentTask?.id, taskStatus, currentVersion])

  // 多版本形态：按选中的 ver_id 解析正文（用户可在工具栏回看历史版本）
  useEffect(() => {
    if (!currentTask || !isMultiVersion) return

    const currentVer =
      versions?.find(item => item.ver_id === currentVerId) ?? currentVersion ?? undefined
    if (currentVer) {
      setModelName(currentVer.model_name)
      setStyle(currentVer.style)
      setCreateTime(currentVer.created_at || '')
      setSelectedContent(currentVer.content)
    }
  }, [currentVerId, currentTask?.id, currentVersion])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(selectedContent)
      setCopied(true)
      toast.success('已复制到剪贴板')
      setTimeout(() => setCopied(false), 2000)
    } catch (e) {
      toast.error('复制失败')
    }
  }
  const handleDownload = () => {
    const task = getCurrentTask()
    const name = task?.audioMeta.title || 'note'
    const blob = new Blob([selectedContent], { type: 'text/markdown;charset=utf-8' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `${name}.md`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  /**
   * 「去编辑」（R-03）：统一按 task_id 进入，由笔记管理页解析现有笔记，无笔记则新建。
   *
   * 不能用 `currentVersion.ver_id` 作 note_id：新生成任务的前端版本 id 是
   * 合成的 `${task.id}-${uuidv4()}`（见 taskStore.updateTaskContent），并非后端
   * `notes.id`，当作 note_id 请求会 404。task_id 始终等于后端 transcription_records
   * / notes 的逻辑主键，故统一以它定位。
   */
  const handleGoEdit = () => {
    const taskId = currentTask?.id
    if (!taskId) {
      toast.error('当前没有可编辑的笔记')
      return
    }
    navigate(`/notes?view=edit&task_id=${encodeURIComponent(taskId)}`)
  }

  if (status === 'loading') {
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center space-y-4 text-neutral-500">
        <StepBar steps={steps} currentStep={taskStatus} />
        <Loading className="h-5 w-5" />
        <div className="text-center text-sm">
          <p className="text-lg font-bold">正在生成笔记，请稍候…</p>
          <p className="mt-2 text-xs text-neutral-500">这可能需要几秒钟时间，取决于视频长度</p>
        </div>
      </div>
    )
  }

  if (status === 'idle') {
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center space-y-3 text-neutral-500">
        <Idle />
        <div className="dashed-panel px-8 py-5 text-center">
          <p className="text-base font-semibold text-foreground">
            输入视频链接并点击「生成笔记」
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            支持哔哩哔哩、YouTube、抖音等视频平台
          </p>
        </div>
      </div>
    )
  }

  if (status === 'failed' && !isMultiVersion) {
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center gap-4 space-y-3">
        <Error />
        <div className="text-center">
          <p className="text-lg font-bold text-red-500">笔记生成失败</p>
          <p className="mt-2 mb-2 text-xs text-red-400">请检查后台或稍后再试</p>

          <Button onClick={() => retryTask(currentTask.id)} size="lg">
            重试
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden">
      <MarkdownHeader
        currentTask={currentTask}
        isMultiVersion={isMultiVersion}
        currentVerId={currentVerId}
        setCurrentVerId={setCurrentVerId}
        modelName={modelName}
        style={style}
        noteStyles={noteStyles}
        onCopy={handleCopy}
        onDownload={handleDownload}
        createAt={createTime}
        showTranscribe={showTranscribe}
        setShowTranscribe={setShowTranscribe}
        showChat={showChat}
        setShowChat={setShowChat}
        viewMode={viewMode}
        setViewMode={setViewMode}
        extraActions={
          <>
            <Button
              onClick={() => setShowToc(value => !value)}
              variant={showToc ? 'secondary' : 'ghost'}
              size="sm"
              className="h-8 px-2"
              title={showToc ? '隐藏目录' : '显示目录'}
            >
              <ListTree className="mr-1.5 h-4 w-4" />
              <span className="text-sm">目录</span>
            </Button>
            <Button
              onClick={handleGoEdit}
              variant="ghost"
              size="sm"
              className="h-8 px-2"
              title="在笔记管理中编辑这条笔记"
            >
              <Pencil className="mr-1.5 h-4 w-4" />
              <span className="text-sm">去编辑</span>
            </Button>
          </>
        }
      />

      {viewMode === 'map' ? (
        <div className="flex w-full flex-1 overflow-hidden bg-background">
          <div className={'w-full'}>
            <MarkmapEditor
              value={selectedContent}
              onChange={() => {}}
              height="100%" // 根据需求可以设定百分比或固定高度
              title={currentTask?.audioMeta?.title || '思维导图'}
            />
          </div>
        </div>
      ) : (
        <div className="flex flex-1 overflow-hidden bg-background py-2">
          {selectedContent && selectedContent !== 'loading' && selectedContent !== 'empty' ? (
            <>
              {showChat === 'full' && currentTask ? (
                <div className="h-full w-full">
                  <ChatPanel taskId={currentTask.id} mode="full" onModeChange={setShowChat} />
                </div>
              ) : (
              <>
              <div className="flex min-w-0 flex-1">
                <ScrollArea className="min-w-0 flex-1">
                  <div className="px-2">
                    <VideoBanner
                      audioMeta={currentTask?.audioMeta}
                      videoUrl={currentTask?.formData?.video_url}
                    />
                  </div>
                  {/* 唯一渲染源：与编辑实时预览、笔记预览详情逐字一致 */}
                  <SharedMarkdown
                    content={selectedContent}
                    baseURL={baseURL}
                    className="px-2"
                    rootRef={markdownRootRef}
                  />
                </ScrollArea>
                {showToc && (
                  <NoteToc content={selectedContent} markdownRootRef={markdownRootRef} />
                )}
              </div>
              {showTranscribe && (
                <div className={'ml-2 w-2/4'}>
                  <TranscriptViewer />
                </div>
              )}
              {/* 侧边问答模式：markdown + ChatPanel 各占一半 */}
              {showChat === 'half' && currentTask && (
                <div className="ml-2 h-full w-1/2 shrink-0">
                  <ChatPanel taskId={currentTask.id} mode="half" onModeChange={setShowChat} />
                </div>
              )}
              </>
              )}
            </>
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <div className="w-[300px] flex-col justify-items-center">
                <div className="bg-primary-light mb-4 flex h-16 w-16 items-center justify-center rounded-full">
                  <ArrowRight className="text-primary h-8 w-8" />
                </div>
                <p className="mb-2 text-neutral-600">输入视频链接并点击"生成笔记"按钮</p>
                <p className="text-xs text-neutral-500">支持哔哩哔哩、YouTube等视频网站</p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

MarkdownViewer.displayName = 'MarkdownViewer'

export default MarkdownViewer
