import { useEffect, useState } from 'react'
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

    void fetch(`${apiBaseUrl}/api/favorites/recommend_folder`, {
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

      const response = await fetch(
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
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/55 p-3 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="确认收藏与 AI 智能分类"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-3xl border border-slate-200 bg-[#f7f7f5] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200/80 bg-white/90 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-full bg-slate-900 px-2.5 py-0.5 text-[11px] font-semibold text-[#f3c969]">
              {target.favoriteType === 'course' ? '整门课程收藏' : '单页板书收藏'}
            </span>
            <h3 className="text-sm font-semibold text-slate-900">
              确认名称与归类文件夹
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-500 hover:text-slate-800 disabled:opacity-50"
          >
            关闭
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* AI 推荐提示栏 */}
          <div className="rounded-2xl border border-amber-200/80 bg-amber-50/75 px-4 py-3 text-xs">
            {recommending ? (
              <div className="flex items-center gap-2 text-amber-900">
                <span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" />
                AI 正在结合现有文件夹与内容为您智能归类…
              </div>
            ) : recommendError ? (
              <p className="text-amber-800">
                自动分类提示：{recommendError}，请手动选择或新建文件夹。
              </p>
            ) : (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-amber-200/70 px-2 py-0.5 text-[10px] font-semibold text-amber-950">
                    AI 智能推荐
                  </span>
                  <span className="font-semibold text-slate-900">
                    {aiMatchedExisting
                      ? `放入现有文件夹「${aiRecommendedName}」`
                      : aiRecommendedName
                        ? `建议新建文件夹「${aiRecommendedName}」`
                        : '请确认归属文件夹'}
                  </span>
                </div>
                {aiReason && (
                  <p className="leading-5 text-slate-600">{aiReason}</p>
                )}
              </div>
            )}
          </div>

          {/* 重命名输入框 */}
          <div>
            <label
              htmlFor="favorite-custom-name"
              className="block text-xs font-semibold text-slate-700"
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
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none transition focus:border-slate-900"
            />
          </div>

          {/* 文件夹选择区 */}
          <div className="space-y-2.5">
            <p className="text-xs font-semibold text-slate-700">归属文件夹</p>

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
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'border-slate-900 bg-slate-900 text-white shadow-xs'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span>📁</span>
                      <span>{folder.name}</span>
                      {aiMatchedExisting &&
                        aiRecommendedName === folder.name && (
                          <span className="rounded-full bg-[#f3c969] px-1.5 py-0.2 text-[10px] font-semibold text-slate-900">
                            推荐
                          </span>
                        )}
                    </button>
                  )
                })}
              </div>
            )}

            <div className="rounded-2xl border border-slate-200/80 bg-white p-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800">
                <input
                  type="radio"
                  name="folder-mode"
                  checked={selectionMode === 'new'}
                  onChange={() => setSelectionMode('new')}
                />
                <span>
                  + 新建文件夹并放入
                  {!aiMatchedExisting && aiRecommendedName && (
                    <span className="ml-1.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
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
                  className="mt-2 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-slate-900 focus:bg-white"
                />
              )}

              <label className="mt-2.5 flex cursor-pointer items-center gap-2 border-t border-slate-100 pt-2.5 text-xs text-slate-600">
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
            <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600">
              {saveError}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200/80 bg-white/80 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-full border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleConfirmSave()}
            disabled={saving}
            className="rounded-full bg-slate-900 px-5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-700 disabled:opacity-50"
          >
            {saving ? '保存中…' : '确认收藏'}
          </button>
        </div>
      </div>
    </div>
  )
}
