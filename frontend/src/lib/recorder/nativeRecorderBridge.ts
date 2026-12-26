import type { RecorderErrorInfo } from './mediaSupport'

export const NATIVE_READ_CHUNK_BYTES = 512 * 1024
export const NATIVE_DEFAULT_MIME_TYPE = 'audio/mp4'

const MAX_READ_ITERATIONS = 4096

export type NativeRecorderState =
  | 'idle'
  | 'recording'
  | 'paused'
  | 'stopping'
  | 'stopped'
  | 'error'

export type NativeMicRoute = 'builtin_mic' | 'default'

export interface NativeAvailabilityInfo {
  available: boolean
  platform: string
  apiLevel: number
  recordingActive?: boolean
}

export interface NativeStartResult {
  sessionId: string
  fileName: string
  mimeType: string
  createdAt?: number
  micRoute?: NativeMicRoute | string
  micLabel?: string
}

export interface NativeControlResult {
  state: NativeRecorderState | string
  elapsedMs?: number
  bytesWritten?: number
  micRoute?: NativeMicRoute | string
  micLabel?: string
}

export interface NativeRecordingStatus {
  state: NativeRecorderState | string
  sessionId: string | null
  elapsedMs: number
  bytesWritten: number
  level: number
  micRoute?: NativeMicRoute | string
  micLabel?: string
  errorCode?: string | null
  errorMessage?: string | null
}

export interface NativeStopResult {
  sessionId: string
  fileName: string
  mimeType: string
  sizeBytes: number
  durationMs: number
  createdAt?: number
}

export interface NativeChunkResult {
  sessionId: string
  offset: number
  bytesRead: number
  totalBytes: number
  eof: boolean
  data: string
}

export interface NativePendingRecording {
  sessionId: string
  fileName: string
  mimeType: string
  sizeBytes: number
  durationMs: number
  createdAt: number
  updatedAt?: number
}

export interface ClassroomNativeRecorderPlugin {
  isAvailable(): Promise<{
    available?: boolean
    platform?: string
    apiLevel?: number
    recordingActive?: boolean
  }>
  startRecording(options?: { sessionId?: string }): Promise<NativeStartResult>
  pauseRecording(): Promise<NativeControlResult>
  resumeRecording(): Promise<NativeControlResult>
  getStatus(): Promise<NativeRecordingStatus>
  stopRecording(): Promise<NativeStopResult>
  readRecordingChunk(options: {
    sessionId: string
    offset: number
    length: number
  }): Promise<NativeChunkResult>
  discardRecording(options: { sessionId: string }): Promise<{ deleted?: boolean }>
  getPendingRecordings(): Promise<{ recordings?: NativePendingRecording[] }>
}

interface CapacitorWindowLike {
  Capacitor?: {
    Plugins?: {
      ClassroomNativeRecorder?: Partial<ClassroomNativeRecorderPlugin>
    }
  }
}

export interface AssembleNativeFileOptions {
  sessionId: string
  fileName?: string
  mimeType?: string
  lastModified?: number
  chunkSize?: number
  signal?: AbortSignal
  onProgress?: (loadedBytes: number, totalBytes: number) => void
}

const ANDROID_MIC_PERMISSION_GUIDES: string[] = [
  '点击「重试」并在系统弹窗中选择「使用应用时允许」麦克风权限',
  '若此前点了拒绝：前往手机「设置 › 应用 › AI私教工作台 › 权限 › 麦克风」设为允许',
  '如需在通知栏查看保活提示，可同时开启本应用的「通知」权限',
]

export function getNativeRecorderPlugin(): ClassroomNativeRecorderPlugin | null {
  if (typeof window === 'undefined') return null
  const candidate = (window as unknown as CapacitorWindowLike).Capacitor?.Plugins
    ?.ClassroomNativeRecorder
  if (!candidate || typeof candidate !== 'object') return null

  const requiredMethods: Array<keyof ClassroomNativeRecorderPlugin> = [
    'isAvailable',
    'startRecording',
    'pauseRecording',
    'resumeRecording',
    'getStatus',
    'stopRecording',
    'readRecordingChunk',
    'discardRecording',
    'getPendingRecordings',
  ]
  for (const method of requiredMethods) {
    if (typeof candidate[method] !== 'function') {
      return null
    }
  }
  return candidate as ClassroomNativeRecorderPlugin
}

