import request from '@/utils/request'
import type { NoteCategory } from '@/types/library'

export const listCategories = (): Promise<NoteCategory[]> => request.get('/note-categories')

export const createCategory = (payload: { name: string; sort_order?: number }): Promise<NoteCategory> =>
  request.post('/note-categories', payload)

export const updateCategory = (
  categoryId: string,
  payload: { name?: string; sort_order?: number },
): Promise<NoteCategory> => request.put(`/note-categories/${encodeURIComponent(categoryId)}`, payload)

/** 删除分类后其下笔记转为未分类，返回 detach 数量。 */
export const removeCategory = (categoryId: string): Promise<{ detached: number }> =>
  request.delete(`/note-categories/${encodeURIComponent(categoryId)}`)
