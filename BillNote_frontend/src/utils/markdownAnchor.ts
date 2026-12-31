/**
 * Markdown 目录锚点的公共工具。
 *
 * LLM 生成的目录与正文 heading 的 slug 经常不一致（双井号、括号后缀、中文标点、
 * 编号前缀等），这里统一负责：锚点解码与归一化、目标解析、滚动定位、滚动容器探测。
 * `SharedMarkdown`（正文里的目录链接）与 `NoteToc`（侧边固定目录）共用同一套实现，
 * 保证从任何入口点目录都跳到相同位置。
 */

/** 非法百分号序列不抛错的 decode。 */
export function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** 归一化：NFKC + 小写 + 去掉一切非字母数字（中英文标点、空白、markdown 记号）。 */
export function normalizeAnchor(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** 找到 el 自身或最近的可滚动祖先（Radix ScrollArea 的 viewport 也走这条路径）。 */
export function getScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let node = el
  while (node && node !== document.body) {
    const { overflowY } = getComputedStyle(node)
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight + 4
    ) {
      return node
    }
    node = node.parentElement
  }
  return null
}

/** heading 上的 `scroll-m-20` = 5rem，跳转留同样顶部间距。 */
const ANCHOR_TOP_OFFSET = 80

/** 在正确的滚动容器上按偏移滚动，避开 ScrollArea 内 display:table 包装的坑。 */
export function scrollToAnchorTarget(target: HTMLElement) {
  const scroller = getScrollContainer(target)
  if (!scroller) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return
  }
  const top =
    target.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top +
    scroller.scrollTop -
    ANCHOR_TOP_OFFSET
  scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
}

/**
 * 在 markdown 根节点内解析锚点目标。
 * 打分：0 全等 / 1 前缀 / 2 包含 / 3 被包含；同分取文本最短（最具体）。
 * 先只扫 heading，再扫正文短文本块——防止目录自身的 li/p 把跳转抢走。
 */
export function resolveAnchorTarget(scope: HTMLElement | null, rawId: string): HTMLElement | null {
  // 浏览器原生 id 语义；多处 markdown 实例并存时优先本篇
  const byId = document.getElementById(rawId)
  if (byId && (!scope || scope.contains(byId))) return byId
  if (byId) return byId

  const search = normalizeAnchor(rawId)
  if (!search) return null

  const root: ParentNode = scope ?? document

  const pick = (list: HTMLElement[]): HTMLElement | null => {
    let best: { el: HTMLElement; score: number; len: number } | null = null
    for (const el of list) {
      const text = normalizeAnchor(el.textContent || '')
      if (!text) continue
      let score: number
      if (text === search) score = 0
      else if (text.startsWith(search)) score = 1
      else if (text.includes(search)) score = 2
      else if (search.includes(text) && text.length >= 4) score = 3
      else continue
      if (!best || score < best.score || (score === best.score && text.length < best.len)) {
        best = { el, score, len: text.length }
      }
    }
    return best?.el ?? null
  }

  const heading = pick(Array.from(root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')))
  if (heading) return heading

  const blocks = Array.from(root.querySelectorAll<HTMLElement>('strong,p,li,td,th')).filter(
    el => !el.querySelector('a[href^="#"]'),
  )
  return pick(blocks)
}
