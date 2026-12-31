import { Palette, Sparkles } from 'lucide-react'
import { ScrollArea } from '@/components/ui/scroll-area.tsx'
import { ThemeOptions } from '@/components/layout/ThemeSwitcher'

/** 设置 → 外观：完整的主题模式说明与预览。 */
export default function AppearancePage() {
  return (
    <ScrollArea className="h-full overflow-y-auto bg-background">
      <div className="mx-auto max-w-4xl space-y-6 p-6">
        <header>
          <p className="page-kicker">APPEARANCE · 外观</p>
          <h1 className="page-title mt-2">主题与显示</h1>
          <p className="mt-2 text-xs text-muted-foreground">
            选择浅色、深色，或让界面自动跟随你的系统偏好。侧栏底部也可以随时一键切换。
          </p>
        </header>

        <section className="surface-card p-5">
          <div className="mb-4 flex items-center gap-2">
            <Palette className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold">主题模式</h2>
          </div>
          <ThemeOptions />
        </section>

        <section className="surface-card p-5">
          <div className="mb-4 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold">当前风格预览</h2>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="surface-card p-4">
              <p className="text-[11px] text-muted-foreground">主按钮</p>
              <button
                type="button"
                className="mt-3 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
              >
                生成笔记
              </button>
            </div>
            <div className="surface-card p-4">
              <p className="text-[11px] text-muted-foreground">状态标签</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="status-pill bg-green-50 text-green-700 dark:bg-green-100 dark:text-green-700">
                  已完成
                </span>
                <span className="status-pill bg-amber-50 text-amber-700 dark:bg-amber-100 dark:text-amber-700">
                  生成中
                </span>
                <span className="status-pill bg-blue-50 text-blue-700 dark:bg-blue-100 dark:text-blue-700">
                  已保存
                </span>
              </div>
            </div>
            <div className="dashed-panel flex flex-col items-center justify-center p-4 text-center">
              <p className="text-sm font-semibold text-foreground">虚线空态</p>
              <p className="mt-1 text-xs text-muted-foreground">拖入文件即可开始</p>
            </div>
          </div>
        </section>
      </div>
    </ScrollArea>
  )
}