export function isNativeRecorderPresent(): boolean {
  return getNativeRecorderPlugin() !== null
}

export async function probeNativeRecorder(): Promise<NativeAvailabilityInfo> {
  const plugin = getNativeRecorderPlugin()
  if (!plugin) {
    return { available: false, platform: 'web', apiLevel: 0 }
  }
  try {
    const res = await plugin.isAvailable()
    if (res && res.available === true) {
      return {
        available: true,
        platform: typeof res.platform === 'string' ? res.platform : 'android',
        apiLevel: typeof res.apiLevel === 'number' ? res.apiLevel : 0,
        recordingActive: Boolean(res.recordingActive),
      }
    }
  } catch {
    // 探测异常时安静回退到标准 Web 录音路径
  }
  return { available: false, platform: 'web', apiLevel: 0 }
}

export function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (!base64) return new Uint8Array(new ArrayBuffer(0))
  const binary = globalThis.atob(base64)
  const len = binary.length
  const bytes = new Uint8Array(new ArrayBuffer(len))
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function normalizeNativeLevel(level: unknown): number {
  const value = typeof level === 'number' && Number.isFinite(level) ? level : 0
  return Math.max(0, Math.min(1, value))
}

export function normalizeNativeMicRoute(route: unknown): NativeMicRoute {
  return route === 'builtin_mic' ? 'builtin_mic' : 'default'
}

export function normalizeNativeMicLabel(
  label: unknown,
  route: NativeMicRoute,
): string {
  if (typeof label === 'string' && label.trim().length > 0) {
    return label.trim()
  }
  return route === 'builtin_mic' ? '手机机身麦克风' : '系统默认麦克风'
}

export function buildNativeFileName(
  sessionId: string,
  createdAt?: number,
  providedName?: string,
): string {
  const trimmed = (providedName || '').trim()
  if (trimmed) {
    return trimmed.toLowerCase().endsWith('.m4a') ? trimmed : `${trimmed}.m4a`
  }
  const d = new Date(createdAt ?? Date.now())
  const pad2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
  const suffix = sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-6) || '1'
  return `课堂直录-${stamp}-${suffix}.m4a`
}

export async function assembleNativeRecordingFile(
  options: AssembleNativeFileOptions,
): Promise<File> {
  const plugin = getNativeRecorderPlugin()
  if (!plugin) {
    throw new Error('当前环境未检测到原生录音组件')
  }

  const chunkSize = Math.max(
    64 * 1024,
    Math.min(1024 * 1024, options.chunkSize ?? NATIVE_READ_CHUNK_BYTES),
  )
  const parts: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  let totalBytes = 0

  for (let iter = 0; iter < MAX_READ_ITERATIONS; iter += 1) {
    if (options.signal?.aborted) {
      throw new Error('已取消读取原生录音')
    }

    const chunk = await plugin.readRecordingChunk({
      sessionId: options.sessionId,
      offset,
      length: chunkSize,
    })

    if (typeof chunk.totalBytes === 'number' && chunk.totalBytes >= 0) {
      totalBytes = chunk.totalBytes
    }

    const decoded = chunk.data ? decodeBase64ToBytes(chunk.data) : null
    const actualRead = decoded ? decoded.byteLength : 0
    const reportedRead =
      typeof chunk.bytesRead === 'number' && chunk.bytesRead >= 0
        ? chunk.bytesRead
        : actualRead

    if (decoded && decoded.byteLength > 0) {
      parts.push(decoded)
    }

    const advance = actualRead > 0 ? actualRead : reportedRead
    offset += advance
    options.onProgress?.(offset, totalBytes || offset)

    if (chunk.eof || (totalBytes > 0 && offset >= totalBytes)) {
      break
    }
    if (advance <= 0) {
      throw new Error('读取原生录音分片中断，请重试')
    }
  }

  const totalAssembled = parts.reduce((sum, part) => sum + part.byteLength, 0)
  if (totalAssembled <= 0) {
    throw new Error('本机原生录音文件为空或已丢失')
  }

  const fileName = buildNativeFileName(
    options.sessionId,
    options.lastModified,
    options.fileName,
  )
  const baseMime =
    (options.mimeType || NATIVE_DEFAULT_MIME_TYPE).split(';')[0]?.trim() ||
    NATIVE_DEFAULT_MIME_TYPE

  return new File(parts, fileName, {
    type: baseMime,
    lastModified: options.lastModified ?? Date.now(),
  })
}

