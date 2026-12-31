import request from '@/utils/request'

/** 由本机后端调用系统默认播放器打开离线原视频。 */
export const openLocalMedia = (taskId: string): Promise<{ opened: boolean; path: string }> =>
  request.post('/media/open', { task_id: taskId })
