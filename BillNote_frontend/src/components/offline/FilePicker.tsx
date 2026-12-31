import { useRef, type ChangeEvent } from 'react'
import { Button } from 'antd'
import { FolderOpen, Upload } from 'lucide-react'

interface FilePickerProps {
  onFiles: (files: File[]) => void
}

/**
 * Web/Tauri 统一用标准 HTML input（D6）：不依赖 @tauri-apps/plugin-dialog。
 * 目录选择使用 webkitdirectory，主流 WebView 均支持。
 */
const FilePicker = ({ onFiles }: FilePickerProps) => {
  const fileRef = useRef<HTMLInputElement>(null)
  const directoryRef = useRef<HTMLInputElement>(null)

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    if (files.length > 0) onFiles(files)
    // 允许重复选择同一文件
    event.target.value = ''
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button icon={<Upload className="h-4 w-4" />} onClick={() => fileRef.current?.click()}>
        选择文件
      </Button>
      <Button icon={<FolderOpen className="h-4 w-4" />} onClick={() => directoryRef.current?.click()}>
        选择文件夹
      </Button>
      <input
        ref={fileRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleChange}
        aria-label="选择本地视频文件"
      />
      <input
        ref={directoryRef}
        type="file"
        multiple
        {...{ webkitdirectory: '' }}
        className="hidden"
        onChange={handleChange}
        aria-label="选择本地视频目录"
      />
    </div>
  )
}

export default FilePicker
