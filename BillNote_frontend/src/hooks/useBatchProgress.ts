import { useEffect, useRef, useState } from 'react'
import { getBatch } from '@/services/local'
import type { BatchProgress } from '@/types/library'

/** 按 batch_id 轮询批次进度（2s），全部终态后自动停止。 */
export function useBatchProgress(batchId: string | null, interval = 2000) {
  const [progress, setProgress] = useState<BatchProgress | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const stoppedRef = useRef(false)

  useEffect(() => {
    stoppedRef.current = false
    setProgress(null)
    setError(null)
    if (!batchId) return

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    setLoading(true)

    const poll = async () => {
      if (cancelled || stoppedRef.current) return
      try {
        const data = await getBatch(batchId)
        if (cancelled) return
        setProgress(data)
        setError(null)
        if (data.total > 0 && data.success + data.failed >= data.total) {
          stoppedRef.current = true
          setLoading(false)
          return
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '查询批次进度失败')
      } finally {
        if (!cancelled && !stoppedRef.current) {
          timer = setTimeout(poll, interval)
        }
      }
    }

    void poll()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [batchId, interval])

  return { progress, loading, error }
}
