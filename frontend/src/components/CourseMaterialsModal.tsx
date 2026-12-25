import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from './ui'
import {
  COURSEWARE_ACCEPT,
  IMAGE_ACCEPT,
  MAX_IMAGE_COUNT,
  consumeFileInputChange,
  mergeSelectedImages,
  removeSelectedImageByKey,
  validateCoursewareFile,
  type CourseMaterialItem,
  type CourseMaterialsMode,
  type CourseMaterialsResponse,
  type CourseMaterialsSummary,
  type SelectedImageItem,
} from '../lib/courseMaterials'
import { submitCourseMaterials } from '../lib/courseMaterialsSubmit'
import { formatDateTime } from '../lib/dateTime'
import type { UploadProgress } from '../lib/upload'

export interface CourseMaterialsModalProps {
  open: boolean
  taskId: number
  courseTitle: string
  materials: readonly CourseMaterialItem[]
  materialsSummary: CourseMaterialsSummary | null
  maxUploadSize: number
  maxUploadSizeLabel: string
  onClose: () => void
  onUpdated: (payload: CourseMaterialsResponse) => void
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export default function CourseMaterialsModal({
  open,
  taskId,
  courseTitle,
  materials,
  materialsSummary,
  maxUploadSize,
  maxUploadSizeLabel,
  onClose,
  onUpdated,
}: CourseMaterialsModalProps) {
  const [pptFile, setPptFile] = useState<File | null>(null)
  const [images, setImages] = useState<SelectedImageItem[]>([])
  const [mode, setMode] = useState<CourseMaterialsMode>('append_only')
  const [submitting, setSubmitting] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const imageUrlsRef = useRef<string[]>([])

  const clearLocalSelections = () => {
    for (const url of imageUrlsRef.current) {
      try {
        URL.revokeObjectURL(url)
      } catch {
        // 忽略释放异常
      }
    }
    imageUrlsRef.current = []
    setPptFile(null)
    setImages([])
    setErrorText(null)
    setUploadProgress(null)
  }

  useEffect(() => {
    return () => {
      for (const url of imageUrlsRef.current) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          // 忽略释放异常
        }
      }
      imageUrlsRef.current = []
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, submitting, onClose])

  const summary = useMemo<CourseMaterialsSummary>(() => {
    if (materialsSummary) return materialsSummary
    const pptCount = materials.filter((item) => item.kind === 'ppt').length
    const imageCount = materials.filter((item) => item.kind === 'image').length
    return {
      ppt_count: pptCount,
      image_count: imageCount,
      total_count: pptCount + imageCount,
      ppt_chars: 0,
      image_chars: 0,
    }
  }, [materials, materialsSummary])

  if (!open) return null

  const hasDraftFiles = Boolean(pptFile) || images.length > 0

  const uploadPercent =
    uploadProgress && uploadProgress.total > 0
      ? Math.min(100, Math.round((uploadProgress.loaded / uploadProgress.total) * 100))
      : 0

