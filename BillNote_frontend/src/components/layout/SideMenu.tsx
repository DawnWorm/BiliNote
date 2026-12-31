import { NavLink } from 'react-router-dom'
import {
  Clapperboard,
  FolderOpen,
  History,
  NotebookPen,
  Settings,
  type LucideIcon,
} from 'lucide-react'

interface MenuItem {
  to: string
  label: string
  icon: LucideIcon
  end?: boolean
}

const groups: { title: string; items: MenuItem[] }[] = [
  {
    title: '核心功能',
    items: [
      { to: '/', label: '在线转写', icon: Clapperboard, end: true },
      { to: '/offline', label: '离线转写', icon: FolderOpen },
    ],
  },
  {
    title: '数据管理',
    items: [
      { to: '/history', label: '转写历史', icon: History },
      { to: '/notes', label: '笔记管理', icon: NotebookPen },
    ],
  },
  {
    title: '系统',
    items: [{ to: '/settings', label: '设置', icon: Settings }],
  },
]

interface SideMenuProps {
  /** 收起态：仅显示图标，鼠标悬停由原生 title 提示名称。 */
  collapsed?: boolean
}

/** 左侧一级菜单，URL 即选中状态源（刷新不丢）。 */
const SideMenu = ({ collapsed = false }: SideMenuProps) => (
  <nav className="flex flex-col gap-4 px-2 py-3" aria-label="主菜单">
    {groups.map(group => (
      <div key={group.title}>
        {!collapsed && (
          <p className="mb-1 px-3 text-[11px] font-medium tracking-wide text-muted-foreground">
            {group.title}
          </p>
        )}
        <div className="flex flex-col gap-1">
          {group.items.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              title={collapsed ? label : undefined}
              aria-label={collapsed ? label : undefined}
              className={({ isActive }) =>
                [
                  'flex items-center rounded-lg py-2 text-sm transition-colors',
                  collapsed ? 'justify-center px-0' : 'gap-3 px-3',
                  isActive
                    ? 'nav-item-active'
                    : 'text-sidebar-foreground/70 hover:bg-accent hover:text-accent-foreground',
                ].join(' ')
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && <span>{label}</span>}
            </NavLink>
          ))}
        </div>
      </div>
    ))}
  </nav>
)

export default SideMenu
