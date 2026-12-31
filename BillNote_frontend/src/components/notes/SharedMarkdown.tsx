import { useCallback, useMemo, useRef, type FC } from 'react'
import ReactMarkdown from 'react-markdown'
import gfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeSlug from 'rehype-slug'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { atomDark as codeStyle } from 'react-syntax-highlighter/dist/esm/styles/prism'
import Zoom from 'react-medium-image-zoom'
import 'react-medium-image-zoom/dist/styles.css'
import 'katex/dist/katex.min.css'
import 'github-markdown-css/github-markdown-light.css'
import { Copy, ExternalLink, Play } from 'lucide-react'
import toast from 'react-hot-toast'
import { cn } from '@/lib/utils'
import { decodeSafe, resolveAnchorTarget, scrollToAnchorTarget } from '@/utils/markdownAnchor'

/**
 * 全站唯一的 Markdown 渲染源（架构 §5.4 / 决策 D8）。
 *
 * 原先 `MarkdownViewer`（转写结果预览）与 `MarkdownPreview`（编辑实时预览）
 * 各自维护一套 remark/rehype 插件与 components，导致同一条笔记三处渲染不一致
 * （PRD §6.2 不一致点 B）。本组件吸收原 `MarkdownViewer.tsx` 的
 * `createMarkdownComponents(baseURL)` 工厂与两条渲染管线，成为唯一副本：
 * 工具栏、转写/问答面板、布局与滚动容器仍由调用方负责，本组件只负责渲染正文。
 */

const remarkPlugins = [gfm, remarkMath]
const rehypePlugins = [rehypeKatex, rehypeSlug]

export interface SharedMarkdownProps {
  /** 待渲染的 Markdown 正文。 */
  content: string
  /** 图片相对路径修补用的后端基址，空串表示不修补。 */
  baseURL: string
  /** 追加到最外层容器的类名（调用方控制布局与滚动）。 */
  className?: string
  /**
   * 是否剔除正文顶部的「> 来源链接：…」引用行，默认 true。
   *
   * 该清洗原先只写在 MarkdownViewer 内联，导致编辑实时预览 / 预览详情比转写
   * 结果预览多出这一行（PRD §6.1 渲染一致）。下沉到唯一渲染源后三处逐字一致。
   */
  stripSourceLink?: boolean
  /** 透传到最外层滚动容器的 ref（用于编辑区与预览的滚动同步）。 */
  rootRef?: React.Ref<HTMLDivElement>
}

/** 剔除正文顶部的「> 来源链接：…」引用行（原 MarkdownViewer 内联正则）。 */
const SOURCE_LINK_PATTERN = /^>\s*来源链接：[^\n]*\n*/m

/**
 * 三处预览共用的图片 baseURL：`VITE_API_BASE_URL` 去掉 `/api` 后缀与尾部斜杠。
 * 逻辑迁自原 `MarkdownViewer`，统一取值以保证三处图片路径修补逐字一致。
 */
export function getMarkdownBaseURL(): string {
  const raw = String(import.meta.env.VITE_API_BASE_URL || '')
  return raw.replace('/api', '').replace(/\/$/, '')
}

/**
 * 构建 ReactMarkdown components 对象，baseURL 用于修正图片相对路径。
 * 逻辑整体迁自 MarkdownViewer，保持逐字一致：自定义 h1~h4/p/a/img/strong/
 * li/ul/ol/blockquote/code/table/th/td/hr、原片时间轴链接、笔记内锚点模糊
 * 跳转、atomDark 代码高亮 + 复制、Zoom 图片缩放。
 */
