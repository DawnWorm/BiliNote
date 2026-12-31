import { create } from 'zustand'
import { listCategories } from '@/services/category'
import { listNotes } from '@/services/note'
import { listTranscriptions } from '@/services/transcription'
import type {
  Note,
  NoteCategory,
  NoteQuery,
  PageResult,
  TranscriptionQuery,
  TranscriptionRecord,
} from '@/types/library'

/**
 * 资料库镜像（不持久化，D11）：权威数据只在后端，进入页面/变更后重新拉取。
 * 启动回灌由 store/bootstrap.ts 并发拉取后整体覆盖本 store。
 */
interface LibraryState {
  transcriptions: TranscriptionRecord[]
  notes: Note[]
  categories: NoteCategory[]
  transcriptionTotal: number
  noteTotal: number
  filters: {
    transcriptions: TranscriptionQuery
    notes: NoteQuery
  }
  /** 分类筛选（多选 OR 命中任一）；可含「未分类」哨兵 __uncategorized__。 */
  selectedCategoryIds: string[]
  loading: boolean

  applyBootstrap: (payload: {
    transcriptions: PageResult<TranscriptionRecord>
    notes: PageResult<Note>
    categories: NoteCategory[]
  }) => void
  loadTranscriptions: (override?: Partial<TranscriptionQuery>) => Promise<void>
  loadNotes: (override?: Partial<NoteQuery>) => Promise<void>
  loadCategories: () => Promise<void>
  refreshAll: () => Promise<void>
  setTranscriptionFilters: (patch: Partial<TranscriptionQuery>) => void
  setNoteFilters: (patch: Partial<NoteQuery>) => void
  resetTranscriptionFilters: () => void
  setSelectedCategoryIds: (categoryIds: string[]) => void
}

const defaultTranscriptionFilters: TranscriptionQuery = {
  page: 1,
  page_size: 20,
  sort: '-created_at',
}

const defaultNoteFilters: NoteQuery = {
  page: 1,
  page_size: 20,
  sort: '-updated_at',
}

export const useLibraryStore = create<LibraryState>()((set, get) => ({
  transcriptions: [],
  notes: [],
  categories: [],
  transcriptionTotal: 0,
  noteTotal: 0,
  filters: {
    transcriptions: { ...defaultTranscriptionFilters },
    notes: { ...defaultNoteFilters },
  },
  selectedCategoryIds: [],
  loading: false,

  applyBootstrap: ({ transcriptions, notes, categories }) =>
    set({
      transcriptions: transcriptions.items,
      transcriptionTotal: transcriptions.total,
      notes: notes.items,
      noteTotal: notes.total,
      categories,
      loading: false,
    }),

  loadTranscriptions: async (override = {}) => {
    const query = { ...get().filters.transcriptions, ...override }
    set({ loading: true })
    try {
      const page = await listTranscriptions(query)
      set(state => ({
        transcriptions: page.items,
        transcriptionTotal: page.total,
        filters: { ...state.filters, transcriptions: query },
        loading: false,
      }))
    } catch (error) {
      set({ loading: false })
      throw error
    }
  },

  loadNotes: async (override = {}) => {
    // 分类多选筛选态由本 store 持有，调用方无需重复传；显式 override 优先
    const selectedCategoryIds = get().selectedCategoryIds
    const query = {
      ...get().filters.notes,
      category_ids: selectedCategoryIds.length > 0 ? [...selectedCategoryIds] : undefined,
      ...override,
    }
    set({ loading: true })
    try {
      const page = await listNotes(query)
      set(state => ({
        notes: page.items,
        noteTotal: page.total,
        filters: { ...state.filters, notes: query },
        loading: false,
      }))
    } catch (error) {
      set({ loading: false })
      throw error
    }
  },

  loadCategories: async () => {
    const categories = await listCategories()
    set({ categories })
  },

  refreshAll: async () => {
    await Promise.all([
      get().loadTranscriptions(),
      get().loadNotes(),
      get().loadCategories(),
    ])
  },

  setTranscriptionFilters: patch =>
    set(state => ({
      filters: {
        ...state.filters,
        transcriptions: { ...state.filters.transcriptions, ...patch },
      },
    })),

  setNoteFilters: patch =>
    set(state => ({
      filters: {
        ...state.filters,
        notes: { ...state.filters.notes, ...patch },
      },
    })),

  resetTranscriptionFilters: () =>
    set(state => ({
      filters: { ...state.filters, transcriptions: { ...defaultTranscriptionFilters } },
    })),

  /** 覆盖式设置多选分类（含哨兵 __uncategorized__）；由调用方随后触发 loadNotes。 */
  setSelectedCategoryIds: categoryIds =>
    set({ selectedCategoryIds: Array.from(new Set(categoryIds.filter(Boolean))) }),
}))
