import { Outlet } from 'react-router-dom'
import React from 'react'

interface ISettingLayoutProps {
  Menu: React.ReactNode
}

/** 设置区降级为二级布局：左 300px Menu + 右 Outlet，外壳由 ShellLayout 承载。 */
const SettingLayout = ({ Menu }: ISettingLayoutProps) => {
  return (
    <div className="h-full w-full bg-background">
      <div className="flex h-full">
        <aside className="flex w-[300px] shrink-0 flex-col border-r border-border bg-card">
          <div className="flex-1 overflow-auto p-4">{Menu}</div>
        </aside>
        <main className="h-screen flex-1 overflow-hidden">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
export default SettingLayout
