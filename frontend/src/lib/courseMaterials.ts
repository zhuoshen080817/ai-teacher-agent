export const ALLOWED_COURSEWARE_EXTENSIONS = ['pptx', 'pdf'] as const
export const ALLOWED_IMAGE_EXTENSIONS = [
  'jpg',
  'jpeg',
  'png',
  'webp',
  'bmp',
  'gif',
] as const

export const MAX_IMAGE_SIZE = 20 * 1024 * 1024
export const MAX_IMAGE_COUNT = 12

/**
 * Android Capacitor BridgeWebChromeClient 在首项为 MIME 类型时保留通配 MIME 类型
 * 并附加 EXTRA_MIME_TYPES，避免以 ".pptx" 开头被错误收窄为单一格式。
 */
export const COURSEWARE_ACCEPT =
  'application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,.pdf,.pptx'

/** 纯 image/* 确保 Android WebView 稳定唤起系统相册/多选与相机捕获 */
export const IMAGE_ACCEPT = 'image/*'

const MIME_TO_IMAGE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
}

export interface SelectedImageItem {
  key: string
  file: File
  url: string
}

export interface CourseMaterialItem {
  id: string
  kind: 'ppt' | 'image'
  filename: string
  chars: number
  added_at: string
  mode?: string
  excerpt?: string
}

export interface CourseMaterialsSummary {
  ppt_count: number
  image_count: number
  total_count: number
  ppt_chars: number
  image_chars: number
}

export type CourseMaterialsMode = 'append_only' | 'reorganize'

export interface CourseMaterialsResponse {
  task_id: number
  mode: CourseMaterialsMode
  asr_called?: boolean
  reorganized?: boolean
  added_ppt_chars?: number
  added_image_chars?: number
  added_image_count?: number
  materials: CourseMaterialItem[]
  materials_summary: CourseMaterialsSummary
  materials_context?: string
  result?: string | null
  storyboard?: unknown[]
  mindmap_status?: string
  message?: string
  detail?: string
}

export function isSupportedCoursewareName(filename: string): boolean {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  return (ALLOWED_COURSEWARE_EXTENSIONS as readonly string[]).includes(ext)
}

export function validateCoursewareFile(
  file: File | null | undefined,
  maxBytes: number,
  maxSizeLabel: string,
): string | null {
  if (!file) return '请选择要上传的课件文件'
  if (!isSupportedCoursewareName(file.name)) {
    return '课件仅支持 .pptx 或 .pdf 格式'
  }
  if (file.size <= 0) {
    return `课件「${file.name}」为空文件（0 字节），无法上传`
  }
  if (file.size > maxBytes) {
    return `课件文件大小不能超过 ${maxSizeLabel}`
  }
  return null
}

/**
 * 兼容移动端相机/WebView 偶尔产出无后缀文件名（如 "image"）但带有 image/* MIME 的场景：
 * 若扩展名缺失且 MIME 属于支持格式，补齐标准扩展名以便后端校验。
 */
export function normalizeIncomingImageFile(file: File): File {
  const name = (file.name || '').trim()
  const ext = name.includes('.') ? (name.split('.').pop()?.toLowerCase() ?? '') : ''
  if ((ALLOWED_IMAGE_EXTENSIONS as readonly string[]).includes(ext)) {
    return file
  }
  const inferred = MIME_TO_IMAGE_EXT[(file.type || '').toLowerCase()]
  if (!inferred) {
    return file
  }
  const baseName = name || `board_${Date.now()}`
  const nextName = `${baseName}.${inferred}`
  try {
    return new File([file], nextName, {
      type: file.type || `image/${inferred === 'jpg' ? 'jpeg' : inferred}`,
      lastModified: file.lastModified || Date.now(),
    })
  } catch {
    return file
  }
}

export function isSupportedImageFile(file: File): boolean {
  const ext = file.name.includes('.')
    ? (file.name.split('.').pop()?.toLowerCase() ?? '')
    : ''
  if ((ALLOWED_IMAGE_EXTENSIONS as readonly string[]).includes(ext)) {
    return true
  }
  return Boolean(MIME_TO_IMAGE_EXT[(file.type || '').toLowerCase()])
}

