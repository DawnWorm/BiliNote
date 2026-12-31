import { useState } from 'react'
import { Button, Space } from 'antd'
import { Copy, ExternalLink, Play } from 'lucide-react'
import toast from 'react-hot-toast'
import { openLocalMedia } from '@/services/media'

interface MediaActionButtonsProps {
  taskId: string
  sourceType?: string | null
  videoUrl?: string | null
  localFilePath?: string | null
  /** 卡片内紧凑展示：仅图标 + tooltip */
  compact?: boolean
}

function isOfflineMedia(sourceType?: string | null, videoUrl?: string | null): boolean {
  if (sourceType === 'offline' || sourceType === 'local') return true
  if (videoUrl?.startsWith('/uploads/')) return true
  return false
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`已复制${label}`)
  } catch {
    toast.error('复制失败，请手动选择文本复制')
  }
}

/**
 * 原视频关联按钮组（在线跳转 / 离线默认播放器 + 复制 URL 或路径）。
 * 笔记管理与转写历史共用同一实现，保证文案与行为一致。
 */
const MediaActionButtons = ({
  taskId,
  sourceType,
  videoUrl,
  localFilePath,
  compact = false,
}: MediaActionButtonsProps) => {
  const [opening, setOpening] = useState(false)
  const offline = isOfflineMedia(sourceType, videoUrl)

  if (offline) {
    if (!localFilePath && !videoUrl?.startsWith('/uploads/')) return null
    const pathToCopy = localFilePath || ''
    const handleOpen = async () => {
      setOpening(true)
      try {
        await openLocalMedia(taskId)
        toast.success('已调用系统默认播放器')
      } catch (error) {
        const msg = (error as { msg?: string; message?: string })?.msg
          || (error instanceof Error ? error.message : '打开失败')
        toast.error(msg)
      } finally {
        setOpening(false)
      }
    }
    return (
      <Space size={compact ? 0 : 'small'} onClick={event => event.stopPropagation()}>
        <Button
          type="text"
          size="small"
          loading={opening}
          icon={<Play className="h-3 w-3" />}
          title="用系统默认播放器打开本地原视频"
          onClick={() => void handleOpen()}
        >
          {compact ? '' : '默认播放器打开'}
        </Button>
        <Button
          type="text"
          size="small"
          icon={<Copy className="h-3 w-3" />}
          title={pathToCopy || '复制本地路径'}
          disabled={!pathToCopy}
          onClick={() => void copyText(pathToCopy, '路径')}
        >
          {compact ? '' : '复制路径'}
        </Button>
      </Space>
    )
  }

  if (!videoUrl || !/^https?:\/\//i.test(videoUrl)) return null
  return (
    <Space size={compact ? 0 : 'small'} onClick={event => event.stopPropagation()}>
      <Button
        type="text"
        size="small"
        icon={<ExternalLink className="h-3 w-3" />}
        title="在浏览器中打开原视频"
        onClick={() => window.open(videoUrl, '_blank', 'noopener,noreferrer')}
      >
        {compact ? '' : '打开原视频'}
      </Button>
      <Button
        type="text"
        size="small"
        icon={<Copy className="h-3 w-3" />}
        title="复制原视频链接"
        onClick={() => void copyText(videoUrl, '链接')}
      >
        {compact ? '' : '复制链接'}
      </Button>
    </Space>
  )
}

export default MediaActionButtons
