import { useEffect, useState } from 'react'
import { Button, Input, Select } from 'antd'
import { RotateCcw, Search } from 'lucide-react'
import type { TranscriptionQuery } from '@/types/library'

interface HistoryFilterBarProps {
  filters: TranscriptionQuery
  onSubmit: (patch: Partial<TranscriptionQuery>) => void
  onReset: () => void
}

const statusOptions = [
  { value: 'PENDING', label: '排队中' },
  { value: 'PARSING', label: '解析中' },
  { value: 'DOWNLOADING', label: '下载中' },
  { value: 'TRANSCRIBING', label: '转录中' },
  { value: 'SUMMARIZING', label: '总结中' },
  { value: 'FORMATTING', label: '格式化中' },
  { value: 'SAVING', label: '保存中' },
  { value: 'SUCCESS', label: '完成' },
  { value: 'FAILED', label: '失败' },
]

const sourceOptions = [
  { value: 'online', label: '在线' },
  { value: 'offline', label: '本地' },
]

function toIso(value: string): string | undefined {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/** 转写历史筛选行：关键词 / 状态 / 来源 / 时间范围。 */
const HistoryFilterBar = ({ filters, onSubmit, onReset }: HistoryFilterBarProps) => {
  const [keyword, setKeyword] = useState(filters.keyword ?? '')
  const [status, setStatus] = useState<string | undefined>(filters.status || undefined)
  const [sourceType, setSourceType] = useState<string | undefined>(filters.source_type || undefined)
  const [startAt, setStartAt] = useState('')
  const [endAt, setEndAt] = useState('')

  useEffect(() => {
    setKeyword(filters.keyword ?? '')
    setStatus(filters.status || undefined)
    setSourceType(filters.source_type || undefined)
  }, [filters])

  const submit = () => {
    onSubmit({
      keyword: keyword.trim() || undefined,
      status,
      source_type: sourceType,
      start_at: toIso(startAt),
      end_at: toIso(endAt),
      page: 1,
    })
  }

  const reset = () => {
    setKeyword('')
    setStatus(undefined)
    setSourceType(undefined)
    setStartAt('')
    setEndAt('')
    onReset()
  }

  return (
    <div className="flex flex-wrap items-end gap-3 rounded-lg border border-neutral-200 bg-white p-4">
      <label className="flex flex-col gap-1 text-xs text-neutral-500">
        关键词
        <Input
          className="w-52"
          allowClear
          value={keyword}
          placeholder="标题 / 视频 ID / 链接"
          onChange={event => setKeyword(event.target.value)}
          onPressEnter={submit}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-neutral-500">
        状态
        <Select className="w-32" allowClear placeholder="全部" value={status} options={statusOptions} onChange={setStatus} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-neutral-500">
        来源
        <Select className="w-28" allowClear placeholder="全部" value={sourceType} options={sourceOptions} onChange={setSourceType} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-neutral-500">
        开始时间
        <input
          type="datetime-local"
          className="h-8 rounded border border-neutral-300 px-2 text-xs"
          value={startAt}
          onChange={event => setStartAt(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-neutral-500">
        结束时间
        <input
          type="datetime-local"
          className="h-8 rounded border border-neutral-300 px-2 text-xs"
          value={endAt}
          onChange={event => setEndAt(event.target.value)}
        />
      </label>
      <Button type="primary" icon={<Search className="h-4 w-4" />} onClick={submit}>查询</Button>
      <Button icon={<RotateCcw className="h-4 w-4" />} onClick={reset}>重置</Button>
    </div>
  )
}

export default HistoryFilterBar
