import type { ReactNode, FC } from 'react'
import { ConfigProvider, theme as antdTheme } from 'antd'
import { useTheme } from 'next-themes'
import { Toaster } from 'react-hot-toast'

interface RootLayoutProps {
  children: ReactNode
}

export const metadata = {
  title: 'BiliNote - 视频笔记生成器',
  description: '通过视频链接结合大模型自动生成对应的笔记',
}

const fontFamily =
  "'DM Sans', system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif"

const RootLayout: FC<RootLayoutProps> = ({ children }) => {
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'

  return (
    <ConfigProvider
      theme={{
        algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: {
          colorPrimary: isDark ? '#60A5FA' : '#1A6EF4',
          colorInfo: isDark ? '#60A5FA' : '#1A6EF4',
          colorSuccess: isDark ? '#4ADE80' : '#059669',
          colorWarning: isDark ? '#FBBF24' : '#B45309',
          colorError: isDark ? '#F87171' : '#DC2626',
          colorBgBase: isDark ? '#0D1420' : '#F8FAFC',
          colorTextBase: isDark ? '#F8FAFC' : '#0F172A',
          colorBorder: isDark ? '#233047' : '#E1E7EF',
          borderRadius: 8,
          borderRadiusLG: 12,
          borderRadiusSM: 6,
          fontFamily,
          fontSize: 14,
        },
        components: {
          Table: {
            headerBg: isDark ? '#1A2332' : '#F1F5F9',
            headerColor: isDark ? '#94A3B8' : '#64748B',
            rowHoverBg: isDark ? '#233047' : '#EFF6FF',
            borderColor: isDark ? '#233047' : '#E1E7EF',
          },
          Tag: { defaultBg: isDark ? '#233047' : '#F1F5F9' },
          Input: { activeBg: isDark ? '#0D1420' : '#FFFFFF' },
        },
      }}
    >
      <div className="min-h-screen bg-background font-sans text-foreground">
        <Toaster
          position="top-center"
          toastOptions={{
            style: {
              borderRadius: '8px',
              background: 'var(--popover)',
              color: 'var(--popover-foreground)',
              border: '1px solid var(--border)',
              fontSize: '13px',
            },
          }}
        />
        {children}
      </div>
    </ConfigProvider>
  )
}

export default RootLayout
