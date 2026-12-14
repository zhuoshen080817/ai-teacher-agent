import { useEffect, useMemo, useState } from 'react'
import { motion } from 'motion/react'
import { SPRINGS } from '../styles/tokens'
import { formatDateTime } from '../lib/dateTime'
import { apiFetch } from '../lib/auth'
import DynamicBoard from './DynamicBoard'
import MarkdownView from './MarkdownView'

export interface FolderRecord {
  id: number
  name: string
  icon: string
  description: string
  sort_order: number
  item_count: number
  course_count: number
  board_count: number
  created_at: string
  updated_at: string
}

export interface FavoriteRecord {
  favorite_id: string
  task_id: number
  filename?: string
  segment_id: number
  title: string
  custom_name?: string
  favorite_type?: 'board' | 'course'
  folder_id?: number | null
  folder_name?: string
  course_name?: string
  subject: string
  speech_intro: string
  html_code: string
  animation_trigger: string
  board_content: string
  note_preview?: string
  segment_count?: number
  source: string
  saved_at: string
}

export interface WrongQuestionRecord {
  wrong_id: string
  task_id: number
  filename?: string
  segment_id: number
  question: string
  options: string[]
  correct_answer: string
  chosen_answer: string
  topic?: string
  subject: string
  created_at: string
}

type TreeFilter =
  | { kind: 'all' }
  | { kind: 'course' }
  | { kind: 'board' }
  | { kind: 'uncategorized' }
  | { kind: 'folder'; folderId: number }

interface FavoritesModalProps {
  open: boolean
  apiBaseUrl: string
  activeTab: 'favorites' | 'wrong'
  onTabChange: (tab: 'favorites' | 'wrong') => void
  onClose: () => void
  favorites: FavoriteRecord[]
  favoritesLoading: boolean
  favoritesError: string
  folders: FolderRecord[]
  foldersLoading: boolean
  uncategorizedCount: number
  onFoldersChanged: () => Promise<void> | void
  replayFavorite: FavoriteRecord | null
  replayRun: number
  replayTrigger: { key: number; trigger: string } | null
  onChooseFavorite: (item: FavoriteRecord) => void
  onReplayAgain: () => void
  onRemoveFavorite: (favoriteId: string) => void
  onRenameOrMoveFavorite: (
    favoriteId: string,
    payload: {
      custom_name?: string
      folder_id?: number | null
      clear_folder?: boolean
    },
  ) => Promise<void>
  onOpenCourseTask: (taskId: number) => void
  wrongQuestions: WrongQuestionRecord[]
  wrongLoading: boolean
  wrongError: string
  onRefreshWrong: () => void
}

