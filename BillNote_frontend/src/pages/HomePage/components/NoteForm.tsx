/* NoteForm.tsx ---------------------------------------------------- */
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form.tsx'
import { useEffect,useState } from 'react'
import { useForm, useWatch, FieldErrors } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { v4 as uuidv4 } from 'uuid'

import { Info, Loader2, Plus, UploadCloud } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs.tsx'
import { generateNote, fetchCollectionVideos, type CollectionResult } from '@/services/note.ts'
import BatchVideoList from './BatchVideoList.tsx'
import { uploadFile } from '@/services/upload.ts'
import { useTaskStore } from '@/store/taskStore'
import { useModelStore } from '@/store/modelStore'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip.tsx'
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { noteStyles, noteFormats, videoPlatforms } from '@/constant/note.ts'
import { fetchModels } from '@/services/model.ts'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'

/* -------------------- 校验 Schema -------------------- */
/** 用户粘贴的链接常缺协议头（如 bilibili.com/...），无任何 scheme 时自动补 https:// */
const withScheme = (url: string) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`)

const formSchema = z
  .object({
    video_url: z.string().optional(),
    platform: z.string().nonempty('请选择平台'),
    quality: z.enum(['fast', 'medium', 'slow']),
    screenshot: z.boolean().optional(),
    link: z.boolean().optional(),
    model_name: z.string().nonempty('请选择模型'),
    format: z.array(z.string()).default([]),
    style: z.string().nonempty('请选择笔记生成风格'),
    extras: z.string().optional(),
    video_understanding: z.boolean().optional(),
    video_interval: z.coerce.number().min(1).max(30).default(6).optional(),
    grid_size: z
      .tuple([z.coerce.number().min(1).max(10), z.coerce.number().min(1).max(10)])
      .default([2, 2])
      .optional(),
  })
  .superRefine(({ video_url, platform }, ctx) => {
    if (platform === 'local') {
      if (!video_url) {
        ctx.addIssue({ code: 'custom', message: '本地视频路径不能为空', path: ['video_url'] })
      }
    }
    else {
      if (!video_url) {
        ctx.addIssue({ code: 'custom', message: '视频链接不能为空', path: ['video_url'] })
      }
      else {
        try {
          const url = new URL(withScheme(video_url))
          if (!['http:', 'https:'].includes(url.protocol))
            throw new Error()
        }
        catch {
          ctx.addIssue({ code: 'custom', message: '请输入正确的视频链接', path: ['video_url'] })
        }
      }
    }
  })

export type NoteFormValues = z.infer<typeof formSchema>

/* -------------------- 可复用子组件 -------------------- */
const SectionHeader = ({ title, tip, badge }: { title: string; tip?: string; badge?: string }) => (
  <div className="mb-3 flex items-center justify-between gap-2">
    <div className="flex min-w-0 items-center gap-2">
      <span className="h-3.5 w-1 shrink-0 rounded-full bg-primary" />
      <h2 className="truncate text-sm font-semibold text-foreground">{title}</h2>
      {tip && (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Info className="h-3.5 w-3.5 shrink-0 cursor-pointer text-muted-foreground transition-colors hover:text-primary" />
            </TooltipTrigger>
            <TooltipContent className="text-xs">{tip}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
    </div>
    {badge && (
      <span className="status-pill bg-primary-light text-primary-text shrink-0 text-[11px]">
        {badge}
      </span>
    )}
  </div>
)

const CheckboxGroup = ({
  value = [],
  onChange,
  disabledMap,
}: {
  value?: string[]
  onChange: (v: string[]) => void
  disabledMap: Record<string, boolean>
}) => (
  <div className="grid grid-cols-2 gap-2">
    {noteFormats.map(({ label, value: v }) => {
      const active = value.includes(v)
      const disabled = !!disabledMap[v]
      return (
        <label
          key={v}
          className={cn(
            'flex items-center gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors',
            active
              ? 'border-primary bg-primary-light font-medium text-primary-text'
              : 'border-border bg-card text-foreground hover:bg-accent',
            disabled && 'cursor-not-allowed opacity-50',
          )}
        >
          <Checkbox
            checked={active}
            disabled={disabled}
            onCheckedChange={checked =>
              onChange(checked ? [...value, v] : value.filter(x => x !== v))
            }
          />
          <span className="truncate">{label}</span>
        </label>
      )
    })}
  </div>
)

/* -------------------- 主组件 -------------------- */
const NoteForm = () => {
  const navigate = useNavigate();
  const [isUploading, setIsUploading] = useState(false)
  const [uploadSuccess, setUploadSuccess] = useState(false)

  /* ---- 批量模式状态 ---- */
  const [mode, setMode] = useState<'single' | 'batch'>('single')
  const [batchUrl, setBatchUrl] = useState('')
  const [collection, setCollection] = useState<CollectionResult | null>(null)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [batchSubmitting, setBatchSubmitting] = useState(false)
  const BATCH_MAX_ITEMS = 20

  /* ---- 全局状态 ---- */
  const { addPendingTask, currentTaskId, setCurrentTask, getCurrentTask, retryTask,
    createBatch, attachBatchTask, setBatchItemError } = useTaskStore()
  const { loadEnabledModels, modelList, showFeatureHint, setShowFeatureHint } = useModelStore()

  /* ---- 表单 ---- */
  const form = useForm<NoteFormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      platform: 'bilibili',
      quality: 'medium',
      model_name: modelList[0]?.model_name || '',
      style: 'minimal',
      video_interval: 6,
      grid_size: [2, 2],
      format: [],
    },
  })
  const currentTask = getCurrentTask()

  /* ---- 派生状态（只 watch 一次，提高性能） ---- */
  const platform = useWatch({ control: form.control, name: 'platform' }) as string
  const videoUnderstandingEnabled = useWatch({ control: form.control, name: 'video_understanding' })
  const editing = currentTask && currentTask.id

  const goModelAdd = () => {
    navigate("/settings/model");
  };
  /* ---- 副作用 ---- */
  useEffect(() => {
    loadEnabledModels()

    return
  }, [])
  useEffect(() => {
    if (!currentTask) return
    const { formData } = currentTask

    console.log('currentTask.formData.platform:', formData.platform)

    form.reset({
      platform: formData.platform || 'bilibili',
      video_url: formData.video_url || '',
      model_name: formData.model_name || modelList[0]?.model_name || '',
      style: formData.style || 'minimal',
      quality: formData.quality || 'medium',
      extras: formData.extras || '',
      screenshot: formData.screenshot ?? false,
      link: formData.link ?? false,
      video_understanding: formData.video_understanding ?? false,
      video_interval: formData.video_interval ?? 6,
      grid_size: formData.grid_size ?? [2, 2],
      format: formData.format ?? [],
    })
  }, [
    // 当下面任意一个变了，就重新 reset
    currentTaskId,
    // modelList 用来兜底 model_name
    modelList.length,
    // 还要加上 formData 的各字段，或者直接 currentTask
    currentTask?.formData,
  ])

  /* ---- 帮助函数 ---- */
  const isGenerating = () => !['SUCCESS', 'FAILED', undefined].includes(getCurrentTask()?.status)
  const generating = isGenerating()
  const handleFileUpload = async (file: File, cb: (url: string) => void) => {
    const formData = new FormData()
    formData.append('file', file)
    setIsUploading(true)
    setUploadSuccess(false)

    try {
  
      const  data  = await uploadFile(formData)
        cb(data.url)
        setUploadSuccess(true)
    } catch (err) {
      console.error('上传失败:', err)
      // message.error('上传失败，请重试')
    } finally {
      setIsUploading(false)
    }
  }

  const onSubmit = async (values: NoteFormValues) => {
    console.log('Not even go here')
    const payload: NoteFormValues = {
      ...values,
      video_url:
        values.platform === 'local' ? values.video_url : withScheme(values.video_url || ''),
      provider_id: modelList.find(m => m.model_name === values.model_name)!.provider_id,
      task_id: currentTaskId || '',
    }
    if (currentTaskId) {
      retryTask(currentTaskId, payload)
      return
    }

    // message.success('已提交任务')
    try {
      const data = await generateNote(payload)
      addPendingTask(data.task_id, values.platform, payload)
    } catch (e: any) {
      // 就绪门禁：本地转写模型还没下载好。后端返回 reason='transcriber_model_not_ready'，
      // 引导用户去「设置 → 音频转写配置」下载，而不是留一个静默失败的任务。
      if (e?.data?.reason === 'transcriber_model_not_ready') {
        const downloading = e?.data?.downloading
        toast.error(
          downloading
            ? '转写模型正在下载中，请稍候再提交'
            : '转写模型尚未下载，请先去「音频转写配置」页下载',
        )
        if (!downloading) navigate('/settings/transcriber')
        return
      }
      // 其余错误：axios 拦截器已经弹过 toast，这里只兜底不让 promise 变成未处理 rejection
      console.error('提交任务失败：', e)
    }
  }
  const onInvalid = (errors: FieldErrors<NoteFormValues>) => {
    console.warn('表单校验失败：', errors)
    // message.error('请完善所有必填项后再提交')
  }

  /* ---- 批量：拉取合集/分 P 列表 ---- */
  const handleFetch = async () => {
    if (!batchUrl.trim()) return toast.error('请输入 B 站视频链接')
    setListLoading(true)
    setListError(null)
    setCollection(null)
    setSelectedKeys(new Set())
    try {
      const res = await fetchCollectionVideos(withScheme(batchUrl.trim()))
      setCollection(res)
      setSelectedKeys(new Set(res.items.slice(0, BATCH_MAX_ITEMS).map(i => i.key)))
      if (res.truncated) toast('合集较大，仅展示前若干项', { icon: 'ℹ️' })
      if (res.source_type === 'pages' && res.items.length === 1) {
        toast('该视频不属于任何合集，已按分 P 展开（共 1 个）', { icon: 'ℹ️' })
      }
    } catch (e: any) {
      setListError(e?.msg || e?.message || '拉取失败，请检查链接与 B 站 Cookie')
    } finally {
      setListLoading(false)
    }
  }

  const toggleKey = (key: string) => setSelectedKeys(prev => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  const toggleAll = () => {
    if (!collection) return
    const selectable = collection.items.slice(0, BATCH_MAX_ITEMS).map(i => i.key)
    const allSelected = selectable.length > 0 && selectable.every(k => selectedKeys.has(k))
    setSelectedKeys(allSelected ? new Set() : new Set(selectable))
  }

  /* ---- 批量：提交 ---- */
  const onBatchSubmit = async () => {
    // 手动校验公共配置：不走 form.trigger，避免 schema 的 superRefine 因单条模式的
    // video_url 为空而误判批量提交（批量 URL 由 batchUrl 独立维护）。
    const values = form.getValues()
    if (!values.model_name) return toast.error('请先选择模型')
    if (!values.style) return toast.error('请先选择笔记风格')
    const selected = (collection?.items || []).filter(i => selectedKeys.has(i.key))
    if (!selected.length) return toast.error('请先勾选要生成的视频')
    if (selected.length > BATCH_MAX_ITEMS) {
      return toast.error(`单次最多提交 ${BATCH_MAX_ITEMS} 个视频`)
    }

    const provider = modelList.find(m => m.model_name === values.model_name)
    if (!provider) return toast.error('请先选择有效的模型')

    const batchId = uuidv4()
    createBatch({
      id: batchId,
      source: {
        type: collection!.source_type,
        id: collection!.source_id,
        title: collection!.title,
        url: withScheme(batchUrl.trim()),
      },
      // provider_id 不在表单 schema 中（提交时按 model_name 动态查出），
      // 必须显式存入快照，否则看板重试时缺该必填字段导致 422
      config: { ...values, provider_id: provider.provider_id },
      items: selected.map(i => ({ ...i, taskId: null, submitError: null })),
    })

    setBatchSubmitting(true)
    let succeeded = 0
    let firstTaskId: string | null = null
    let modelNotReady = false
    for (const item of selected) {
      const payload: any = {
        ...values,
        video_url: item.url,
        platform: 'bilibili',
        provider_id: provider.provider_id,
        task_id: '',
      }
      try {
        const { task_id } = await generateNote(payload, true)
        addPendingTask(task_id, 'bilibili', payload, false)
        attachBatchTask(batchId, item.key, task_id)
        if (!firstTaskId) firstTaskId = task_id
        succeeded++
      } catch (e: any) {
        if (e?.data?.reason === 'transcriber_model_not_ready') {
          modelNotReady = true
          setBatchItemError(batchId, item.key, '转写模型未就绪')
          break
        }
        setBatchItemError(batchId, item.key, e?.msg || e?.message || '提交失败')
      }
    }
    setBatchSubmitting(false)
    if (modelNotReady) {
      toast.error('转写模型未就绪，请先在「设置 → 音频转写配置」下载模型')
    } else {
      toast.success(`批次已提交：成功 ${succeeded} / ${selected.length}`)
    }
    // 批量提交不劫持当前预览任务，仅在第一条成功时若当前无任务则显示它
    if (firstTaskId && !getCurrentTask()) setCurrentTask(firstTaskId)
  }

  const handleCreateNew = () => {
    // 🔁 这里清空当前任务状态
    // 比如调用 resetCurrentTask() 或者 navigate 到一个新页面
    setCurrentTask(null)
  }
  const renderFormButton = () => {
    if (mode === 'batch') {
      const disabled = batchSubmitting || selectedKeys.size === 0
      return (
        <Button
          type="button"
          className="w-full"
          disabled={disabled}
          onClick={onBatchSubmit}
        >
          {batchSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {batchSubmitting ? '正在提交…' : `批量生成（${selectedKeys.size}）`}
        </Button>
      )
    }
    const label = generating ? '正在生成…' : editing ? '重新生成' : '生成笔记'

    return (
      <div className="flex gap-2">
        <Button type="submit" className="w-full flex-1" disabled={generating}>
          {generating && <Loader2 className="h-4 w-4 animate-spin" />}
          {label}
        </Button>

        {editing && (
          <Button type="button" variant="outline" className="shrink-0" onClick={handleCreateNew}>
            <Plus className="h-4 w-4" />
            新建笔记
          </Button>
        )}
      </div>
    )
  }

  /* -------------------- 渲染 -------------------- */
  return (
    <div className="h-full w-full">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit, onInvalid)} className="flex flex-col gap-4">
          <div className="flex flex-col gap-4 pb-4">
            {/* 01 · 视频来源 */}
            <section className="rounded-xl border border-border bg-background/70 p-3.5">
              <SectionHeader title="视频来源" tip="支持 B 站、YouTube 等平台，也可上传本地视频" />
              <Tabs value={mode} onValueChange={v => setMode(v as 'single' | 'batch')}>
                <TabsList className="w-full">
                  <TabsTrigger value="single" className="flex-1 text-xs">单条视频</TabsTrigger>
                  <TabsTrigger value="batch" className="flex-1 text-xs">批量（合集/分P）</TabsTrigger>
                </TabsList>

                <TabsContent value="single" className="mt-3 space-y-2.5">
                  <span className="block text-xs font-medium text-muted-foreground">
                    平台与链接
                  </span>
                  <div className="flex items-start gap-2">
                    {/* 平台选择 */}
                    <FormField
                      control={form.control}
                      name="platform"
                      render={({ field }) => (
                        <FormItem>
                          <Select
                            disabled={!!editing}
                            value={field.value}
                            onValueChange={field.onChange}
                          >
                            <FormControl>
                              <SelectTrigger className="w-[104px] shrink-0">
                                <SelectValue />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {videoPlatforms?.map(p => (
                                <SelectItem key={p.value} value={p.value}>
                                  <div className="flex items-center justify-center gap-2">
                                    <div className="h-4 w-4">{p.logo()}</div>
                                    <span>{p.label}</span>
                                  </div>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {/* 链接输入 / 本地路径 */}
                    <FormField
                      control={form.control}
                      name="video_url"
                      render={({ field }) => (
                        <FormItem className="min-w-0 flex-1">
                          <FormControl>
                            <Input
                              disabled={!!editing}
                              placeholder={platform === 'local' ? '本地视频路径' : '粘贴视频链接'}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  {platform === 'local' && (
                    <FormField
                      control={form.control}
                      name="video_url"
                      render={({ field }) => (
                        <FormItem>
                          <div
                            className="hover:border-primary flex h-32 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-dashed-border bg-dashed-bg transition-colors"
                            onDragOver={e => {
                              e.preventDefault()
                              e.stopPropagation()
                            }}
                            onDrop={e => {
                              e.preventDefault()
                              const file = e.dataTransfer.files?.[0]
                              if (file) handleFileUpload(file, field.onChange)
                            }}
                            onClick={() => {
                              const input = document.createElement('input')
                              input.type = 'file'
                              input.accept = 'video/*'
                              input.onchange = e => {
                                const file = (e.target as HTMLInputElement).files?.[0]
                                if (file) handleFileUpload(file, field.onChange)
                              }
                              input.click()
                            }}
                          >
                            {isUploading ? (
                              <p className="text-center text-xs text-primary-text">上传中，请稍候…</p>
                            ) : uploadSuccess ? (
                              <p className="text-center text-xs font-medium text-success">上传成功</p>
                            ) : (
                              <>
                                <UploadCloud className="h-6 w-6 text-primary" />
                                <p className="text-center text-xs font-medium text-foreground">
                                  拖拽视频到这里上传
                                </p>
                                <p className="text-center text-[11px] text-muted-foreground">
                                  或点击选择本地文件
                                </p>
                              </>
                            )}
                          </div>
                        </FormItem>
                      )}
                    />
                  )}

                  {editing && (
                    <p className="text-[11px] text-muted-foreground">
                      已关联当前任务，来源不可修改；可调整下方参数后重新生成。
                    </p>
                  )}
                </TabsContent>

                <TabsContent value="batch" className="mt-3 space-y-2.5">
                  <span className="text-xs font-medium text-muted-foreground">合集链接</span>
                  <Input
                    placeholder="粘贴 B 站视频链接"
                    value={batchUrl}
                    onChange={e => setBatchUrl(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleFetch()
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={handleFetch}
                    disabled={listLoading}
                  >
                    {listLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : '拉取视频列表'}
                  </Button>
                  <BatchVideoList
                    items={collection?.items || []}
                    source={collection}
                    loading={listLoading}
                    error={listError}
                    selectedKeys={selectedKeys}
                    maxItems={BATCH_MAX_ITEMS}
                    onToggle={toggleKey}
                    onToggleAll={toggleAll}
                  />
                </TabsContent>
              </Tabs>
            </section>

            {/* 02 · 生成配置 */}
            <section className="rounded-xl border border-border bg-background/70 p-3.5">
              <SectionHeader title="生成配置" tip="模型与风格共同决定笔记的内容与呈现方式" />
              <div className="space-y-3.5">
              {/* 模型选择 */}
              {modelList.length > 0 ? (
                <FormField
                  control={form.control}
                  name="model_name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs font-medium text-muted-foreground">
                        生成模型
                      </FormLabel>
                      <Select
                        onOpenChange={() => loadEnabledModels()}
                        value={field.value}
                        onValueChange={field.onChange}
                      >
                        <FormControl>
                          <SelectTrigger className="w-full min-w-0">
                            <SelectValue placeholder="选择模型" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {modelList.map(m => (
                            <SelectItem key={m.id} value={m.model_name}>
                              {m.model_name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : (
                <FormItem>
                  <FormLabel className="text-xs font-medium text-muted-foreground">
                    生成模型
                  </FormLabel>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full border-dashed"
                    onClick={goModelAdd}
                  >
                    <Plus className="h-4 w-4" />
                    请先添加模型
                  </Button>
                  <FormMessage />
                </FormItem>
              )}

              {/* 笔记风格 */}
              <FormField
                control={form.control}
                name="style"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs font-medium text-muted-foreground">
                      笔记风格
                    </FormLabel>
                    <Select
                      value={field.value}
                      onValueChange={field.onChange}
                    >
                      <FormControl>
                        <SelectTrigger className="w-full min-w-0">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {noteStyles.map(({ label, value }) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* 笔记格式 */}
              <FormField
                control={form.control}
                name="format"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs font-medium text-muted-foreground">
                      笔记格式
                    </FormLabel>
                    <CheckboxGroup
                      value={field.value}
                      onChange={field.onChange}
                      disabledMap={{
                        link: platform === 'local',
                        screenshot: !videoUnderstandingEnabled,
                      }}
                    />
                    {!videoUnderstandingEnabled && (
                      <p className="text-[11px] text-muted-foreground">
                        「原片截图」需先启用视频理解
                      </p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* 备注 */}
              <FormField
                control={form.control}
                name="extras"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs font-medium text-muted-foreground">
                      备注
                    </FormLabel>
                    <Textarea
                      placeholder="笔记需要罗列出 xxx 关键点…"
                      className="min-h-16 resize-y"
                      {...field}
                    />
                    <FormMessage />
                  </FormItem>
                )}
              />
              </div>
            </section>

            {/* 03 · 视频理解（按需展开） */}
            <section className="rounded-xl border border-border bg-background/70 p-3.5">
              <SectionHeader
                title="视频理解"
                tip="将视频截图发给多模态模型辅助分析"
                badge={videoUnderstandingEnabled ? '已启用' : undefined}
              />
              <FormField
                control={form.control}
                name="video_understanding"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-foreground">启用画面分析</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          抽帧拼图辅助理解画面
                        </p>
                      </div>
                      <Checkbox
                        checked={!!field.value}
                        onCheckedChange={v => field.onChange(v === true)}
                      />
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {videoUnderstandingEnabled && (
                <div className="mt-3 space-y-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    {/* 采样间隔 */}
                    <FormField
                      control={form.control}
                      name="video_interval"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs font-medium text-muted-foreground">
                            采样间隔（秒）
                          </FormLabel>
                          <FormControl>
                            <Input type="number" min={1} max={30} {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {/* 拼图大小 */}
                    <FormField
                      control={form.control}
                      name="grid_size"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs font-medium text-muted-foreground">
                            拼图尺寸
                          </FormLabel>
                          <div className="flex items-center gap-1.5">
                            <Input
                              type="number"
                              min={1}
                              max={10}
                              value={field.value?.[0] || 3}
                              onChange={e => field.onChange([+e.target.value, field.value?.[1] || 3])}
                              className="min-w-0 flex-1 px-2"
                            />
                            <span className="text-xs text-muted-foreground">×</span>
                            <Input
                              type="number"
                              min={1}
                              max={10}
                              value={field.value?.[1] || 3}
                              onChange={e => field.onChange([field.value?.[0] || 3, +e.target.value])}
                              className="min-w-0 flex-1 px-2"
                            />
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <p className="flex items-start gap-1.5 rounded-md bg-primary-light px-2.5 py-2 text-[11px] leading-relaxed text-primary-text">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>视频理解需使用多模态模型，否则无法读取截图。</span>
                  </p>
                </div>
              )}
            </section>
          </div>

          {/* 吸底操作栏 */}
          <div className="sticky bottom-0 -mx-4 -mb-4 border-t border-border bg-card/95 px-4 py-3 backdrop-blur">
            {renderFormButton()}
          </div>
        </form>
      </Form>
    </div>
  )
}

export default NoteForm