  const handlePickPpt = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = consumeFileInputChange(event.target)
    if (!files.length) return
    const candidate = files[0]
    const err = validateCoursewareFile(candidate, maxUploadSize, maxUploadSizeLabel)
    if (err) {
      setErrorText(err)
      return
    }
    setPptFile(candidate)
    setErrorText(null)
  }

  const handlePickImages = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = consumeFileInputChange(event.target)
    if (!files.length) return
    const merged = mergeSelectedImages(images, files, {
      maxCount: MAX_IMAGE_COUNT,
      allowSameName: true,
    })
    if (merged.error) {
      setErrorText(merged.error)
      return
    }
    for (const item of merged.added) {
      if (item.url) imageUrlsRef.current.push(item.url)
    }
    setImages(merged.items)
    setErrorText(null)
  }

  const handleRemoveImage = (key: string) => {
    const { items, removed } = removeSelectedImageByKey(images, key)
    if (removed?.url) {
      imageUrlsRef.current = imageUrlsRef.current.filter((u) => u !== removed.url)
    }
    setImages(items)
    setErrorText(null)
  }

  const handleSubmit = async () => {
    if (!hasDraftFiles || submitting) return
    setSubmitting(true)
    setErrorText(null)
    setUploadProgress({ loaded: 0, total: 1 })

    try {
      const response = await submitCourseMaterials({
        taskId,
        pptFile,
        imageFiles: images.map((item) => item.file),
        mode,
        onProgress: setUploadProgress,
      })
      clearLocalSelections()
      onUpdated(response)
      onClose()
    } catch (err) {
      setErrorText(
        err instanceof Error && err.message.trim()
          ? err.message
          : '补充资料失败，请稍后重试',
      )
    } finally {
      setSubmitting(false)
      setUploadProgress(null)
    }
  }

  const statusStageText =
    uploadPercent < 100
      ? `正在上传补充资料（${uploadPercent}%）…`
      : mode === 'reorganize'
        ? '正在结合已有逐字稿与新资料重排讲义与板书（不重转录音）…'
        : '正在解析 PPT / 板书图片并写入本课资料…'

  return (
    <div
      data-testid="course-materials-modal"
      className="fixed inset-0 z-modal flex items-end justify-center lg:items-center lg:p-6"
    >
      <div
        className="modal-scrim fixed inset-0"
        aria-hidden="true"
        onClick={() => {
          if (!submitting) onClose()
        }}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="course-materials-title"
        className="relative z-10 flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-lg border border-line-subtle bg-surface-1 shadow-e3 lg:max-w-xl lg:rounded-lg"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-line-subtle px-5 py-4">
          <div className="min-w-0">
            <h2
              id="course-materials-title"
              className="text-read font-semibold text-fg-1"
            >
              补充课件与板书图片
            </h2>
            <p className="mt-0.5 truncate text-meta text-fg-3">
              {courseTitle} · 绝不重新转写原录音
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="关闭补充资料窗口"
            className="inline-flex size-touch shrink-0 cursor-pointer items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-surface-3 hover:text-fg-1 disabled:opacity-40 lg:h-8 lg:w-8"
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="dark-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* 一、已附加资料清单 */}
          <section aria-label="本课已附加资料">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-ui font-medium text-fg-1">已附加资料</h3>
              <span className="rounded-xs bg-surface-2 px-2 py-0.5 text-meta tabular-nums text-fg-2">
                课件 {summary.ppt_count} 份 · 板书图 {summary.image_count} 张
              </span>
            </div>

            {materials.length === 0 ? (
              <p className="mt-2 rounded-md border border-dashed border-line bg-surface-2 px-3.5 py-3 text-meta text-fg-3">
                当前还没有补充课件或板书图片。下方添加后会持久关联到本课，伴读提问、举手答疑与出题可直接使用。
              </p>
            ) : (
              <ul
                data-testid="attached-materials-list"
                className="mt-2 max-h-36 space-y-1.5 overflow-y-auto rounded-md border border-line-subtle bg-surface-2 p-2.5"
              >
                {materials.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-xs bg-surface-1 px-2.5 py-1.5 text-meta"
                  >
                    <span className="flex min-w-0 items-center gap-2 text-fg-1">
                      <Icon
                        name={item.kind === 'ppt' ? 'file' : 'image'}
                        className="h-3.5 w-3.5 shrink-0 text-accent"
                      />
                      <span className="truncate">{item.filename}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-fg-3">
                      {item.chars > 0 ? `${item.chars} 字` : '已关联'}
                      {item.added_at ? ` · ${formatDateTime(item.added_at)}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 二、选择待补充文件 */}
          <section aria-label="选择新增资料" className="space-y-2.5">
            <h3 className="text-ui font-medium text-fg-1">添加新资料</h3>

            <input
              id="course-modal-ppt-input"
              data-testid="modal-ppt-input"
              type="file"
              accept={COURSEWARE_ACCEPT}
              disabled={submitting}
              className="sr-only"
              onChange={handlePickPpt}
            />
            <input
              id="course-modal-image-input"
              data-testid="modal-image-input"
              type="file"
              multiple
              accept={IMAGE_ACCEPT}
              disabled={submitting}
              className="sr-only"
              onChange={handlePickImages}
            />
            <input
              id="course-modal-camera-input"
              data-testid="modal-camera-input"
              type="file"
              accept={IMAGE_ACCEPT}
              capture="environment"
              disabled={submitting}
              className="sr-only"
              onChange={handlePickImages}
            />

            <div className="flex items-stretch gap-2">
              <label
                htmlFor="course-modal-ppt-input"
                data-testid="modal-ppt-trigger"
                className={`flex min-h-touch min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-line-subtle bg-surface-2 px-3 text-ui text-fg-1 transition-colors hover:border-line hover:bg-surface-3 active:bg-surface-3 ${
                  submitting ? 'pointer-events-none opacity-45' : ''
                }`}
              >
                <Icon name="file" className="h-4 w-4 shrink-0 text-fg-2" />
                <span className="truncate">
                  {pptFile ? '更换 PPT/PDF' : '＋ 课件 PPT/PDF'}
                </span>
              </label>

              <label
                htmlFor="course-modal-image-input"
                data-testid="modal-image-trigger"
                className={`flex min-h-touch min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-line-subtle bg-surface-2 px-3 text-ui text-fg-1 transition-colors hover:border-line hover:bg-surface-3 active:bg-surface-3 ${
                  submitting ? 'pointer-events-none opacity-45' : ''
                }`}
              >
                <Icon name="image" className="h-4 w-4 shrink-0 text-fg-2" />
                <span className="truncate">
                  {images.length > 0 ? `已选 ${images.length} 张图` : '＋ 板书图片'}
                </span>
              </label>

              <label
                htmlFor="course-modal-camera-input"
                data-testid="modal-camera-trigger"
                aria-label="拍照补充板书"
                title="拍照补充板书"
                className={`flex min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center rounded-sm border border-line-subtle bg-surface-2 px-2.5 text-fg-2 transition-colors hover:border-line hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3 ${
                  submitting ? 'pointer-events-none opacity-45' : ''
                }`}
              >
                <Icon name="camera" className="h-4 w-4" />
              </label>
            </div>

            {pptFile && (
              <div className="flex items-center justify-between gap-2 rounded-sm border border-line-subtle bg-surface-2 px-3 py-2 text-meta text-fg-1">
                <span className="truncate">
                  待补充课件：{pptFile.name}（{formatFileSize(pptFile.size)}）
                </span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setPptFile(null)}
                  className="inline-flex min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center rounded-xs px-2 text-meta text-fg-3 transition-colors hover:text-danger lg:min-h-0 lg:min-w-0 lg:px-1"
                >
                  移除
                </button>
              </div>
            )}

            {images.length > 0 && (
              <div className="rounded-sm border border-line-subtle bg-surface-2 p-2.5">
                <div className="mb-2 flex items-center justify-between text-meta text-fg-3">
                  <span>待补充板书图片 {images.length} 张</span>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      for (const item of images) {
                        if (item.url) URL.revokeObjectURL(item.url)
                      }
                      imageUrlsRef.current = []
                      setImages([])
                    }}
                    className="cursor-pointer text-meta text-fg-3 transition-colors hover:text-danger"
                  >
                    清空图片
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                  {images.map((item) => (
                    <div
                      key={item.key}
                      className="relative aspect-square overflow-hidden rounded-xs border border-line-subtle bg-surface-1"
                      title={item.file.name}
                    >
                      <img
                        src={item.url}
                        alt={item.file.name}
                        className="h-full w-full object-cover"
                      />
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleRemoveImage(item.key)}
                        aria-label={`移除图片 ${item.file.name}`}
                        className="absolute right-0.5 top-0.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-surface-1/90 text-meta text-fg-1 transition-colors hover:bg-danger hover:text-on-accent"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* 三、处理模式选择 */}
          <section aria-label="补充处理方式" className="space-y-2">
            <h3 className="text-ui font-medium text-fg-1">补充方式</h3>
            <div className="grid grid-cols-1 gap-2">
              <label
                data-testid="materials-mode-append"
                className={`flex min-h-touch cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${
                  mode === 'append_only'
                    ? 'border-accent bg-accent-soft'
                    : 'border-line-subtle bg-surface-2 hover:border-line'
                }`}
              >
                <input
                  type="radio"
                  name="course-materials-mode"
                  value="append_only"
                  checked={mode === 'append_only'}
                  disabled={submitting}
                  onChange={() => setMode('append_only')}
                  className="mt-1 accent-accent"
                />
                <div className="min-w-0">
                  <p className="text-ui font-medium text-fg-1">
                    仅补充进课程资料（默认 · 秒级）
                  </p>
                  <p className="mt-0.5 text-meta text-fg-2">
                    提取新课件与黑板照文本并持久追加到本课，立刻可用于伴读聊天提问、举手答疑与出题，不改动原板书。
                  </p>
                </div>
              </label>

              <label
                data-testid="materials-mode-reorganize"
                className={`flex min-h-touch cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${
                  mode === 'reorganize'
                    ? 'border-accent bg-accent-soft'
                    : 'border-line-subtle bg-surface-2 hover:border-line'
                }`}
              >
                <input
                  type="radio"
                  name="course-materials-mode"
                  value="reorganize"
                  checked={mode === 'reorganize'}
                  disabled={submitting}
                  onChange={() => setMode('reorganize')}
                  className="mt-1 accent-accent"
                />
                <div className="min-w-0">
                  <p className="text-ui font-medium text-fg-1">
                    融合更新课程板书（按需重排）
                  </p>
                  <p className="mt-0.5 text-meta text-fg-2">
                    结合已有完整逐字稿与全部累计课件/板书，重新生成讲义与自适应动态分页板书；异常时自动保留原课程不丢失。
                  </p>
                </div>
              </label>
            </div>
          </section>

          {submitting && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-md border border-line-subtle bg-surface-2 p-3"
            >
              <div className="flex items-center justify-between text-meta text-fg-2">
                <span>{statusStageText}</span>
                <span className="tabular-nums">{uploadPercent}%</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                <div
                  className="h-full rounded-full bg-accent transition-all duration-200"
                  style={{ width: `${Math.max(8, uploadPercent)}%` }}
                />
              </div>
            </div>
          )}

          {errorText && (
            <div
              role="alert"
              data-testid="materials-modal-error"
              className="rounded-sm bg-danger-soft px-3.5 py-2.5 text-meta text-danger"
            >
              {errorText}
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2.5 border-t border-line-subtle px-5 py-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] lg:pb-3.5">
          <Button
            variant="ghost"
            size="md"
            disabled={submitting}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            variant="primary"
            size="md"
            data-testid="materials-submit-btn"
            disabled={!hasDraftFiles || submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? '处理中…'
              : mode === 'reorganize'
                ? '融合更新板书'
                : '确认补充资料'}
          </Button>
        </footer>
      </div>
    </div>
  )
}