export default function FavoritesModal({
  open,
  apiBaseUrl,
  activeTab,
  onTabChange,
  onClose,
  favorites,
  favoritesLoading,
  favoritesError,
  folders,
  foldersLoading,
  uncategorizedCount,
  onFoldersChanged,
  replayFavorite,
  replayRun,
  replayTrigger,
  onChooseFavorite,
  onReplayAgain,
  onRemoveFavorite,
  onRenameOrMoveFavorite,
  onOpenCourseTask,
  wrongQuestions,
  wrongLoading,
  wrongError,
  onRefreshWrong,
}: FavoritesModalProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [treeFilter, setTreeFilter] = useState<TreeFilter>({ kind: 'all' })
  const [treeExpanded, setTreeExpanded] = useState(true)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderInput, setNewFolderInput] = useState('')
  const [folderActionError, setFolderActionError] = useState('')
  const [folderBusy, setFolderBusy] = useState(false)

  const [editingFolderId, setEditingFolderId] = useState<number | null>(null)
  const [editingFolderName, setEditingFolderName] = useState('')
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<
    number | null
  >(null)

  const [editingFavId, setEditingFavId] = useState<string | null>(null)
  const [editingFavName, setEditingFavName] = useState('')

  const [practiceMode, setPracticeMode] = useState(false)
  const [practiceChoices, setPracticeChoices] = useState<
    Record<string, string>
  >({})

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const filteredFavorites = useMemo(() => {
    return favorites.filter((item) => {
      const ftype = item.favorite_type === 'course' ? 'course' : 'board'
      if (treeFilter.kind === 'course') return ftype === 'course'
      if (treeFilter.kind === 'board') return ftype === 'board'
      if (treeFilter.kind === 'uncategorized') return item.folder_id == null
      if (treeFilter.kind === 'folder') {
        return item.folder_id === treeFilter.folderId
      }
      return true
    })
  }, [favorites, treeFilter])

  const courseCount = useMemo(
    () => favorites.filter((item) => item.favorite_type === 'course').length,
    [favorites],
  )
  const boardCount = useMemo(
    () => favorites.filter((item) => item.favorite_type !== 'course').length,
    [favorites],
  )

  if (!open) return null

  async function handleCreateFolder() {
    const name = newFolderInput.trim()
    if (!name || folderBusy) return
    setFolderBusy(true)
    setFolderActionError('')
    try {
      const response = await apiFetch(`${apiBaseUrl}/api/folders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      const data = (await response.json()) as {
        id?: number
        detail?: string
      }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setNewFolderInput('')
      setCreatingFolder(false)
      await onFoldersChanged()
      if (typeof data.id === 'number') {
        setTreeFilter({ kind: 'folder', folderId: data.id })
      }
    } catch (error) {
      setFolderActionError(
        error instanceof Error ? error.message : '新建文件夹失败',
      )
    } finally {
      setFolderBusy(false)
    }
  }

  async function handleRenameFolder(folderId: number) {
    const name = editingFolderName.trim()
    if (!name || folderBusy) return
    setFolderBusy(true)
    setFolderActionError('')
    try {
      const response = await apiFetch(`${apiBaseUrl}/api/folders/${folderId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      const data = (await response.json()) as { detail?: string }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setEditingFolderId(null)
      setEditingFolderName('')
      await onFoldersChanged()
    } catch (error) {
      setFolderActionError(
        error instanceof Error ? error.message : '重命名文件夹失败',
      )
    } finally {
      setFolderBusy(false)
    }
  }

  async function handleDeleteFolder(folderId: number) {
    if (folderBusy) return
    setFolderBusy(true)
    setFolderActionError('')
    try {
      const response = await apiFetch(`${apiBaseUrl}/api/folders/${folderId}`, {
        method: 'DELETE',
      })
      const data = (await response.json()) as { detail?: string }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setConfirmDeleteFolderId(null)
      if (
        treeFilter.kind === 'folder' &&
        treeFilter.folderId === folderId
      ) {
        setTreeFilter({ kind: 'all' })
      }
      await onFoldersChanged()
    } catch (error) {
      setFolderActionError(
        error instanceof Error ? error.message : '删除文件夹失败',
      )
    } finally {
      setFolderBusy(false)
    }
  }

  async function submitFavoriteRename(favoriteId: string) {
    const nextName = editingFavName.trim()
    if (!nextName) return
    await onRenameOrMoveFavorite(favoriteId, { custom_name: nextName })
    setEditingFavId(null)
    setEditingFavName('')
  }

  return (
    <div
      className="modal-scrim fixed inset-0 z-modal flex items-center justify-center p-2.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="我的收藏夹与错题本"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={SPRINGS.ui}
        className="flex h-[92dvh] w-full max-w-7xl flex-col overflow-hidden rounded-lg bg-surface-1 pb-[env(safe-area-inset-bottom)] text-fg-1 shadow-e3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle bg-surface-2 px-5 py-3 ">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-full border border-line-subtle bg-surface-2 p-1">
              <button
                type="button"
                onClick={() => onTabChange('favorites')}
                className={`min-h-[44px] rounded-full px-3.5 py-1 text-meta font-semibold transition active:bg-surface-3 lg:min-h-0 ${
                  activeTab === 'favorites'
                    ? 'bg-accent text-on-accent shadow-e1'
                    : 'text-fg-2 hover:bg-surface-3 hover:text-fg-1'
                }`}
              >
                我的收藏夹 ({favorites.length})
              </button>
              <button
                type="button"
                onClick={() => onTabChange('wrong')}
                className={`min-h-[44px] rounded-full px-3.5 py-1 text-meta font-semibold transition active:bg-surface-3 lg:min-h-0 ${
                  activeTab === 'wrong'
                    ? 'bg-accent text-on-accent shadow-e1'
                    : 'text-fg-2 hover:bg-surface-3 hover:text-fg-1'
                }`}
              >
                错题重看 ({wrongQuestions.length})
              </button>
            </div>
            <span className="hidden text-meta text-fg-3 sm:inline">
              AI 自动命名与智能归类 · 支持整门课程与单页板书分文件夹管理
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-line-subtle bg-surface-2 px-3 py-1 text-meta font-medium text-fg-2 transition hover:border-line-subtle hover:text-fg-1 active:bg-surface-3 lg:min-h-0"
          >
            关闭
            <kbd className="hidden rounded-xs border border-line-subtle bg-surface-2 px-1 py-0.5 text-meta text-fg-3 lg:inline">
              Esc
            </kbd>
          </button>
        </div>

        {activeTab === 'favorites' ? (
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            {/* 左栏：树状文件夹目录 */}
            <aside className="flex max-h-[26vh] w-full shrink-0 flex-col border-b border-line-subtle bg-surface-2 lg:max-h-none lg:w-64 lg:border-b-0 lg:border-r">
              <div className="flex items-center justify-between border-b border-line-subtle px-4 py-2.5">
                <p className="text-meta font-semibold text-fg-1">
                  收藏夹目录
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingFolder((prev) => !prev)
                    setFolderActionError('')
                  }}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-accent px-3 py-1 text-meta font-medium text-on-accent transition hover:bg-accent-hover active:bg-accent-press lg:min-h-0 lg:min-w-0 lg:px-2.5"
                >
                  {creatingFolder ? '取消' : '+ 新建文件夹'}
                </button>
              </div>

              {creatingFolder && (
                <div className="border-b border-line-subtle bg-surface-2 p-2.5">
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newFolderInput}
                      maxLength={32}
                      onChange={(event) => setNewFolderInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void handleCreateFolder()
                        }
                      }}
                      placeholder="例如：期末突击"
                      className="min-w-0 flex-1 rounded-sm border border-line bg-surface-3 px-2.5 py-1 text-meta text-fg-1 outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      disabled={folderBusy || !newFolderInput.trim()}
                      onClick={() => void handleCreateFolder()}
                      className="shrink-0 rounded-sm bg-accent px-2.5 py-1 text-meta font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-50"
                    >
                      创建
                    </button>
                  </div>
                </div>
              )}

              {folderActionError && (
                <p className="mx-3 mt-2 rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-1.5 text-meta text-danger">
                  {folderActionError}
                </p>
              )}

              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5 text-meta">
                <button
                  type="button"
                  onClick={() => setTreeFilter({ kind: 'all' })}
                  className={`flex w-full items-center justify-between rounded-sm px-3 py-2 text-left font-medium transition ${
                    treeFilter.kind === 'all'
                      ? 'bg-accent text-on-accent'
                      : 'text-fg-2 hover:bg-surface-2'
                  }`}
                >
                  <span>📚 全部收藏</span>
                  <span className="text-meta opacity-75">
                    {favorites.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setTreeFilter({ kind: 'course' })}
                  className={`flex w-full items-center justify-between rounded-sm px-3 py-1.5 text-left transition ${
                    treeFilter.kind === 'course'
                      ? 'bg-accent text-on-accent'
                      : 'text-fg-2 hover:bg-surface-2'
                  }`}
                >
                  <span>🎓 整门课程</span>
                  <span className="text-meta opacity-75">{courseCount}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setTreeFilter({ kind: 'board' })}
                  className={`flex w-full items-center justify-between rounded-sm px-3 py-1.5 text-left transition ${
                    treeFilter.kind === 'board'
                      ? 'bg-accent text-on-accent'
                      : 'text-fg-2 hover:bg-surface-2'
                  }`}
                >
                  <span>🖼️ 单页板书</span>
                  <span className="text-meta opacity-75">{boardCount}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setTreeFilter({ kind: 'uncategorized' })}
                  className={`flex w-full items-center justify-between rounded-sm px-3 py-1.5 text-left transition ${
                    treeFilter.kind === 'uncategorized'
                      ? 'bg-accent text-on-accent'
                      : 'text-fg-2 hover:bg-surface-2'
                  }`}
                >
                  <span>📥 未分类</span>
                  <span className="text-meta opacity-75">
                    {uncategorizedCount}
                  </span>
                </button>

                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => setTreeExpanded((prev) => !prev)}
                    className="flex w-full items-center justify-between px-2 py-1 text-meta font-semibold uppercase tracking-wider text-fg-3 hover:text-fg-2"
                  >
                    <span>分类文件夹 ({folders.length})</span>
                    <span>{treeExpanded ? '▾' : '▸'}</span>
                  </button>

                  {treeExpanded && (
                    <div className="mt-1 space-y-1 pl-1">
                      {foldersLoading && folders.length === 0 && (
                        <p className="px-2 py-2 text-meta text-fg-3">
                          加载文件夹…
                        </p>
                      )}
                      {!foldersLoading && folders.length === 0 && (
                        <p className="px-2 py-2 text-meta leading-5 text-fg-3">
                          暂无文件夹，收藏时可让 AI 自动创建，也可点上方「+ 新建文件夹」。
                        </p>
                      )}
                      {folders.map((folder) => {
                        const isSelected =
                          treeFilter.kind === 'folder' &&
                          treeFilter.folderId === folder.id
                        const isEditing = editingFolderId === folder.id
                        const isDeleting = confirmDeleteFolderId === folder.id

                        return (
                          <div
                            key={folder.id}
                            className={`rounded-sm border px-2.5 py-1.5 transition ${
                              isSelected
                                ? 'border-accent bg-accent text-on-accent'
                                : 'border-transparent hover:bg-surface-2'
                            }`}
                          >
                            {isEditing ? (
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  value={editingFolderName}
                                  maxLength={32}
                                  onChange={(event) =>
                                    setEditingFolderName(event.target.value)
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault()
                                      void handleRenameFolder(folder.id)
                                    } else if (event.key === 'Escape') {
                                      setEditingFolderId(null)
                                    }
                                  }}
                                  className="min-w-0 flex-1 rounded-xs border border-line bg-surface-3 px-2 py-0.5 text-meta text-fg-1 outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleRenameFolder(folder.id)
                                  }
                                  className="rounded-xs bg-accent px-1.5 py-0.5 text-meta font-semibold text-on-accent"
                                >
                                  存
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingFolderId(null)}
                                  className="rounded-xs px-1 text-meta opacity-75"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center justify-between gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTreeFilter({
                                      kind: 'folder',
                                      folderId: folder.id,
                                    })
                                  }
                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                >
                                  <span>📁</span>
                                  <span className="truncate font-medium">
                                    {folder.name}
                                  </span>
                                </button>
                                <span
                                  className={`shrink-0 text-meta ${
                                    isSelected
                                      ? 'text-fg-3'
                                      : 'text-fg-3'
                                  }`}
                                >
                                  {folder.item_count}
                                </span>
                              </div>
                            )}

                            {!isEditing && (
                              <div className="mt-1 flex items-center justify-end gap-2 text-meta">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingFolderId(folder.id)
                                    setEditingFolderName(folder.name)
                                    setConfirmDeleteFolderId(null)
                                  }}
                                  className={`hover:underline ${
                                    isSelected
                                      ? 'text-fg-3 hover:text-fg-1'
                                      : 'text-fg-3 hover:text-fg-2'
                                  }`}
                                >
                                  重命名
                                </button>
                                {isDeleting ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleDeleteFolder(folder.id)
                                    }
                                    className="rounded-xs bg-danger-soft px-1.5 py-0.5 font-semibold text-fg-1"
                                  >
                                    确认删
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmDeleteFolderId(folder.id)
                                    }
                                    className={`hover:underline ${
                                      isSelected
                                        ? 'text-danger hover:text-fg-1'
                                        : 'text-fg-3 hover:text-danger'
                                    }`}
                                  >
                                    删除
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            </aside>

            {/* 中栏：收藏内容列表 */}
            <aside className="flex max-h-[30vh] w-full shrink-0 flex-col border-b border-line-subtle bg-surface-2 lg:max-h-none lg:w-80 lg:border-b-0 lg:border-r">
              <div className="flex items-center justify-between border-b border-line-subtle px-4 py-2.5">
                <p className="text-meta font-semibold text-fg-2">
                  当前共 {filteredFavorites.length} 项收藏
                </p>
                <span className="text-meta text-fg-3">支持改名与移动</span>
              </div>

              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                {favoritesLoading && (
                  <p className="px-2 py-6 text-center text-meta text-fg-3">
                    正在加载收藏…
                  </p>
                )}

                {!favoritesLoading && favoritesError && (
                  <p className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger">
                    {favoritesError}
                  </p>
                )}

                {!favoritesLoading &&
                  !favoritesError &&
                  filteredFavorites.length === 0 && (
                    <div className="px-2 py-8 text-center">
                      <p className="text-body font-medium text-fg-3">
                        该分类下暂无收藏
                      </p>
                      <p className="mt-1.5 text-meta leading-5 text-fg-3">
                        可在历史记录、笔记详情或黑板页点击「收藏」，由 AI 自动命名并归入对应文件夹。
                      </p>
                    </div>
                  )}

                {filteredFavorites.map((item) => {
                  const active = replayFavorite?.favorite_id === item.favorite_id
                  const confirming = confirmDeleteId === item.favorite_id
                  const isCourse = item.favorite_type === 'course'
                  const isEditingName = editingFavId === item.favorite_id

                  return (
                    <div
                      key={item.favorite_id}
                      className={`group rounded-md border px-3 py-2.5 transition ${
                        active
                          ? 'border-accent/60 bg-accent-soft shadow-e1'
                          : 'border-line-subtle bg-surface-2 hover:border-line'
                      }`}
                    >
                      {isEditingName ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editingFavName}
                            maxLength={80}
                            onChange={(event) =>
                              setEditingFavName(event.target.value)
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault()
                                void submitFavoriteRename(item.favorite_id)
                              } else if (event.key === 'Escape') {
                                setEditingFavId(null)
                              }
                            }}
                            className="min-w-0 flex-1 rounded-sm border border-line bg-surface-3 px-2 py-1 text-meta text-fg-1 outline-none focus:border-accent"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              void submitFavoriteRename(item.favorite_id)
                            }
                            className="rounded-sm bg-accent px-2 py-1 text-meta font-medium text-on-accent"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingFavId(null)}
                            className="rounded-sm border border-line-subtle px-2 py-1 text-meta text-fg-3"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-start gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null)
                              onChooseFavorite(item)
                            }}
                            className="min-w-0 flex-1 text-left"
                          >
                            <p className="truncate text-meta font-semibold text-fg-1">
                              {item.custom_name || item.title || '未命名收藏'}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-meta text-fg-3">
                              <span
                                className={`rounded-full px-1.5 py-0.5 font-medium ${
                                  isCourse
                                    ? 'bg-accent-soft text-accent'
                                    : 'bg-surface-2 text-fg-2'
                                }`}
                              >
                                {isCourse
                                  ? '整门课程'
                                  : item.source === 'quiz'
                                    ? '错题讲解'
                                    : item.source === 'remedial'
                                      ? '补救板书'
                                      : '单页板书'}
                              </span>
                              <span className="rounded-full bg-accent-soft px-1.5 py-0.5 font-medium text-accent">
                                📁 {item.folder_name || '未分类'}
                              </span>
                              <span>{item.subject || '通用课程'}</span>
                            </div>
                          </button>
                        </div>
                      )}

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle pt-1.5 text-meta text-fg-3">
                        <span>{formatDateTime(item.saved_at)}</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingFavId(item.favorite_id)
                              setEditingFavName(
                                item.custom_name || item.title || '',
                              )
                            }}
                            className="text-fg-3 hover:text-fg-1"
                          >
                            重命名
                          </button>
                          <select
                            aria-label="移动到文件夹"
                            value={
                              item.folder_id != null
                                ? String(item.folder_id)
                                : ''
                            }
                            onChange={(event) => {
                              const val = event.target.value
                              if (!val) {
                                void onRenameOrMoveFavorite(item.favorite_id, {
                                  clear_folder: true,
                                })
                              } else {
                                void onRenameOrMoveFavorite(item.favorite_id, {
                                  folder_id: Number(val),
                                })
                              }
                            }}
                            className="max-w-[96px] rounded-xs border border-line bg-surface-3 px-1 py-0.5 text-meta text-fg-1 outline-none"
                          >
                            <option value="">未分类</option>
                            {folders.map((folder) => (
                              <option key={folder.id} value={folder.id}>
                                {folder.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              if (!confirming) {
                                setConfirmDeleteId(item.favorite_id)
                                return
                              }
                              setConfirmDeleteId(null)
                              onRemoveFavorite(item.favorite_id)
                            }}
                            onMouseLeave={() => {
                              if (confirming) setConfirmDeleteId(null)
                            }}
                            className={`rounded-full px-1.5 py-0.5 font-medium transition ${
                              confirming
                                ? 'bg-danger-soft text-fg-1'
                                : 'text-fg-3 hover:text-danger'
                            }`}
                          >
                            {confirming ? '确认？' : '删除'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </aside>

            {/* 右栏：整门课笔记预览 或 单页板书动画回放 */}
            <section className="flex min-h-0 min-w-0 flex-1 flex-col">
              {replayFavorite ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle bg-surface-2 px-5 py-3 ">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-meta font-semibold ${
                            replayFavorite.favorite_type === 'course'
                              ? 'bg-accent-soft text-accent'
                              : 'bg-surface-3 text-fg-2'
                          }`}
                        >
                          {replayFavorite.favorite_type === 'course'
                            ? '整门课程'
                            : '单页板书'}
                        </span>
                        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-meta font-semibold text-accent">
                          📁 {replayFavorite.folder_name || '未分类'}
                        </span>
                        <p className="truncate text-body font-semibold text-fg-1">
                          {replayFavorite.custom_name ||
                            replayFavorite.title ||
                            '课堂收藏'}
                        </p>
                      </div>
                      <p className="mt-0.5 text-meta text-fg-3">
                        {replayFavorite.subject || '通用课程'} ·{' '}
                        {formatDateTime(replayFavorite.saved_at)} ·{' '}
                        {replayFavorite.course_name ||
                          replayFavorite.filename ||
                          '收藏快照'}
                      </p>
                    </div>

                    {replayFavorite.favorite_type === 'course' ? (
                      <button
                        type="button"
                        onClick={() => {
                          onClose()
                          onOpenCourseTask(replayFavorite.task_id)
                        }}
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-meta font-medium text-on-accent transition hover:bg-accent-hover active:bg-accent-press lg:min-h-0 lg:min-w-0"
                      >
                        打开整门课程继续学习
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onReplayAgain}
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 text-meta font-medium text-on-accent transition hover:bg-accent-hover active:bg-accent-press lg:min-h-0 lg:min-w-0"
                      >
                        重新播放动画
                      </button>
                    )}
                  </div>

                  <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                    {replayFavorite.favorite_type === 'course' ? (
                      <div className="rounded-md border border-line-subtle bg-surface-2 p-5 shadow-e1">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle pb-2 text-meta text-fg-3">
                          <span>课程复习笔记摘要</span>
                          {typeof replayFavorite.segment_count === 'number' &&
                            replayFavorite.segment_count > 0 && (
                              <span>
                                包含 {replayFavorite.segment_count} 节 1v1 互动分镜
                              </span>
                            )}
                        </div>
                        <MarkdownView
                          content={
                            replayFavorite.note_preview ||
                            replayFavorite.board_content ||
                            '暂无笔记预览内容，点击右上角「打开整门课程继续学习」查看完整课程。'
                          }
                        />
                      </div>
                    ) : replayFavorite.html_code ? (
                      <DynamicBoard
                        key={`replay-${replayFavorite.favorite_id}-${replayRun}`}
                        htmlCode={replayFavorite.html_code}
                        trigger={replayTrigger}
                        segmentIndex={Math.max(
                          0,
                          replayFavorite.segment_id - 1,
                        )}
                        label="收藏回放"
                        focusLabel={replayFavorite.subject}
                        tall
                      />
                    ) : (
                      <div className="rounded-md border border-line-subtle bg-stage p-6 text-body leading-7 text-fg-3">
                        {replayFavorite.board_content ||
                          '这条收藏没有可回放的 HTML 板书。'}
                      </div>
                    )}

                    {replayFavorite.speech_intro && (
                      <div className="rounded-md border border-line-subtle bg-surface-2 p-4">
                        <p className="text-meta font-semibold uppercase tracking-wider text-fg-3">
                          当时老师这样讲
                        </p>
                        <p className="mt-1.5 text-body leading-7 text-fg-2">
                          {replayFavorite.speech_intro}
                        </p>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-md bg-accent-soft text-accent">
                    📁
                  </div>
                  <p className="mt-3 text-body font-semibold text-fg-1">
                    选择左侧收藏课程或板书开始预览
                  </p>
                  <p className="mt-1 max-w-sm text-meta leading-6 text-fg-3">
                    支持按文件夹分类浏览、自定义重命名、整门课一键跳转学习以及单页板书动态回放。
                  </p>
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle bg-surface-2 px-5 py-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPracticeMode((prev) => !prev)
                    setPracticeChoices({})
                  }}
                  className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border px-3 py-1 text-meta font-medium transition lg:min-h-0 lg:min-w-0 ${
                    practiceMode
                      ? 'border-accent/60 bg-accent-soft text-accent'
                      : 'border-line bg-surface-3 text-fg-1 hover:border-line-strong'
                  }`}
                >
                  {practiceMode ? '已遮住答案 · 点击选项重做' : '遮住答案重做一遍'}
                </button>
                <span className="text-meta text-fg-3">
                  下次生成新课件时，AI 也会自动结合这里记录的薄弱点复习
                </span>
              </div>

              <button
                type="button"
                onClick={onRefreshWrong}
                disabled={wrongLoading}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-line-subtle bg-surface-2 px-3 py-1 text-meta font-medium text-fg-2 transition hover:border-line-subtle hover:text-fg-1 disabled:opacity-50 lg:min-h-0 lg:min-w-0"
              >
                {wrongLoading ? '刷新中…' : '刷新错题'}
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
              {wrongLoading && wrongQuestions.length === 0 && (
                <p className="py-10 text-center text-body text-fg-3">
                  正在加载错题本…
                </p>
              )}

              {!wrongLoading && wrongError && (
                <p className="rounded-sm border border-danger/40 bg-danger-soft px-4 py-3 text-meta text-danger">
                  {wrongError}
                </p>
              )}

              {!wrongLoading && !wrongError && wrongQuestions.length === 0 && (
                <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-line-subtle bg-surface-2 px-6 py-14 text-center">
                  <p className="text-body font-medium text-fg-2">
                    还没有错题记录
                  </p>
                  <p className="mt-1.5 max-w-md text-meta leading-6 text-fg-3">
                    上课时随堂小测答错的题目会自动收进这里，方便你遮住答案再做一遍，或留作考前冲刺复习。
                  </p>
                </div>
              )}

              {wrongQuestions.map((item, idx) => {
                const retryChoice = practiceChoices[item.wrong_id]
                const showReveal = !practiceMode || Boolean(retryChoice)

                return (
                  <article
                    key={item.wrong_id || `wq-${idx}`}
                    className="rounded-md border border-line-subtle bg-surface-2 p-4 shadow-e1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-fg-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-accent-soft px-2 py-0.5 font-medium text-accent">
                          {item.subject || '通用课程'}
                        </span>
                        {item.filename && (
                          <span className="max-w-[240px] truncate text-fg-3">
                            {item.filename}
                          </span>
                        )}
                      </div>
                      <span>{formatDateTime(item.created_at)}</span>
                    </div>

                    <p className="mt-2.5 text-body font-medium leading-7 text-fg-1">
                      <MarkdownView content={item.question} inline />
                    </p>

                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      {item.options.map((opt, optIdx) => {
                        const letter = String.fromCharCode(65 + optIdx)
                        const isCorrect = letter === item.correct_answer
                        const isOldWrong =
                          !practiceMode &&
                          letter === item.chosen_answer &&
                          !isCorrect
                        const isRetryChosen =
                          practiceMode && retryChoice === letter

                        let tone =
                          'border-line bg-surface-2 text-fg-1'
                        if (practiceMode && !retryChoice) {
                          tone =
                            'border-line bg-surface-2 text-fg-1 hover:border-line-strong hover:bg-surface-3 cursor-pointer'
                        } else if (showReveal && isCorrect) {
                          tone =
                            'border-success/40 bg-success-soft text-success'
                        } else if (
                          (showReveal && isOldWrong) ||
                          (isRetryChosen && !isCorrect)
                        ) {
                          tone = 'border-danger/40 bg-danger-soft text-danger'
                        }

                        return (
                          <button
                            key={`${item.wrong_id}-${letter}`}
                            type="button"
                            disabled={!practiceMode || Boolean(retryChoice)}
                            onClick={() =>
                              setPracticeChoices((prev) => ({
                                ...prev,
                                [item.wrong_id]: letter,
                              }))
                            }
                            className={`flex min-h-[44px] items-start justify-between gap-2 rounded-sm border px-3 py-2 text-left text-meta leading-6 transition active:bg-surface-3 disabled:cursor-default ${tone}`}
                          >
                            <span className="flex min-w-0 items-start gap-2">
                              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current/30 text-meta font-semibold">
                                {letter}
                              </span>
                              <span className="min-w-0 break-words text-meta">
                                <MarkdownView content={opt} inline />
                              </span>
                            </span>
                            {showReveal && isCorrect && (
                              <span className="shrink-0 rounded-full bg-success-soft px-2 py-0.5 text-meta font-semibold text-success">
                                正确答案
                              </span>
                            )}
                            {!practiceMode && isOldWrong && (
                              <span className="shrink-0 rounded-full bg-danger-soft px-2 py-0.5 text-meta font-semibold text-danger">
                                当时误选
                              </span>
                            )}
                            {practiceMode && isRetryChosen && !isCorrect && (
                              <span className="shrink-0 rounded-full bg-danger-soft px-2 py-0.5 text-meta font-semibold text-danger">
                                本次误选
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>

                    {showReveal && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-3 text-meta text-fg-3">
                        <span>
                          正确答案：
                          <strong className="text-success">
                            {item.correct_answer}
                          </strong>
                        </span>
                        {item.chosen_answer && (
                          <span>
                            历史作答：
                            <strong className="text-danger">
                              {item.chosen_answer}
                            </strong>
                          </span>
                        )}
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          </div>
        )}
      </motion.div>
    </div>
  )
}