function createMarkdownComponents(
  baseURL: string,
  markdownRootRef?: { current: HTMLDivElement | null },
) {
  return {
    h1: ({ children, ...props }: any) => (
      <h1
        className="text-primary my-6 scroll-m-20 text-3xl font-extrabold tracking-tight lg:text-4xl"
        {...props}
      >
        {children}
      </h1>
    ),
    h2: ({ children, ...props }: any) => (
      <h2
        className="text-primary mt-10 mb-4 scroll-m-20 border-b pb-2 text-2xl font-semibold tracking-tight first:mt-0"
        {...props}
      >
        {children}
      </h2>
    ),
    h3: ({ children, ...props }: any) => (
      <h3
        className="text-primary mt-8 mb-4 scroll-m-20 text-xl font-semibold tracking-tight"
        {...props}
      >
        {children}
      </h3>
    ),
    h4: ({ children, ...props }: any) => (
      <h4
        className="text-primary mt-6 mb-2 scroll-m-20 text-lg font-semibold tracking-tight"
        {...props}
      >
        {children}
      </h4>
    ),
    p: ({ children, ...props }: any) => (
      <p className="leading-7 [&:not(:first-child)]:mt-6" {...props}>
        {children}
      </p>
    ),
    a: ({ href, children, ...props }: any) => {
      const isOriginLink =
        Array.isArray(children) &&
        typeof children[0] === 'string' &&
        (children[0] as string).startsWith('原片 @')

      if (isOriginLink) {
        const timeMatch = (children[0] as string).match(/原片 @ (\d{2}:\d{2})/)
        const timeText = timeMatch ? timeMatch[1] : '原片'

        return (
          <span className="origin-link my-2 inline-flex">
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-sm font-medium text-blue-700 transition-colors hover:bg-blue-100"
              {...props}
            >
              <Play className="h-3.5 w-3.5" />
              <span>原片（{timeText}）</span>
            </a>
          </span>
        )
      }

      // 处理笔记内部锚点链接（如目录跳转）
      if (href?.startsWith('#')) {
        const handleAnchorClick = (e: React.MouseEvent) => {
          e.preventDefault()
          // LLM 会写出 `##xxx`（双 #）或多重 # 的锚点：去掉全部前导 # 再解码
          const id = decodeSafe(href.replace(/^#+/, ''))
          const target = resolveAnchorTarget(markdownRootRef?.current ?? null, id)
          if (!target) {
            toast.error('未找到对应章节')
            return
          }
          scrollToAnchorTarget(target)
        }

        return (
          <a
            href={href}
            onClick={handleAnchorClick}
            className="text-primary hover:text-primary/80 inline-flex items-center gap-0.5 font-medium underline underline-offset-4"
            {...props}
          >
            {children}
          </a>
        )
      }

      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:text-primary/80 inline-flex items-center gap-0.5 font-medium underline underline-offset-4"
          {...props}
        >
          {children}
          {href?.startsWith('http') && (
            <ExternalLink className="ml-0.5 inline-block h-3 w-3" />
          )}
        </a>
      )
    },
    img: ({ node, ...props }: any) => {
      let src = props.src
      if (typeof src === 'string' && src.startsWith('/')) {
        src = baseURL + src
      }
      props.src = src

      return (
        <div className="my-8 flex justify-center">
          <Zoom>
            <img
              {...props}
              className="max-w-full cursor-zoom-in rounded-lg object-cover shadow-md transition-all hover:shadow-lg"
              style={{ maxHeight: '500px' }}
            />
          </Zoom>
        </div>
      )
    },
    strong: ({ children, ...props }: any) => (
      <strong className="text-primary font-bold" {...props}>
        {children}
      </strong>
    ),
    li: ({ children, ...props }: any) => {
      const rawText = String(children)
      const isFakeHeading = /^(\*\*.+\*\*)$/.test(rawText.trim())

      if (isFakeHeading) {
        return (
          <div className="text-primary my-4 text-lg font-bold">{children}</div>
        )
      }

      return (
        <li className="my-1" {...props}>
          {children}
        </li>
      )
    },
    ul: ({ children, ...props }: any) => (
      <ul className="my-6 ml-6 list-disc [&>li]:mt-2" {...props}>
        {children}
      </ul>
    ),
    ol: ({ children, ...props }: any) => (
      <ol className="my-6 ml-6 list-decimal [&>li]:mt-2" {...props}>
        {children}
      </ol>
    ),
    blockquote: ({ children, ...props }: any) => (
      <blockquote
        className="border-primary/20 text-muted-foreground mt-6 border-l-4 pl-4 italic"
        {...props}
      >
        {children}
      </blockquote>
    ),
    code: ({ inline, className, children, ...props }: any) => {
      const match = /language-(\w+)/.exec(className || '')
      const codeContent = String(children).replace(/\n$/, '')

      if (!inline && match) {
        return (
          <div className="group bg-muted relative my-6 overflow-hidden rounded-lg border shadow-sm">
            <div className="bg-muted text-muted-foreground flex items-center justify-between px-4 py-1.5 text-sm font-medium">
              <div>{match[1].toUpperCase()}</div>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(codeContent)
                  toast.success('代码已复制')
                }}
                className="bg-background/80 hover:bg-background flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors"
              >
                <Copy className="h-3.5 w-3.5" />
                复制
              </button>
            </div>
            <SyntaxHighlighter
              style={codeStyle}
              language={match[1]}
              PreTag="div"
              className="!bg-muted !m-0 !p-0"
              customStyle={{
                margin: 0,
                padding: '1rem',
                background: 'transparent',
                fontSize: '0.9rem',
              }}
              {...props}
            >
              {codeContent}
            </SyntaxHighlighter>
          </div>
        )
      }

      return (
        <code
          className="bg-muted relative rounded px-[0.3rem] py-[0.2rem] font-mono text-sm"
          {...props}
        >
          {children}
        </code>
      )
    },
    table: ({ children, ...props }: any) => (
      <div className="my-6 w-full overflow-y-auto">
        <table className="w-full border-collapse text-sm" {...props}>
          {children}
        </table>
      </div>
    ),
    th: ({ children, ...props }: any) => (
      <th
        className="border-muted-foreground/20 border px-4 py-2 text-left font-medium [&[align=center]]:text-center [&[align=right]]:text-right"
        {...props}
      >
        {children}
      </th>
    ),
    td: ({ children, ...props }: any) => (
      <td
        className="border-muted-foreground/20 border px-4 py-2 text-left [&[align=center]]:text-center [&[align=right]]:text-right"
        {...props}
      >
        {children}
      </td>
    ),
    hr: ({ ...props }: any) => (
      <hr className="border-muted-foreground/20 my-8" {...props} />
    ),
  }
}

