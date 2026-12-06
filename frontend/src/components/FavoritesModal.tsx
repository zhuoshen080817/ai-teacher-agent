import { useEffect, useMemo, useState } from 'react'
import { formatDateTime } from '../lib/dateTime'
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

function renderInlineCode(text: string) {
  const parts = text.split(/(`[^`]+`)/g)
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={`wc-${idx}`}
          className="code-no-ligatures mx-0.5 rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[0.9em] text-slate-900"
        >
          {part.slice(1, -1)}
        </code>
      )
    }
    return <span key={`wt-${idx}`}>{part}</span>
  })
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
      const response = await fetch(`${apiBaseUrl}/api/folders`, {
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
      const response = await fetch(`${apiBaseUrl}/api/folders/${folderId}`, {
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
      const response = await fetch(`${apiBaseUrl}/api/folders/${folderId}`, {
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-2.5 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="我的收藏夹与错题本"
    >
      <div className="flex h-[92vh] w-full max-w-7xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-[#f7f7f5] shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 bg-white/85 px-5 py-3 backdrop-blur-xl">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-full border border-slate-200 bg-slate-100/80 p-1">
              <button
                type="button"
                onClick={() => onTabChange('favorites')}
                className={`rounded-full px-3.5 py-1 text-xs font-semibold transition ${
                  activeTab === 'favorites'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                我的收藏夹 ({favorites.length})
              </button>
              <button
                type="button"
                onClick={() => onTabChange('wrong')}
                className={`rounded-full px-3.5 py-1 text-xs font-semibold transition ${
                  activeTab === 'wrong'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                错题重看 ({wrongQuestions.length})
              </button>
            </div>
            <span className="hidden text-[11px] text-slate-400 sm:inline">
              AI 自动命名与智能归类 · 支持整门课程与单页板书分文件夹管理
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900"
          >
            关闭
            <kbd className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] text-slate-400">
              Esc
            </kbd>
          </button>
        </div>

        {activeTab === 'favorites' ? (
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            {/* 左栏：树状文件夹目录 */}
            <aside className="flex max-h-[26vh] w-full shrink-0 flex-col border-b border-slate-200/70 bg-white/85 lg:max-h-none lg:w-64 lg:border-b-0 lg:border-r">
              <div className="flex items-center justify-between border-b border-slate-200/60 px-4 py-2.5">
                <p className="text-xs font-semibold text-slate-800">
                  收藏夹目录
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingFolder((prev) => !prev)
                    setFolderActionError('')
                  }}
                  className="rounded-full bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-slate-700"
                >
                  {creatingFolder ? '取消' : '+ 新建文件夹'}
                </button>
              </div>

              {creatingFolder && (
                <div className="border-b border-slate-200/60 bg-slate-50/80 p-2.5">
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
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900 outline-none focus:border-slate-900"
                    />
                    <button
                      type="button"
                      disabled={folderBusy || !newFolderInput.trim()}
                      onClick={() => void handleCreateFolder()}
                      className="shrink-0 rounded-lg bg-[#f3c969] px-2.5 py-1 text-[11px] font-semibold text-slate-900 hover:bg-[#f7d47d] disabled:opacity-50"
                    >
                      创建
                    </button>
                  </div>
                </div>
              )}

              {folderActionError && (
                <p className="mx-3 mt-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-600">
                  {folderActionError}
                </p>
              )}

              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5 text-xs">
                <button
                  type="button"
                  onClick={() => setTreeFilter({ kind: 'all' })}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left font-medium transition ${
                    treeFilter.kind === 'all'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span>📚 全部收藏</span>
                  <span className="text-[11px] opacity-75">
                    {favorites.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setTreeFilter({ kind: 'course' })}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-left transition ${
                    treeFilter.kind === 'course'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <span>🎓 整门课程</span>
                  <span className="text-[11px] opacity-75">{courseCount}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setTreeFilter({ kind: 'board' })}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-left transition ${
                    treeFilter.kind === 'board'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <span>🖼️ 单页板书</span>
                  <span className="text-[11px] opacity-75">{boardCount}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setTreeFilter({ kind: 'uncategorized' })}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-left transition ${
                    treeFilter.kind === 'uncategorized'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <span>📥 未分类</span>
                  <span className="text-[11px] opacity-75">
                    {uncategorizedCount}
                  </span>
                </button>

                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => setTreeExpanded((prev) => !prev)}
                    className="flex w-full items-center justify-between px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-600"
                  >
                    <span>分类文件夹 ({folders.length})</span>
                    <span>{treeExpanded ? '▾' : '▸'}</span>
                  </button>

                  {treeExpanded && (
                    <div className="mt-1 space-y-1 pl-1">
                      {foldersLoading && folders.length === 0 && (
                        <p className="px-2 py-2 text-[11px] text-slate-400">
                          加载文件夹…
                        </p>
                      )}
                      {!foldersLoading && folders.length === 0 && (
                        <p className="px-2 py-2 text-[11px] leading-5 text-slate-400">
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
                            className={`rounded-xl border px-2.5 py-1.5 transition ${
                              isSelected
                                ? 'border-slate-900 bg-slate-900 text-white'
                                : 'border-transparent hover:bg-slate-100'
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
                                  className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-900 outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleRenameFolder(folder.id)
                                  }
                                  className="rounded bg-[#f3c969] px-1.5 py-0.5 text-[10px] font-semibold text-slate-900"
                                >
                                  存
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingFolderId(null)}
                                  className="rounded px-1 text-[10px] opacity-75"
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
                                  className={`shrink-0 text-[10px] ${
                                    isSelected
                                      ? 'text-slate-300'
                                      : 'text-slate-400'
                                  }`}
                                >
                                  {folder.item_count}
                                </span>
                              </div>
                            )}

                            {!isEditing && (
                              <div className="mt-1 flex items-center justify-end gap-2 text-[10px]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingFolderId(folder.id)
                                    setEditingFolderName(folder.name)
                                    setConfirmDeleteFolderId(null)
                                  }}
                                  className={`hover:underline ${
                                    isSelected
                                      ? 'text-slate-300 hover:text-white'
                                      : 'text-slate-400 hover:text-slate-700'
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
                                    className="rounded bg-red-500 px-1.5 py-0.5 font-semibold text-white"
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
                                        ? 'text-rose-200 hover:text-white'
                                        : 'text-slate-400 hover:text-red-500'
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
            <aside className="flex max-h-[30vh] w-full shrink-0 flex-col border-b border-slate-200/70 bg-white/70 lg:max-h-none lg:w-80 lg:border-b-0 lg:border-r">
              <div className="flex items-center justify-between border-b border-slate-200/60 px-4 py-2.5">
                <p className="text-xs font-semibold text-slate-700">
                  当前共 {filteredFavorites.length} 项收藏
                </p>
                <span className="text-[11px] text-slate-400">支持改名与移动</span>
              </div>

              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                {favoritesLoading && (
                  <p className="px-2 py-6 text-center text-xs text-slate-400">
                    正在加载收藏…
                  </p>
                )}

                {!favoritesLoading && favoritesError && (
                  <p className="rounded-xl border border-red-200/70 bg-red-50/80 px-3 py-2 text-xs text-red-600">
                    {favoritesError}
                  </p>
                )}

                {!favoritesLoading &&
                  !favoritesError &&
                  filteredFavorites.length === 0 && (
                    <div className="px-2 py-8 text-center">
                      <p className="text-sm font-medium text-slate-500">
                        该分类下暂无收藏
                      </p>
                      <p className="mt-1.5 text-[11px] leading-5 text-slate-400">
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
                      className={`group rounded-2xl border px-3 py-2.5 transition ${
                        active
                          ? 'border-slate-900/30 bg-slate-900/[0.06] shadow-xs'
                          : 'border-slate-200/70 bg-white/80 hover:border-slate-300'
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
                            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 outline-none focus:border-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              void submitFavoriteRename(item.favorite_id)
                            }
                            className="rounded-lg bg-slate-900 px-2 py-1 text-[10px] font-medium text-white"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingFavId(null)}
                            className="rounded-lg border border-slate-200 px-2 py-1 text-[10px] text-slate-500"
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
                            <p className="truncate text-xs font-semibold text-slate-800">
                              {item.custom_name || item.title || '未命名收藏'}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                              <span
                                className={`rounded-full px-1.5 py-0.5 font-medium ${
                                  isCourse
                                    ? 'bg-indigo-50 text-indigo-700'
                                    : 'bg-slate-100 text-slate-600'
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
                              <span className="rounded-full bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">
                                📁 {item.folder_name || '未分类'}
                              </span>
                              <span>{item.subject || '通用课程'}</span>
                            </div>
                          </button>
                        </div>
                      )}

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-1.5 text-[10px] text-slate-400">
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
                            className="text-slate-500 hover:text-slate-900"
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
                            className="max-w-[96px] rounded border border-slate-200 bg-white px-1 py-0.5 text-[10px] text-slate-600 outline-none"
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
                                ? 'bg-red-500 text-white'
                                : 'text-slate-400 hover:text-red-500'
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
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/60 bg-white/65 px-5 py-3 backdrop-blur-xl">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            replayFavorite.favorite_type === 'course'
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {replayFavorite.favorite_type === 'course'
                            ? '整门课程'
                            : '单页板书'}
                        </span>
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                          📁 {replayFavorite.folder_name || '未分类'}
                        </span>
                        <p className="truncate text-sm font-semibold text-slate-900">
                          {replayFavorite.custom_name ||
                            replayFavorite.title ||
                            '课堂收藏'}
                        </p>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400">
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
                        className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-slate-700"
                      >
                        打开整门课程继续学习
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onReplayAgain}
                        className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-slate-700"
                      >
                        重新播放动画
                      </button>
                    )}
                  </div>

                  <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                    {replayFavorite.favorite_type === 'course' ? (
                      <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2 text-xs text-slate-500">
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
                      <div className="rounded-2xl border border-white/10 bg-[#0f1114] p-6 text-sm leading-7 text-slate-200">
                        {replayFavorite.board_content ||
                          '这条收藏没有可回放的 HTML 板书。'}
                      </div>
                    )}

                    {replayFavorite.speech_intro && (
                      <div className="rounded-2xl border border-slate-200/80 bg-white/80 p-4">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          当时老师这样讲
                        </p>
                        <p className="mt-1.5 text-sm leading-7 text-slate-700">
                          {replayFavorite.speech_intro}
                        </p>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-[#f3c969]">
                    📁
                  </div>
                  <p className="mt-3 text-sm font-semibold text-slate-800">
                    选择左侧收藏课程或板书开始预览
                  </p>
                  <p className="mt-1 max-w-sm text-xs leading-6 text-slate-400">
                    支持按文件夹分类浏览、自定义重命名、整门课一键跳转学习以及单页板书动态回放。
                  </p>
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/60 bg-white/60 px-5 py-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPracticeMode((prev) => !prev)
                    setPracticeChoices({})
                  }}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    practiceMode
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
                  }`}
                >
                  {practiceMode ? '已遮住答案 · 点击选项重做' : '遮住答案重做一遍'}
                </button>
                <span className="text-[11px] text-slate-400">
                  下次生成新课件时，AI 也会自动结合这里记录的薄弱点复习
                </span>
              </div>

              <button
                type="button"
                onClick={onRefreshWrong}
                disabled={wrongLoading}
                className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:opacity-50"
              >
                {wrongLoading ? '刷新中…' : '刷新错题'}
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
              {wrongLoading && wrongQuestions.length === 0 && (
                <p className="py-10 text-center text-sm text-slate-400">
                  正在加载错题本…
                </p>
              )}

              {!wrongLoading && wrongError && (
                <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-600">
                  {wrongError}
                </p>
              )}

              {!wrongLoading && !wrongError && wrongQuestions.length === 0 && (
                <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-300/80 bg-white/60 px-6 py-14 text-center">
                  <p className="text-sm font-medium text-slate-600">
                    还没有错题记录
                  </p>
                  <p className="mt-1.5 max-w-md text-xs leading-6 text-slate-400">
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
                    className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-slate-900 px-2 py-0.5 font-medium text-[#f3c969]">
                          {item.subject || '通用课程'}
                        </span>
                        {item.filename && (
                          <span className="max-w-[240px] truncate text-slate-500">
                            {item.filename}
                          </span>
                        )}
                      </div>
                      <span>{formatDateTime(item.created_at)}</span>
                    </div>

                    <p className="mt-2.5 text-sm font-medium leading-7 text-slate-900">
                      {renderInlineCode(item.question)}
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
                          'border-slate-200 bg-slate-50/70 text-slate-700'
                        if (practiceMode && !retryChoice) {
                          tone =
                            'border-slate-200 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50 cursor-pointer'
                        } else if (showReveal && isCorrect) {
                          tone =
                            'border-emerald-300 bg-emerald-50 text-emerald-900'
                        } else if (
                          (showReveal && isOldWrong) ||
                          (isRetryChosen && !isCorrect)
                        ) {
                          tone = 'border-rose-300 bg-rose-50 text-rose-900'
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
                            className={`flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs leading-6 transition disabled:cursor-default ${tone}`}
                          >
                            <span className="flex min-w-0 items-start gap-2">
                              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current/30 text-[11px] font-semibold">
                                {letter}
                              </span>
                              <span className="code-no-ligatures min-w-0 break-words font-mono text-[12.5px]">
                                {renderInlineCode(opt)}
                              </span>
                            </span>
                            {showReveal && isCorrect && (
                              <span className="shrink-0 rounded-full bg-emerald-200/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                                正确答案
                              </span>
                            )}
                            {!practiceMode && isOldWrong && (
                              <span className="shrink-0 rounded-full bg-rose-200/60 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                                当时误选
                              </span>
                            )}
                            {practiceMode && isRetryChosen && !isCorrect && (
                              <span className="shrink-0 rounded-full bg-rose-200/60 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                                本次误选
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>

                    {showReveal && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                        <span>
                          正确答案：
                          <strong className="text-emerald-700">
                            {item.correct_answer}
                          </strong>
                        </span>
                        {item.chosen_answer && (
                          <span>
                            历史作答：
                            <strong className="text-rose-600">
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
      </div>
    </div>
  )
}
