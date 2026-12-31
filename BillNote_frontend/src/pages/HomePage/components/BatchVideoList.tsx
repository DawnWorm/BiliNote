import { Alert, AlertDescription } from '@/components/ui/alert.tsx'
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { ScrollArea } from '@/components/ui/scroll-area.tsx'
import { Loader2 } from 'lucide-react'
import LazyImage from '@/components/LazyImage.tsx'
import type { CollectionResult, CollectionVideoItem } from '@/services/note.ts'

const baseURL = String(import.meta.env.VITE_API_BASE_URL || 'api').replace(/\/$/, '')

const formatDuration = (seconds: number) => {
  if (!seconds || seconds <= 0) return ''
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

interface Props {
  items: CollectionVideoItem[]
  source: CollectionResult | null
  loading: boolean
  error: string | null
  selectedKeys: Set<string>
  maxItems: number
  onToggle: (key: string) => void
  onToggleAll: () => void
}

const BatchVideoList = ({
  items,
  source,
  loading,
  error,
  selectedKeys,
  maxItems,
  onToggle,
  onToggleAll,
}: Props) => {
  if (loading) {
    return (
      <div className="flex h-32 items-center justify-center gap-2 text-sm text-neutral-500">
        <Loader2 className="h-4 w-4 animate-spin" />
        正在拉取合集列表…
      </div>
    )
  }

  if (error) {
    return (
      <Alert variant="warning" className="text-sm">
        <AlertDescription>{error}（如提示风控，请检查「下载配置」中的 B 站 Cookie）</AlertDescription>
      </Alert>
    )
  }

  if (!source) return null

  if (items.length === 0) {
    return (
      <Alert variant="warning" className="text-sm">
        <AlertDescription>该视频不属于任何合集且没有可用分 P</AlertDescription>
      </Alert>
    )
  }

  const allSelected = items.length > 0 && items.every(i => selectedKeys.has(i.key))

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-sm text-neutral-700">
          <Checkbox checked={allSelected} onCheckedChange={onToggleAll} />
          <span>全选</span>
        </label>
        <span className="text-xs text-neutral-500">
          已选 {selectedKeys.size} / {items.length}（单次上限 {maxItems}）
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded bg-primary-light px-2 py-0.5 text-primary">
          {source.source_type === 'ugc_season' ? 'UGC 合集' : '分 P 列表'}
        </span>
        <span className="max-w-[220px] truncate text-neutral-600" title={source.title}>
          {source.title}
        </span>
        {source.truncated && (
          <span className="text-amber-600">共 {source.total} 个，仅展示部分</span>
        )}
      </div>

      {/* Radix ScrollArea 的 Viewport 用 height:100%，必须给固定高度才能正确滚动；
          用 max-h 会被内容撑开，把下方的模型/配置区顶掉 */}
      <ScrollArea className="h-64 w-full rounded-md border border-neutral-200 bg-white">
        <div className="flex flex-col gap-1 p-1.5 pr-3">
          {items.map(item => {
            const checked = selectedKeys.has(item.key)
            return (
              <label
                key={item.key}
                className={`flex cursor-pointer items-center gap-2 rounded-md border p-1.5 transition-colors ${
                  checked ? 'border-primary bg-primary-light/40' : 'border-transparent hover:bg-neutral-50'
                }`}
              >
                <Checkbox checked={checked} onCheckedChange={() => onToggle(item.key)} />
                <LazyImage
                  src={
                    item.cover
                      ? `${baseURL}/image_proxy?url=${encodeURIComponent(item.cover)}`
                      : '/placeholder.png'
                  }
                  alt="封面"
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="line-clamp-1 text-sm text-neutral-800" title={item.title}>
                    {item.title}
                  </span>
                  <span className="text-xs text-neutral-400">
                    {item.bvid}
                    {item.page ? ` · P${item.page}` : ''}
                    {formatDuration(item.duration) ? ` · ${formatDuration(item.duration)}` : ''}
                  </span>
                </div>
              </label>
            )
          })}
        </div>
      </ScrollArea>
    </div>
  )
}

export default BatchVideoList
