import { useEffect, useState } from 'react'
import { useTheme } from 'next-themes'
import { Monitor, Moon, Sun } from 'lucide-react'

type ThemeMode = 'light' | 'dark' | 'system'

const MODES: {
  value: ThemeMode
  label: string
  shortLabel: string
  description: string
  icon: typeof Sun
}[] = [
  { value: 'light', label: '浅色', shortLabel: '浅色', description: '冷白画布，清爽专注', icon: Sun },
  { value: 'dark', label: '深色', shortLabel: '深色', description: '近黑驾驶舱，夜间舒适', icon: Moon },
  {
    value: 'system',
    label: '跟随系统',
    shortLabel: '系统',
    description: '自动匹配操作系统偏好',
    icon: Monitor,
  },
]

/** 侧栏常驻的三段式换肤入口：一键切换浅色 / 深色 / 跟随系统。 */
export function ThemeSwitcher({ collapsed = false }: { collapsed?: boolean }) {
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)

  useEffect(() => setMounted(true), [])

  const current: ThemeMode = (mounted ? theme : 'system') as ThemeMode
  const currentIndex = MODES.findIndex(mode => mode.value === current)
  const CurrentIcon = MODES[currentIndex]?.icon ?? Monitor
  const next = MODES[(currentIndex + 1) % MODES.length]

  // 收起态只放一个图标按钮，点击按 浅色 → 深色 → 跟随系统 循环
  if (collapsed) {
    return (
      <button
        type="button"
        title={`主题：${MODES[currentIndex]?.label ?? '跟随系统'}（点击切换到${next.label}）`}
        aria-label="切换主题模式"
        onClick={() => setTheme(next.value)}
        className={[
          'flex h-9 w-full items-center justify-center rounded-lg outline-none transition-colors',
          'focus-visible:ring-2 focus-visible:ring-ring/40',
          'text-muted-foreground hover:bg-accent hover:text-foreground',
        ].join(' ')}
      >
        <CurrentIcon className="h-4 w-4" />
      </button>
    )
  }

  return (
    <div role="group" aria-label="主题模式" className="flex w-full items-center gap-1">
      {MODES.map(({ value, label, shortLabel, icon: Icon }) => {
        const active = current === value
        return (
          <button
            key={value}
            type="button"
            title={`${label}模式`}
            aria-label={`${label}模式`}
            aria-pressed={active}
            onClick={() => setTheme(value)}
            className={[
              'flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg px-1 text-[11px] outline-none transition-colors',
              'focus-visible:ring-2 focus-visible:ring-ring/40',
              active
                ? 'bg-primary/10 font-medium text-primary-text'
                : 'text-muted-foreground hover:bg-accent/80 hover:text-foreground',
            ].join(' ')}
          >
            <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-primary-text' : 'opacity-75'}`} />
            <span className="truncate">{shortLabel}</span>
          </button>
        )
      })}
    </div>
  )
}

/** 设置页的完整外观选项，带说明与配色预览。 */
export function ThemeOptions() {
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)

  useEffect(() => setMounted(true), [])

  const current: ThemeMode = (mounted ? theme : 'system') as ThemeMode

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {MODES.map(({ value, label, description, icon: Icon }) => {
        const active = current === value
        return (
          <button
            key={value}
            type="button"
            onClick={() => setTheme(value)}
            aria-pressed={active}
            className={[
              'surface-card group flex flex-col items-start gap-3 p-4 text-left transition-colors',
              active
                ? 'border-primary bg-primary-light'
                : 'hover:border-dashed-border hover:bg-accent',
            ].join(' ')}
          >
            <div className="flex w-full items-center justify-between">
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                  active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                }`}
              >
                <Icon className="h-4 w-4" />
              </span>
              <span
                className={`status-pill text-[11px] ${
                  active ? 'bg-primary/10 text-primary-text' : 'bg-muted text-muted-foreground'
                }`}
              >
                {active ? '当前' : '可选'}
              </span>
            </div>
            <div>
              <div className="text-sm font-semibold text-foreground">{label}</div>
              <p className="mt-1 text-xs text-muted-foreground">{description}</p>
            </div>
            <div className="flex w-full gap-1.5 pt-1" aria-hidden="true">
              <span className="h-2 flex-1 rounded-full bg-primary" />
              <span className="h-2 flex-1 rounded-full bg-chart-2" />
              <span className="h-2 flex-1 rounded-full bg-chart-3" />
              <span className="h-2 flex-1 rounded-full bg-border" />
            </div>
          </button>
        )
      })}
    </div>
  )
}
