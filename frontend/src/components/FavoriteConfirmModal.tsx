import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { SPRINGS } from '../styles/tokens'
import { apiFetch } from '../lib/auth'
import type { FavoriteRecord } from './FavoritesModal'

export interface FavoriteBoardSnapshot {
  segment_id: number
  title: string
  speech_intro: string
  html_code: string
  animation_trigger: string
  board_content: string
  source: string
}

export interface FavoriteTargetPayload {
  taskId: number
  favoriteType: 'board' | 'course'
  defaultTitle: string
  subject: string
  contentSummary: string
  boardSnapshot?: FavoriteBoardSnapshot
}

interface ExistingFolderOption {
  id: number
  name: string
  icon: string
}

interface RecommendFolderResponse {
  matched_existing?: boolean
  is_new_folder?: boolean
  folder_id?: number | null
  folder_name?: string
  reason?: string
  suggested_title?: string
  existing_folders?: ExistingFolderOption[]
  detail?: string
}

interface FavoriteConfirmModalProps {
  open: boolean
  apiBaseUrl: string
  target: FavoriteTargetPayload | null
  onClose: () => void
  onSaved: (result: {
    favorite?: FavoriteRecord
    folderName?: string
    favoriteType: 'board' | 'course'
  }) => void
}

export default function FavoriteConfirmModal({
  open,
  apiBaseUrl,
  target,
  onClose,
  onSaved,
}: FavoriteConfirmModalProps) {
  const [customName, setCustomName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [recommending, setRecommending] = useState(false)
  const [recommendError, setRecommendError] = useState('')
  const [aiReason, setAiReason] = useState('')
  const [aiRecommendedName, setAiRecommendedName] = useState('')
  const [aiMatchedExisting, setAiMatchedExisting] = useState(false)
  const [existingFolders, setExistingFolders] = useState<
    ExistingFolderOption[]
  >([])
  const [selectionMode, setSelectionMode] = useState<
    'existing' | 'new' | 'none'
  >('none')
  const [selectedFolderId, setSelectedFolderId] = useState<number | null>(null)
  const [newFolderName, setNewFolderName] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    if (!open || !target) return

    setCustomName(target.defaultTitle)
    setNameEdited(false)
    setRecommendError('')
    setSaveError('')
    setAiReason('')
    setAiRecommendedName('')
    setAiMatchedExisting(false)
    setExistingFolders([])
    setSelectionMode('none')
    setSelectedFolderId(null)
    setNewFolderName('')

    const controller = new AbortController()
    setRecommending(true)

    void apiFetch(`${apiBaseUrl}/api/favorites/recommend_folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        task_id: target.taskId,
        favorite_type: target.favoriteType,
        title: target.defaultTitle,
        subject: target.subject,
        content_summary: target.contentSummary.slice(0, 800),
      }),
    })
      .then(async (res) => {
        const data = (await res.json()) as RecommendFolderResponse
        if (!res.ok) {
          throw new Error(data.detail ?? `HTTP ${res.status}`)
        }
        return data
      })
      .then((data) => {
        const folders = Array.isArray(data.existing_folders)
          ? data.existing_folders
          : []
        setExistingFolders(folders)
        setAiReason(data.reason ?? '')
        const recName = (data.folder_name ?? '').trim()
        setAiRecommendedName(recName)
        const matched = Boolean(data.matched_existing && data.folder_id != null)
        setAiMatchedExisting(matched)

        if (matched && typeof data.folder_id === 'number') {
          setSelectionMode('existing')
          setSelectedFolderId(data.folder_id)
        } else if (data.is_new_folder && recName) {
          setSelectionMode('new')
          setNewFolderName(recName)
        } else {
          setSelectionMode('none')
        }

        const suggestedTitle = (data.suggested_title ?? '').trim()
        if (suggestedTitle) {
          setCustomName((prev) => (nameEdited ? prev : suggestedTitle))
        }
      })
      .catch((error: unknown) => {
        if ((error as { name?: string })?.name === 'AbortError') return
        setRecommendError(
          error instanceof Error ? error.message : 'AI 归类推荐暂不可用',
        )
      })
      .finally(() => {
        setRecommending(false)
      })

    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target, apiBaseUrl])

  useEffect(() => {
    if (!open) return
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !saving) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, saving, onClose])

  if (!open || !target) return null

  async function handleConfirmSave() {
    if (!target || saving) return
    const finalTitle = customName.trim() || target.defaultTitle || '未命名收藏'

    if (selectionMode === 'new' && !newFolderName.trim()) {
      setSaveError('请输入新文件夹名称，或改选已有文件夹')
      return
    }
    if (selectionMode === 'existing' && selectedFolderId === null) {
      setSaveError('请选择一个已有文件夹')
      return
    }

    setSaving(true)
    setSaveError('')
    try {
      const payload: Record<string, unknown> = {
        favorite_type: target.favoriteType,
        custom_name: finalTitle,
        title: finalTitle,
        subject: target.subject.trim() || '通用课程',
        folder_id: selectionMode === 'existing' ? selectedFolderId : null,
        new_folder_name: selectionMode === 'new' ? newFolderName.trim() : '',
      }

      if (target.favoriteType === 'board' && target.boardSnapshot) {
        Object.assign(payload, {
          ...target.boardSnapshot,
          title: finalTitle,
        })
      } else {
        Object.assign(payload, {
          segment_id: 0,
          source: 'course',
          board_content: target.contentSummary.slice(0, 2000),
        })
      }

      const response = await apiFetch(
        `${apiBaseUrl}/api/tasks/${target.taskId}/favorites`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      )
      const data = (await response.json()) as {
        favorite?: FavoriteRecord
        folder_name?: string
        detail?: string
      }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      onSaved({
        favorite: data.favorite,
        folderName: data.folder_name,
        favoriteType: target.favoriteType,
      })
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '保存收藏失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="modal-scrim fixed inset-0 z-modal flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="确认收藏与 AI 智能分类"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={SPRINGS.ui}
        className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-lg bg-surface-1 pb-[env(safe-area-inset-bottom)] text-fg-1 shadow-e3"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface-1 px-4 py-3 lg:px-5 lg:py-4">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex shrink-0 items-center rounded-xs bg-accent-soft px-2 py-0.5 text-meta text-accent">
              {target.favoriteType === 'course' ? '整门课程收藏' : '单页板书收藏'}
            </span>
            <h3 className="truncate text-body font-semibold text-fg-1">
              确认名称与归类文件夹
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-sm bg-surface-2 px-3 py-1 text-meta text-fg-2 shadow-e1 transition-colors hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3 disabled:opacity-45 lg:min-h-0 lg:min-w-0"
          >
            关闭
          </button>
        </div>

        <div className="dark-scroll min-h-0 flex-1 space-y-4 overflow-y-auto p-4 lg:p-5">
          {/* AI 推荐提示栏 */}
          <div className="rounded-md border border-line-subtle bg-surface-2 px-4 py-3 text-meta">
            {recommending ? (
              <div className="flex items-center gap-2 text-fg-2">
                <span className="breathe-dot" />
                <span className="shimmer-text">AI 正在结合现有文件夹与内容为您智能归类…</span>
              </div>
            ) : recommendError ? (
              <p className="text-accent">
                自动分类提示：{recommendError}，请手动选择或新建文件夹。
              </p>
            ) : (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-xs bg-accent-soft px-2 py-0.5 text-meta text-accent">
                    AI 智能推荐
                  </span>
                  <span className="font-medium text-fg-1">
                    {aiMatchedExisting
                      ? `放入现有文件夹「${aiRecommendedName}」`
                      : aiRecommendedName
                        ? `建议新建文件夹「${aiRecommendedName}」`
                        : '请确认归属文件夹'}
                  </span>
                </div>
                {aiReason && (
                  <p className="text-meta text-fg-2">{aiReason}</p>
                )}
              </div>
            )}
          </div>

          {/* 重命名输入框 */}
          <div>
            <label
              htmlFor="favorite-custom-name"
              className="block text-meta font-medium text-fg-2"
            >
              收藏名称（支持自定义重命名）
            </label>
            <input
              id="favorite-custom-name"
              type="text"
              value={customName}
              maxLength={80}
              onChange={(event) => {
                setNameEdited(true)
                setCustomName(event.target.value)
              }}
              placeholder="例如：C语言-指针与数组"
              className="mt-1.5 w-full rounded-sm border border-line bg-surface-3 px-3.5 py-2 text-body text-fg-1 shadow-e1 placeholder:text-fg-3 focus:border-accent/60 focus:outline-none"
            />
          </div>

          {/* 文件夹选择区 */}
          <div className="space-y-2.5">
            <p className="text-meta font-medium text-fg-2">归属文件夹</p>

            {existingFolders.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {existingFolders.map((folder) => {
                  const active =
                    selectionMode === 'existing' &&
                    selectedFolderId === folder.id
                  return (
                    <button
                      key={folder.id}
                      type="button"
                      onClick={() => {
                        setSelectionMode('existing')
                        setSelectedFolderId(folder.id)
                      }}
                      className={`inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-sm border px-3 py-1.5 text-meta font-medium transition-colors lg:min-h-0 lg:min-w-0 ${
                        active
                          ? 'border-accent bg-accent text-on-accent'
                          : 'border-line-subtle bg-surface-2 text-fg-2 hover:border-line hover:text-fg-1'
                      }`}
                    >
                      <span>{folder.name}</span>
                      {aiMatchedExisting &&
                        aiRecommendedName === folder.name && (
                          <span
                            className={`rounded-xs px-1.5 py-0.5 text-meta ${
                              active
                                ? 'bg-on-accent/12 text-on-accent'
                                : 'bg-accent-soft text-accent'
                            }`}
                          >
                            推荐
                          </span>
                        )}
                    </button>
                  )
                })}
              </div>
            )}

            <div className="rounded-md border border-line-subtle bg-surface-2 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-meta font-medium text-fg-1">
                <input
                  type="radio"
                  name="folder-mode"
                  checked={selectionMode === 'new'}
                  onChange={() => setSelectionMode('new')}
                />
                <span>
                  + 新建文件夹并放入
                  {!aiMatchedExisting && aiRecommendedName && (
                    <span className="ml-1.5 rounded-xs bg-accent-soft px-2 py-0.5 text-meta text-accent">
                      AI 建议：{aiRecommendedName}
                    </span>
                  )}
                </span>
              </label>

              {selectionMode === 'new' && (
                <input
                  type="text"
                  value={newFolderName}
                  maxLength={32}
                  onChange={(event) => setNewFolderName(event.target.value)}
                  placeholder="输入新文件夹名，如：C语言、高数、期末突击"
                  className="mt-2 w-full rounded-sm border border-line bg-surface-3 px-3 py-1.5 text-meta text-fg-1 placeholder:text-fg-3 focus:border-accent/60 focus:outline-none"
                />
              )}

              <label className="mt-2.5 flex cursor-pointer items-center gap-2 border-t border-line-subtle pt-2.5 text-meta text-fg-2">
                <input
                  type="radio"
                  name="folder-mode"
                  checked={selectionMode === 'none'}
                  onChange={() => setSelectionMode('none')}
                />
                <span>暂不归类（放入「未分类」）</span>
              </label>
            </div>
          </div>

          {saveError && (
            <p className="rounded-sm bg-danger-soft px-3 py-2 text-meta text-danger">
              {saveError}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line-subtle bg-surface-1 px-4 py-3 lg:px-5">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-sm bg-surface-2 px-4 py-1.5 text-ui font-medium text-fg-2 shadow-e1 transition-colors hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3 disabled:opacity-45 lg:min-h-0 lg:min-w-0"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleConfirmSave()}
            disabled={saving}
            className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-sm bg-accent px-5 py-1.5 text-ui font-semibold text-on-accent transition-colors hover:bg-accent-hover active:bg-accent-press disabled:opacity-45 lg:min-h-0 lg:min-w-0"
          >
            {saving ? '保存中…' : '确认收藏'}
          </button>
        </div>
      </motion.div>
    </div>
  )
}
