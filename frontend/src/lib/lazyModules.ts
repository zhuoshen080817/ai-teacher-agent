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
const stageLoader = createCachedLoader(
  () => import('../features/stage/Stage'),
)
const classroomRecorderLoader = createCachedLoader(
  () => import('../features/recorder/ClassroomRecorder'),
)
const recoveryBannerLoader = createCachedLoader(
  () => import('../features/recorder/RecoveryBanner'),
)
const recordingStoreLoader = createCachedLoader(
  () => import('./recorder/recordingStore'),
)
const courseMaterialsLoader = createCachedLoader(
  () => import('../components/CourseMaterialsModal'),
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

export const loadStage = stageLoader.load
export const prefetchStage = stageLoader.prefetch

export const loadClassroomRecorder = classroomRecorderLoader.load
export const prefetchClassroomRecorder = classroomRecorderLoader.prefetch

export const loadRecoveryBanner = recoveryBannerLoader.load
export const prefetchRecoveryBanner = recoveryBannerLoader.prefetch

export const loadRecordingStore = recordingStoreLoader.load
export const prefetchRecordingStore = recordingStoreLoader.prefetch

export const loadCourseMaterials = courseMaterialsLoader.load
export const prefetchCourseMaterials = courseMaterialsLoader.prefetch