export async function listPendingNativeRecordings(): Promise<
  NativePendingRecording[]
> {
  const plugin = getNativeRecorderPlugin()
  if (!plugin) return []
  try {
    const res = await plugin.getPendingRecordings()
    const items = Array.isArray(res?.recordings) ? res.recordings : []
    return items.filter(
      (item) =>
        item &&
        typeof item.sessionId === 'string' &&
        item.sessionId.length > 0 &&
        typeof item.sizeBytes === 'number' &&
        item.sizeBytes > 0,
    )
  } catch {
    return []
  }
}

export async function discardNativeRecording(
  sessionId: string,
): Promise<boolean> {
  const plugin = getNativeRecorderPlugin()
  if (!plugin || !sessionId) return false
  try {
    const res = await plugin.discardRecording({ sessionId })
    return Boolean(res?.deleted ?? true)
  } catch {
    return false
  }
}

export function mapNativeRecorderError(error: unknown): RecorderErrorInfo {
  const errObj =
    error && typeof error === 'object'
      ? (error as { code?: unknown; name?: unknown; message?: unknown })
      : null
  const rawCode = String(errObj?.code ?? errObj?.name ?? '').toUpperCase()
  const rawMsg = String(errObj?.message ?? '').trim()
  const lowerMsg = rawMsg.toLowerCase()

  if (
    rawCode.includes('PERMISSION') ||
    rawCode === 'NOTALLOWEDERROR' ||
    lowerMsg.includes('permission') ||
    lowerMsg.includes('record_audio') ||
    lowerMsg.includes('securityexception')
  ) {
    return {
      code: 'permission-denied',
      title: '麦克风权限被拒绝',
      detail: '安卓系统未授予麦克风权限，无法启动后台保活录音。',
      guides: ANDROID_MIC_PERMISSION_GUIDES,
      canRetry: true,
    }
  }

  if (
    rawCode.includes('BUSY') ||
    rawCode.includes('IN_USE') ||
    lowerMsg.includes('busy') ||
    lowerMsg.includes('in use')
  ) {
    return {
      code: 'device-busy',
      title: '麦克风正被其他应用占用',
      detail:
        '麦克风正被其他应用占用（如微信语音/电话、系统录音机），请关闭后重试。',
      canRetry: true,
    }
  }

  if (
    rawCode.includes('STORAGE') ||
    rawCode.includes('SPACE') ||
    lowerMsg.includes('enospc') ||
    lowerMsg.includes('no space')
  ) {
    return {
      code: 'storage-full',
      title: '手机剩余存储空间不足',
      detail: '手机可用存储空间不足，清理空间后重试即可。',
      canRetry: true,
    }
  }

  if (rawCode.includes('FGS') || lowerMsg.includes('foreground')) {
    return {
      code: 'foreground-service-error',
      title: '无法启动后台保活录音服务',
      detail:
        '请保持应用在前台时点击开始录制，并确认已授予麦克风权限后重试。',
      guides: ANDROID_MIC_PERMISSION_GUIDES,
      canRetry: true,
    }
  }

  const hasSafeChineseMsg =
    rawMsg.length > 0 &&
    /[\u4e00-\u9fa5]/.test(rawMsg) &&
    !/exception|stacktrace|java\.|kotlin\.|android\./i.test(rawMsg)

  return {
    code: 'native-recorder-error',
    title: '原生录音启动失败',
    detail: hasSafeChineseMsg
      ? rawMsg
      : '安卓原生录音服务初始化失败，请重试或改为导入录音文件。',
    canRetry: true,
  }
}
