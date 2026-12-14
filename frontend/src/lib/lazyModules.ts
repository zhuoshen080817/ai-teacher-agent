function createCachedLoader<T>(factory: () => Promise<T>) {
  let pending: Promise<T> | null = null

  const load = (): Promise<T> => {
    if (!pending) {
      pending = factory().catch((err) => {
        pending = null
        throw err
      })
    }
    return pending
  }

  const prefetch = (): void => {
    void load().catch(() => {
      // 悬停/聚焦预热失败时静默吞掉，待用户真正打开时由 React.lazy 重试
    })
  }

  return { load, prefetch }
}

const examCenterLoader = createCachedLoader(
  () => import('../components/ExamCenterModal'),
)
const favoritesLoader = createCachedLoader(
  () => import('../components/FavoritesModal'),
)
const favoriteConfirmLoader = createCachedLoader(
  () => import('../components/FavoriteConfirmModal'),
)
const mindmapLoader = createCachedLoader(
  () => import('../components/MindmapModal'),
)
const notesDrawerLoader = createCachedLoader(
  () => import('../features/notes/NotesDrawer'),
)
const lectureBoardLoader = createCachedLoader(
  () => import('../components/LectureBoard'),
)

export const loadExamCenter = examCenterLoader.load
export const prefetchExamCenter = examCenterLoader.prefetch

export const loadFavorites = favoritesLoader.load
export const prefetchFavorites = favoritesLoader.prefetch

export const loadFavoriteConfirm = favoriteConfirmLoader.load
export const prefetchFavoriteConfirm = favoriteConfirmLoader.prefetch

export const loadMindmap = mindmapLoader.load
export const prefetchMindmap = mindmapLoader.prefetch

export const loadNotesDrawer = notesDrawerLoader.load
export const prefetchNotesDrawer = notesDrawerLoader.prefetch

export const loadLectureBoard = lectureBoardLoader.load
export const prefetchLectureBoard = lectureBoardLoader.prefetch
