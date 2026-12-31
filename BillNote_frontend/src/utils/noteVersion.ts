/**
 * 笔记版本选取的唯一实现（架构 §5.4 / 决策 D8）。
 *
 * 原先 `MarkdownViewer` 多版本时按 `created_at` 排序取最新（PRD §6.2 不一致点 A），
 * 而 `MarkdownPreview` / 详情视图没有选版逻辑，导致同一条笔记三处看到的版本不同。
 * 所有消费方（转写结果预览、编辑实时预览、笔记预览详情、历史查看）统一调用本函数。
 */

/** 参与版本选取的最小字段集：三者均可选，便于同时适配 Note 与前端 Markdown 形态。 */
export interface VersionLike {
  is_current?: boolean | null
  version?: number | null
  created_at?: string | null
}

/**
 * 选取「当前版本」，优先级严格为：
 * 1. `is_current` 为真（后端权威标记）；多个为真时取 `version` 最大者；
 * 2. 否则取 `version` 数值最大者；
 * 3. 否则取 `created_at` 最新者；
 * 4. 入参为空（或全为 null/undefined）时返回 `null`。
 */
export function selectCurrentVersion<T extends VersionLike>(list: readonly T[] | null | undefined): T | null {
  if (!Array.isArray(list) || list.length === 0) return null

  const items = list.filter(Boolean) as T[]
  if (items.length === 0) return null

  const versionOf = (item: T): number => {
    const raw = Number((item as { version?: unknown }).version)
    return Number.isFinite(raw) ? raw : 0
  }
  const timeOf = (item: T): number => {
    const raw = (item as { created_at?: string | null }).created_at
    if (!raw) return 0
    const time = new Date(raw.endsWith('Z') ? raw : `${raw}Z`).getTime()
    return Number.isNaN(time) ? 0 : time
  }
  /** 在同优先级候选里稳定地取「更靠后」的那个。 */
  const pickLatest = (candidates: T[]): T =>
    candidates.reduce((best, item) => {
      const byVersion = versionOf(item) - versionOf(best)
      if (byVersion !== 0) return byVersion > 0 ? item : best
      return timeOf(item) > timeOf(best) ? item : best
    })

  const current = items.filter(item => Boolean((item as { is_current?: unknown }).is_current))
  if (current.length > 0) return pickLatest(current)

  const withVersion = items.filter(item => versionOf(item) > 0)
  if (withVersion.length > 0) return pickLatest(withVersion)

  return pickLatest(items)
}

export default selectCurrentVersion