/**
 * 统一渲染入口。三处消费方（转写结果预览、编辑实时预览、笔记预览详情）
 * 传入同一 `content` 与 `baseURL` 即得到逐字一致的渲染结果。
 */
const SharedMarkdown: FC<SharedMarkdownProps> = ({
  content,
  baseURL,
  className,
  stripSourceLink = true,
  rootRef,
}) => {
  // 内部始终持有一份根节点引用：目录跳转只在本篇正文范围内解析，避免命中
  // 同屏其它 markdown 实例（编辑页左侧预览与右侧详情可能同时挂载）。
  const innerRootRef = useRef<HTMLDivElement | null>(null)
  // 仅在 baseURL 变化时重建 components，避免每次渲染生成新的函数实例
  const components = useMemo(
    () => createMarkdownComponents(baseURL, innerRootRef),
    [baseURL],
  )
  // 外部 ref（编辑页滚动同步）与内部 ref 合并到同一个 DOM 节点
  const setRootNode = useCallback(
    (node: HTMLDivElement | null) => {
      innerRootRef.current = node
      if (!rootRef) return
      if (typeof rootRef === 'function') rootRef(node)
      else (rootRef as { current: HTMLDivElement | null }).current = node
    },
    [rootRef],
  )
  // 默认剔除「> 来源链接：…」行：统一三处预览的正文，避免相差一行
  const normalized = useMemo(() => {
    const raw = content || ''
    return stripSourceLink ? raw.replace(SOURCE_LINK_PATTERN, '') : raw
  }, [content, stripSourceLink])

  return (
    <div ref={setRootNode} className={cn('markdown-body w-full', className)}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  )
}

export default SharedMarkdown
