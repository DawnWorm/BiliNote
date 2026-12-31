import { useEffect, useState } from 'react'
import { Outlet } from 'react-router-dom'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import logo from '@/assets/icon.svg'
import SideMenu from '@/components/layout/SideMenu'
import { ThemeSwitcher } from '@/components/layout/ThemeSwitcher'

const COLLAPSED_KEY = 'biliNote.sideMenuCollapsed'

/** 统一应用外壳：左侧菜单（可收起为图标条）+ 右侧主区 Outlet。 */
const ShellLayout = () => {
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem(COLLAPSED_KEY) === '1',
  )

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
  }, [collapsed])

  return (
    <div className="flex h-screen w-full overflow-hidden bg-background">
      <aside
        className={[
          'flex shrink-0 flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-200',
          collapsed ? 'w-16' : 'w-[200px]',
        ].join(' ')}
      >
        <div
          className={[
            'flex h-16 shrink-0 items-center border-b border-sidebar-border',
            collapsed ? 'justify-center px-0' : 'gap-2.5 px-4',
          ].join(' ')}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-light">
            <img src={logo} alt="BiliNote" className="h-6 w-6 object-contain" />
          </span>
          {!collapsed && (
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold tracking-tight text-sidebar-foreground">
                BiliNote
              </span>
              <span className="block truncate text-[10px] text-muted-foreground">AI 视频笔记</span>
            </span>
          )}
        </div>

        <SideMenu collapsed={collapsed} />

        <div className="mt-auto space-y-2 border-t border-sidebar-border p-2">
          {!collapsed && (
            <p className="page-kicker px-2 pt-1">外观</p>
          )}
          <ThemeSwitcher collapsed={collapsed} />
          <button
            type="button"
            onClick={() => setCollapsed(value => !value)}
            title={collapsed ? '展开菜单' : '收起菜单'}
            aria-label={collapsed ? '展开菜单' : '收起菜单'}
            className={[
              'flex h-8 w-full items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
              collapsed ? 'justify-center' : 'gap-2 px-2',
            ].join(' ')}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4 shrink-0" />
            ) : (
              <PanelLeftClose className="h-4 w-4 shrink-0" />
            )}
            {!collapsed && <span className="text-xs">收起菜单</span>}
          </button>
        </div>
      </aside>
      <main className="h-screen min-w-0 flex-1 overflow-hidden">
        <Outlet />
      </main>
    </div>
  )
}

export default ShellLayout
