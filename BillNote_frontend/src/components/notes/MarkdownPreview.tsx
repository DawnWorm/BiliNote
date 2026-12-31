import type { Ref } from 'react'
import SharedMarkdown, { getMarkdownBaseURL } from '@/components/notes/SharedMarkdown'

interface MarkdownPreviewProps {
  content: string
  /**
   * 可选：透传到 `SharedMarkdown` 最外层滚动容器的 ref。
   * 编辑区用它读取预览的 scrollHeight/clientHeight 做滚动同步（UX-02）。
   */
  scrollRef?: Ref<HTMLDivElement>
}

/**
 * 编辑区右侧的实时 Markdown 预览。
 *
 * 本文件退化为 `SharedMarkdown` 的薄包装：不再自带 remark/rehype 插件与
 * components 配置（原实现与转写结果预览各维护一套，导致同一条笔记渲染
 * 不一致，见 PRD §6.2 不一致点 B）。保留文件名与导出名以兼容调用方
 * （`NoteEditDrawer` 引用不变）。
 */
const MarkdownPreview = ({ content, scrollRef }: MarkdownPreviewProps) => (
  <SharedMarkdown
    content={content || ''}
    baseURL={getMarkdownBaseURL()}
    className="h-full overflow-auto px-4 py-3 text-sm"
    rootRef={scrollRef}
  />
)

export default MarkdownPreview