export interface MergeSelectedImagesOptions {
  maxCount?: number
  maxSize?: number
  /**
   * 显式点选/拍照（allowSameName=true）时允许连续添加同名文件（如手机相机固定产出 image.jpg）；
   * 拖拽场景（allowSameName=false）按 name+size+lastModified 去重。
   */
  allowSameName?: boolean
  createObjectUrl?: (file: File) => string
  now?: () => number
}

export interface MergeSelectedImagesResult {
  items: SelectedImageItem[]
  added: SelectedImageItem[]
  error: string | null
}

let imageKeySeq = 0

export function mergeSelectedImages(
  existing: readonly SelectedImageItem[],
  incomingRaw: FileList | readonly File[] | null | undefined,
  options: MergeSelectedImagesOptions = {},
): MergeSelectedImagesResult {
  if (!incomingRaw) {
    return { items: [...existing], added: [], error: null }
  }
  const incoming = Array.from(incomingRaw).map(normalizeIncomingImageFile)
  if (!incoming.length) {
    return { items: [...existing], added: [], error: null }
  }

  const maxCount = options.maxCount ?? MAX_IMAGE_COUNT
  const maxSize = options.maxSize ?? MAX_IMAGE_SIZE
  const allowSameName = options.allowSameName ?? true
  const createUrl =
    options.createObjectUrl ??
    ((file: File) =>
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : '')
  const now = options.now ?? (() => Date.now())

  if (existing.length + incoming.length > maxCount) {
    return {
      items: [...existing],
      added: [],
      error: `一次最多上传 ${maxCount} 张图片，请分批补充`,
    }
  }

  for (const file of incoming) {
    if (!isSupportedImageFile(file)) {
      return {
        items: [...existing],
        added: [],
        error: `图片「${file.name || '未命名'}」格式不支持，请使用 JPG、PNG、WEBP 等常见格式`,
      }
    }
    if (file.size <= 0) {
      return {
        items: [...existing],
        added: [],
        error: `图片「${file.name || '未命名'}」为空文件（0 字节），无法上传`,
      }
    }
    if (file.size > maxSize) {
      return {
        items: [...existing],
        added: [],
        error: `图片「${file.name}」大小不能超过 20MB`,
      }
    }
  }

  const seenSignatures = allowSameName
    ? null
    : new Set(
        existing.map(
          (item) =>
            `${item.file.name}::${item.file.size}::${item.file.lastModified}`,
        ),
      )

  const added: SelectedImageItem[] = []
  for (const file of incoming) {
    const signature = `${file.name}::${file.size}::${file.lastModified}`
    if (seenSignatures) {
      if (seenSignatures.has(signature)) continue
      seenSignatures.add(signature)
    }
    imageKeySeq += 1
    added.push({
      key: `${file.name}::${file.size}::${now()}-${imageKeySeq}`,
      file,
      url: createUrl(file),
    })
  }

  if (added.length === 0) {
    return { items: [...existing], added: [], error: null }
  }

  return {
    items: [...existing, ...added],
    added,
    error: null,
  }
}

export function removeSelectedImageByKey(
  existing: readonly SelectedImageItem[],
  key: string,
  revokeObjectUrl?: (url: string) => void,
): { items: SelectedImageItem[]; removed: SelectedImageItem | null } {
  const target = existing.find((item) => item.key === key) ?? null
  if (target && target.url) {
    const revoke =
      revokeObjectUrl ??
      ((url: string) => {
        if (
          typeof URL !== 'undefined' &&
          typeof URL.revokeObjectURL === 'function'
        ) {
          URL.revokeObjectURL(url)
        }
      })
    revoke(target.url)
  }
  return {
    items: existing.filter((item) => item.key !== key),
    removed: target,
  }
}

/**
 * 统一处理文件 <input type="file"> 的 onChange：
 * 先拷贝 FileList 为稳定数组，再立即清空 target.value，确保连续选择同名文件也能再次触发 onChange。
 */
export function consumeFileInputChange(target: {
  files: FileList | readonly File[] | null
  value: string
}): File[] {
  const files = target.files ? Array.from(target.files) : []
  target.value = ''
  return files
}
