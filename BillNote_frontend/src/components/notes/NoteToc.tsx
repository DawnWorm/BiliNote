import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { List } from 'lucide-react'
import { getScrollContainer, scrollToAnchorTarget } from '@/utils/markdownAnchor'

interface TocItem {
  id: string
  text: string
  level: number
}

interface NoteTocProps {
  /** 与 SharedMarkdown 完全相同的正文；目录项直接从渲染后的 DOM 标题读取 id。 */
  content: string
  /** SharedMarkdown 根节点 ref，用于读取标题与监听滚动容器。 */
  markdownRootRef: RefObject<HTMLDivElement | null>
}

/**
 * 笔记正文的常驻目录（右侧固定栏）。
 *
 * 原先目录写在正文里，点击跳转后随着滚动目录本身离开视口，想切下一章必须回到开头。
 * 这里把标题从已渲染的 markdown DOM 中读出（不重复实现 github-slugger，保证 id 与
 * rehype-slug 生成的结果完全一致），点击时复用正文目录锚点同一套滚动逻辑。
 * 滚动时自动高亮当前所在章节。
 */
const TOC_WIDTH_KEY = 'biliNote.tocWidth'
const TOC_MIN_WIDTH = 180
const TOC_MAX_WIDTH = 560
const TOC_DEFAULT_WIDTH = 224

const clampTocWidth = (value: number) =>
  Math.min(TOC_MAX_WIDTH, Math.max(TOC_MIN_WIDTH, Math.round(value)))

const NoteToc = ({ content, markdownRootRef }: NoteTocProps) => {
  const [items, setItems] = useState<TocItem[]>([])
  const [activeId, setActiveId] = useState<string>('')
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(TOC_WIDTH_KEY))
    return Number.isFinite(saved) && saved > 0 ? clampTocWidth(saved) : TOC_DEFAULT_WIDTH
  })
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null)

  // 宽度持久化，下次打开仍是上次拖出来的尺寸
  useEffect(() => {
    localStorage.setItem(TOC_WIDTH_KEY, String(width))
  }, [width])

  const onResizeStart = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    dragRef.current = { startX: event.clientX, startWidth: width }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onResizeMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragRef.current
    if (!start) return
    // 分隔条在目录左侧：鼠标向左拖 => 目录变宽
    setWidth(clampTocWidth(start.startWidth + start.startX - event.clientX))
  }
  const onResizeEnd = (event: PointerEvent<HTMLDivElement>) => {
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }
  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') setWidth(w => clampTocWidth(w + 16))
    else if (event.key === 'ArrowRight') setWidth(w => clampTocWidth(w - 16))
    else return
    event.preventDefault()
  }

  // 正文渲染完成后读取真实标题（含 rehype-slug 生成的 id 与重名后缀）
  useEffect(() => {
    const root = markdownRootRef.current
    if (!root) return
    const headings = Array.from(root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'))
    const list = headings
      .filter(h => h.id && h.textContent?.trim() !== '目录')
      .map(h => ({
        id: h.id,
        text: (h.textContent || '').trim(),
        level: Number(h.tagName.slice(1)),
      }))
    setItems(list)
    setActiveId(current => (list.some(item => item.id === current) ? current : (list[0]?.id ?? '')))
  }, [content, markdownRootRef])

  // 跟随正文滚动高亮所在章节
  const syncActive = useCallback(() => {
    const root = markdownRootRef.current
    if (!root) return
    const scroller = getScrollContainer(root)
    if (!scroller) return
    const top = scroller.getBoundingClientRect().top + 120
    const headings = Array.from(root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'))
    // 已滚到底部时最后一个章节可能永远差一点不到阈值，直接置为最后一节
    if (scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 2) {
      setActiveId(headings[headings.length - 1]?.id ?? '')
      return
    }
    let current = headings[0]?.id ?? ''
    for (const h of headings) {
      if (h.id && h.getBoundingClientRect().top <= top) current = h.id
      else break
    }
    setActiveId(current)
  }, [markdownRootRef])

  useEffect(() => {
    const scroller = getScrollContainer(markdownRootRef.current)
    if (!scroller) return
    scroller.addEventListener('scroll', syncActive, { passive: true })
    syncActive()
    return () => scroller.removeEventListener('scroll', syncActive)
  }, [content, markdownRootRef, syncActive])

  const jump = (id: string) => {
    const target = document.getElementById(id)
    if (!target) return
    setActiveId(id)
    scrollToAnchorTarget(target)
  }

  return (
    <aside
      className="relative flex h-full shrink-0 flex-col border-l border-neutral-200 bg-white"
      style={{ width }}
    >
      {/* 可拖拽的分隔条：向左拖加宽目录，向右拖让出正文；支持方向键微调 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整目录宽度"
        aria-valuenow={width}
        aria-valuemin={TOC_MIN_WIDTH}
        aria-valuemax={TOC_MAX_WIDTH}
        tabIndex={0}
        onPointerDown={onResizeStart}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        onPointerCancel={onResizeEnd}
        onKeyDown={onResizeKeyDown}
        title="拖动调整目录宽度"
        className="absolute left-0 top-0 z-10 h-full w-1.5 cursor-col-resize touch-none transition-colors hover:bg-blue-400/60 focus-visible:bg-blue-500 focus-visible:outline-none"
      />
      <div className="flex shrink-0 items-center gap-2 border-b border-neutral-100 px-3 py-2 text-xs font-medium text-neutral-500">
        <List className="h-3.5 w-3.5" />
        <span>目录</span>
        <span className="ml-auto text-[11px] text-neutral-400">{items.length} 节</span>
      </div>
      <nav className="min-h-0 flex-1 overflow-auto py-1">
        {items.length === 0 ? (
          <p className="px-3 py-4 text-xs text-neutral-400">暂无章节标题</p>
        ) : (
          items.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => jump(item.id)}
              title={item.text}
              className={[
                'block w-full whitespace-normal break-words px-3 py-1.5 text-left text-xs leading-5 transition-colors',
                Math.min(Math.max(item.level, 1), 4) > 2 ? 'pl-6' : '',
                item.id === activeId
                  ? 'bg-blue-50 font-medium text-blue-700'
                  : 'text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900',
              ].join(' ')}
            >
              {item.text}
            </button>
          ))
        )}
      </nav>
    </aside>
  )
}

export default NoteToc
