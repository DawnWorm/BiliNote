import { useEffect, useState } from 'react'
import { Button, Input, InputNumber, Popconfirm, Select, Switch } from 'antd'
import { Play, RotateCw, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import FilePicker from '@/components/offline/FilePicker'
import UploadQueue, { type UploadItem } from '@/components/offline/UploadQueue'
import BatchProgressPanel from '@/components/offline/BatchProgressPanel'
import { generateLocal, uploadLocalFile } from '@/services/local'
import { useModelStore } from '@/store/modelStore'
import { useLibraryStore } from '@/store/useLibraryStore'
import { noteFormats, noteStyles } from '@/constant/note'
import type { LocalFileRef, LocalGenerateConfig } from '@/types/library'

function makeKey(file: File): string {
  return `${file.name}-${file.size}-${file.lastModified}`
}

/** 离线转写区：文件/目录选择 → 逐文件上传 → 批量提交 → 进度聚合。 */
const OfflineTranscribePage = () => {
  const { loadEnabledModels, modelList } = useModelStore()
  const [items, setItems] = useState<UploadItem[]>([])
  const [batchId, setBatchId] = useState<string | null>(null)
  const [modelName, setModelName] = useState('')
  const [quality, setQuality] = useState<'fast' | 'medium' | 'slow'>('medium')
  const [style, setStyle] = useState('minimal')
  const [formats, setFormats] = useState<string[]>([])
  const [videoUnderstanding, setVideoUnderstanding] = useState(false)
  const [videoInterval, setVideoInterval] = useState(6)
  const [gridSize, setGridSize] = useState<number[]>([2, 2])
  const [extras, setExtras] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    void loadEnabledModels()
  }, [loadEnabledModels])

  useEffect(() => {
    if (!modelName && modelList.length > 0) setModelName(modelList[0].model_name)
  }, [modelList, modelName])

  const updateItem = (key: string, patch: Partial<UploadItem>) => {
    setItems(prev => prev.map(item => item.key === key ? { ...item, ...patch } : item))
  }

  const handlePicked = (files: File[]) => {
    setItems(prev => {
      const existing = new Set(prev.map(item => item.key))
      const additions: UploadItem[] = files
        .filter(file => !existing.has(makeKey(file)))
        .map(file => ({
          key: makeKey(file),
          file,
          name: file.name,
          size: file.size,
          status: 'pending' as const,
          progress: 0,
          error: null,
          url: null,
          path: null,
        }))
      return [...prev, ...additions]
    })
  }

  /** 关闭视频理解时同步移除截图格式，与在线端 CheckboxGroup 的禁用语义保持一致。 */
  const handleVideoUnderstandingChange = (checked: boolean) => {
    setVideoUnderstanding(checked)
    if (!checked) setFormats(prev => prev.filter(item => item !== 'screenshot'))
  }

  const uploadOne = async (item: UploadItem): Promise<LocalFileRef | null> => {
    updateItem(item.key, { status: 'uploading', progress: 0, error: null })
    try {
      const ref = await uploadLocalFile(item.file, percent => updateItem(item.key, { progress: percent }))
      updateItem(item.key, { status: 'uploaded', progress: 100, url: ref.url, path: ref.path })
      return ref
    } catch (error) {
      updateItem(item.key, {
        status: 'failed',
        progress: 0,
        error: error instanceof Error ? error.message : '上传失败',
      })
      return null
    }
  }

  const handleGenerate = async () => {
    if (items.length === 0) {
      toast.error('请先选择本地文件')
      return
    }
    const model = modelList.find(item => item.model_name === modelName)
    if (!model) {
      toast.error('请选择模型')
      return
    }

    const config: LocalGenerateConfig = {
      model_name: model.model_name,
      provider_id: model.provider_id,
      quality,
      style,
      format: formats,
      extras: extras.trim() || undefined,
      video_understanding: videoUnderstanding,
      video_interval: videoUnderstanding ? videoInterval : 0,
      grid_size: videoUnderstanding ? gridSize : [],
      // 截图开关与在线端一致：由格式项驱动，且必须开启视频理解才会真正截取视频帧。
      screenshot: videoUnderstanding && formats.includes('screenshot'),
    }

    setSubmitting(true)
    try {
      const refs: LocalFileRef[] = []
      for (const item of items) {
        if (item.status === 'uploaded' && item.url && item.path) {
          refs.push({ url: item.url, path: item.path, name: item.name, size: item.size })
          continue
        }
        const ref = await uploadOne(item)
        if (ref) refs.push(ref)
      }
      if (refs.length === 0) {
        toast.error('没有可提交的文件')
        return
      }
      const result = await generateLocal(refs, config)
      setBatchId(result.batch_id)
      toast.success(`已提交 ${result.task_ids.length} 个本地转写任务`)
      void useLibraryStore.getState().loadTranscriptions()
    } catch (error) {
      console.error('[offline] 批量提交失败', error)
    } finally {
      setSubmitting(false)
    }
  }

  const handleRetryFailed = () => {
    items.filter(item => item.status === 'failed').forEach(item => { void uploadOne(item) })
  }

  const handleClear = () => {
    setItems([])
    setBatchId(null)
  }

  return (
    <div className="h-full overflow-auto bg-background p-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div>
          <p className="page-kicker">OFFLINE · 本地</p>
          <h1 className="page-title mt-2">离线转写</h1>
          <p className="mt-2 text-xs text-muted-foreground">
            本地文件统一上传到后端后批量转写，无需网络下载。
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3 rounded-lg border border-neutral-200 p-4">
          <FilePicker onFiles={handlePicked} />
          <label className="flex flex-col gap-1 text-xs text-neutral-500">
            模型
            <Select
              className="w-56"
              value={modelName || undefined}
              placeholder="选择模型"
              options={modelList.map(item => ({ value: item.model_name, label: item.model_name }))}
              onChange={setModelName}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-neutral-500">
            风格
            <Select
              className="w-32"
              value={style}
              options={noteStyles.map(item => ({ value: item.value, label: item.label }))}
              onChange={setStyle}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-neutral-500">
            格式
            <Select
              mode="multiple"
              className="w-56"
              value={formats}
              options={noteFormats.map(item => ({
                value: item.value,
                label: item.label,
                // 本地文件没有在线原片链接，link 恒不可用；截图依赖视频理解。
                disabled: item.value === 'link' || (item.value === 'screenshot' && !videoUnderstanding),
              }))}
              onChange={setFormats}
              placeholder="可选"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-neutral-500">
            画质
            <Select
              className="w-28"
              value={quality}
              options={[
                { value: 'fast', label: '快速' },
                { value: 'medium', label: '中庸' },
                { value: 'slow', label: '高质量' },
              ]}
              onChange={setQuality}
            />
          </label>
        </div>

        {/* 与在线端 NoteForm 对齐的视频理解配置 */}
        <div className="rounded-lg border border-neutral-200 p-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <label className="flex items-center gap-2 text-xs text-neutral-600">
              视频理解
              <Switch checked={videoUnderstanding} onChange={handleVideoUnderstandingChange} />
            </label>
            <label className="flex items-center gap-2 text-xs text-neutral-500">
              采样间隔（秒）
              <InputNumber
                min={1}
                max={30}
                disabled={!videoUnderstanding}
                value={videoInterval}
                onChange={value => setVideoInterval(value ?? 6)}
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-neutral-500">
              拼图尺寸（列 × 行）
              <InputNumber
                min={1}
                max={10}
                disabled={!videoUnderstanding}
                value={gridSize[0]}
                onChange={value => setGridSize(prev => [value ?? 2, prev[1]])}
              />
              <span>×</span>
              <InputNumber
                min={1}
                max={10}
                disabled={!videoUnderstanding}
                value={gridSize[1]}
                onChange={value => setGridSize(prev => [prev[0], value ?? 2])}
              />
            </label>
          </div>
          <p className="mt-2 text-xs text-amber-600">
            提示：视频理解需使用多模态模型；开启后可设置采样间隔、拼图尺寸与「原片截图」格式。
          </p>
        </div>

        <label className="block rounded-lg border border-neutral-200 p-4">
          <span className="mb-1 block text-xs text-neutral-500">备注（可在 Prompt 结尾附加自定义说明）</span>
          <Input.TextArea
            rows={3}
            value={extras}
            placeholder="笔记需要罗列出 xxx 关键点…"
            onChange={event => setExtras(event.target.value)}
          />
        </label>

        <UploadQueue
          items={items}
          onRemove={key => setItems(prev => prev.filter(item => item.key !== key))}
          onRetryItem={item => { void uploadOne(item) }}
        />

        <div className="flex items-center justify-between rounded-lg border border-neutral-200 bg-neutral-50 p-3">
          <span className="text-sm text-neutral-600">已选 {items.length} 项</span>
          <div className="flex gap-2">
            <Button icon={<RotateCw className="h-4 w-4" />} onClick={handleRetryFailed}>全部重试</Button>
            {/* R-07 #5：清空前二次确认，取消不执行 */}
            <Popconfirm
              title="确认清空当前上传队列？"
              description="已选文件与本次批次进度都会从页面移除（不影响后端已提交的任务）。"
              okText="清空"
              okButtonProps={{ danger: true }}
              onConfirm={handleClear}
            >
              <Button icon={<Trash2 className="h-4 w-4" />}>清空</Button>
            </Popconfirm>
            <Button type="primary" loading={submitting} icon={<Play className="h-4 w-4" />} onClick={() => void handleGenerate()}>
              开始批量转写
            </Button>
          </div>
        </div>

        <BatchProgressPanel batchId={batchId} />
      </div>
    </div>
  )
}

export default OfflineTranscribePage
