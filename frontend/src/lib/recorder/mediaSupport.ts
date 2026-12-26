export type AudioExt = 'webm' | 'm4a' | 'ogg'

export type MicRoute = 'builtin_mic' | 'default'

export interface AudioInputDeviceLike {
  kind?: string
  deviceId?: string
  label?: string
}

export interface ClassroomStreamResult {
  stream: MediaStream
  usedPreferredBuiltInMic: boolean
}

export interface RecorderFormat {
  mimeType: string
  ext: AudioExt
}

export interface RecorderErrorInfo {
  code: string
  title: string
  detail: string
  guides?: string[]
  canRetry: boolean
}

const DEFAULT_FORMAT_CANDIDATES: readonly RecorderFormat[] = [
  { mimeType: 'audio/webm;codecs=opus', ext: 'webm' },
  { mimeType: 'audio/webm', ext: 'webm' },
  { mimeType: 'audio/mp4;codecs=mp4a.40.2', ext: 'm4a' },
  { mimeType: 'audio/mp4', ext: 'm4a' },
  { mimeType: 'audio/ogg;codecs=opus', ext: 'ogg' },
]

const APPLE_FORMAT_CANDIDATES: readonly RecorderFormat[] = [
  DEFAULT_FORMAT_CANDIDATES[2],
  DEFAULT_FORMAT_CANDIDATES[3],
  DEFAULT_FORMAT_CANDIDATES[0],
  DEFAULT_FORMAT_CANDIDATES[1],
  DEFAULT_FORMAT_CANDIDATES[4],
]

/**
 * 远场录老师约束：
 * - 关闭 AEC/NS/AGC，防止 WebRTC 语音通话算法吞掉远场弱人声或引发泵噪
 * - 严禁设置 sampleRate，交由浏览器原生采样并由后端 ffmpeg 高质量重采样到 16k
 */
export const CLASSROOM_AUDIO_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    channelCount: { ideal: 1 },
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  },
}

const HEADSET_OR_BLUETOOTH_KEYWORDS: readonly string[] = [
  'bluetooth',
  'hands-free',
  'handsfree',
  'headset',
  'airpods',
  'freebuds',
  'earbuds',
  'buds',
  'headphone',
  'earphone',
  '耳机',
  '蓝牙',
]

const EXPLICIT_BUILTIN_MIC_KEYWORDS: readonly string[] = [
  'built-in',
  'built in',
  'internal',
  'microphone array',
  '麦克风阵列',
  '内置',
]

const DEFAULT_BUILTIN_MIC_KEYWORDS: readonly string[] = ['默认']

function matchesAnyKeyword(
  normalizedLabel: string,
  keywords: readonly string[],
): boolean {
  return keywords.some((kw) => normalizedLabel.includes(kw))
}

function isHeadsetOrBluetoothLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase()
  if (!normalized) return false
  return matchesAnyKeyword(normalized, HEADSET_OR_BLUETOOTH_KEYWORDS)
}

/**
 * 从浏览器枚举到的音频设备列表中挑选机身内置麦克风 deviceId：
 * - 仅考虑 kind === 'audioinput' 且拥有非空 label 与 deviceId 的设备
 * - 优先排除蓝牙/有线耳机麦与 Windows communications 虚拟通话设备
 * - 按明确内置麦关键词（built-in / internal / microphone array / 内置，非 default 虚拟 ID 优先）
 *   到非耳机默认麦关键词（默认）逐级匹配；全空 label 或无内置麦时安全返回 null
 */
export function pickPreferredBuiltInMicDeviceId(
  devices: readonly AudioInputDeviceLike[] | null | undefined,
): string | null {
  if (!Array.isArray(devices) || devices.length === 0) return null

  const candidates: Array<{ deviceId: string; lowerId: string; lowerLabel: string }> = []
  for (const device of devices) {
    if (!device || device.kind !== 'audioinput') continue
    const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : ''
    const label = typeof device.label === 'string' ? device.label.trim() : ''
    if (!deviceId || !label) continue
    const lowerId = deviceId.toLowerCase()
    if (lowerId === 'communications') continue
    const lowerLabel = label.toLowerCase()
    if (matchesAnyKeyword(lowerLabel, HEADSET_OR_BLUETOOTH_KEYWORDS)) continue
    candidates.push({ deviceId, lowerId, lowerLabel })
  }

  if (candidates.length === 0) return null

  const concreteBuiltIn = candidates.find(
    (item) =>
      item.lowerId !== 'default' &&
      matchesAnyKeyword(item.lowerLabel, EXPLICIT_BUILTIN_MIC_KEYWORDS),
  )
  if (concreteBuiltIn) return concreteBuiltIn.deviceId

  const anyBuiltIn = candidates.find((item) =>
    matchesAnyKeyword(item.lowerLabel, EXPLICIT_BUILTIN_MIC_KEYWORDS),
  )
  if (anyBuiltIn) return anyBuiltIn.deviceId

  const defaultNonHeadset = candidates.find((item) =>
    matchesAnyKeyword(item.lowerLabel, DEFAULT_BUILTIN_MIC_KEYWORDS),
  )
  if (defaultNonHeadset) return defaultNonHeadset.deviceId

  return null
}

export async function resolvePreferredBuiltInMicDeviceId(): Promise<
  string | null
> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.enumerateDevices !== 'function'
  ) {
    return null
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    return pickPreferredBuiltInMicDeviceId(devices)
  } catch {
    return null
  }
}

function isStreamUsingHeadsetLabel(stream: MediaStream): boolean {
  const track = stream.getAudioTracks?.()[0]
  const label = typeof track?.label === 'string' ? track.label.trim() : ''
  if (!label) return false
  return isHeadsetOrBluetoothLabel(label)
}

const MIC_PERMISSION_GUIDES: string[] = [
  'iPhone：设置 › Safari › 麦克风 设为「询问」或「允许」，或在地址栏「大小」› 网站设置 › 麦克风',
  '安卓 Chrome：点地址栏左侧图标 › 权限 › 麦克风 › 允许',
  '电脑：点地址栏锁形图标 › 麦克风 › 允许，然后刷新',
]

export function createRecorderNamedError(name: string, message: string): Error {
  const err = new Error(message)
  err.name = name
  return err
}

export function isAppleWebKit(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  if (/iPhone|iPad|iPod/.test(ua)) return true
  if (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1) return true
  if (
    /Safari\//.test(ua) &&
    !/Chrome|CriOS|Chromium|Edg|EdgiOS|FxiOS|Firefox|OPR/.test(ua)
  ) {
    return true
  }
  return false
}

export function isWeChat(): boolean {
  if (typeof navigator === 'undefined') return false
  return /MicroMessenger/i.test(navigator.userAgent || '')
}

export function isSecureMediaContext(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(
      navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function',
    )
  )
}

export function isRecorderSupported(): boolean {
  return (
    isSecureMediaContext() &&
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder === 'function'
  )
}

export function inferExtFromMimeType(
  mimeType: string | undefined | null,
): AudioExt {
  const lower = (mimeType || '').toLowerCase()
  if (lower.includes('mp4')) return 'm4a'
  if (lower.includes('ogg')) return 'ogg'
  return 'webm'
}

export function pickRecorderFormat(): RecorderFormat {
  const candidates = isAppleWebKit()
    ? APPLE_FORMAT_CANDIDATES
    : DEFAULT_FORMAT_CANDIDATES

  if (
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder === 'function' &&
    typeof window.MediaRecorder.isTypeSupported === 'function'
  ) {
    for (const candidate of candidates) {
      try {
        if (window.MediaRecorder.isTypeSupported(candidate.mimeType)) {
          return candidate
        }
      } catch {
        // 某些旧版内核对未知 codec 字符串可能抛错，继续尝试下一候选
      }
    }
  }

  return { mimeType: '', ext: 'webm' }
}

export async function requestClassroomStreamWithMeta(
  preferredDeviceId?: string | null,
): Promise<ClassroomStreamResult> {
  if (!isSecureMediaContext()) {
    throw createRecorderNamedError(
      'InsecureContextError',
      '需要在 HTTPS 安全连接下才能录音',
    )
  }

  const trimmedId =
    typeof preferredDeviceId === 'string' ? preferredDeviceId.trim() : ''

  if (trimmedId) {
    const preferredConstraints: MediaStreamConstraints = {
      audio: {
        channelCount: { ideal: 1 },
        deviceId: { ideal: trimmedId },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    }
    try {
      const stream =
        await navigator.mediaDevices.getUserMedia(preferredConstraints)
      return {
        stream,
        usedPreferredBuiltInMic: !isStreamUsingHeadsetLabel(stream),
      }
    } catch (error) {
      const errName = error instanceof Error ? error.name : ''
      if (
        errName !== 'OverconstrainedError' &&
        errName !== 'NotFoundError' &&
        errName !== 'TypeError' &&
        !(error instanceof TypeError)
      ) {
        throw error
      }
      // 指定 ideal 机身麦仍被个别内核拒绝时，无缝回退到标准远场约束
    }
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia(
      CLASSROOM_AUDIO_CONSTRAINTS,
    )
    return { stream, usedPreferredBuiltInMic: false }
  } catch (error) {
    const errName = error instanceof Error ? error.name : ''
    if (
      errName === 'OverconstrainedError' ||
      errName === 'TypeError' ||
      error instanceof TypeError
    ) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      return { stream, usedPreferredBuiltInMic: false }
    }
    throw error
  }
}

export async function requestClassroomStream(
  preferredDeviceId?: string | null,
): Promise<MediaStream> {
  const result = await requestClassroomStreamWithMeta(preferredDeviceId)
  return result.stream
}

export function mapGetUserMediaError(error: unknown): RecorderErrorInfo {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : ''

  if (name === 'InsecureContextError' || !isSecureMediaContext()) {
    return {
      code: 'insecure-context',
      title: '需要在 HTTPS 安全连接下才能录音',
      detail:
        '当前页面未运行在安全连接下，浏览器禁止访问麦克风。请改用 HTTPS 地址打开，或改为导入录音文件。',
      canRetry: false,
    }
  }

  if (
    name === 'UnsupportedRecorderError' ||
    typeof window === 'undefined' ||
    typeof window.MediaRecorder !== 'function'
  ) {
    return {
      code: 'unsupported-recorder',
      title: '当前浏览器不支持直录',
      detail:
        '当前浏览器不支持直录，请用系统浏览器打开或改用下方「导入录音文件」',
      canRetry: false,
    }
  }

  if (name === 'RecorderLockError') {
    return {
      code: 'lock-conflict',
      title: '另一个页面正在录音',
      detail: '另一个页面正在录音，请先结束那边的录音',
      canRetry: true,
    }
  }

  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return {
      code: 'permission-denied',
      title: '麦克风权限被拒绝',
      detail: '请在浏览器中允许本页使用麦克风后重试。',
      guides: MIC_PERMISSION_GUIDES,
      canRetry: true,
    }
  }

  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return {
      code: 'device-not-found',
      title: '未检测到可用的麦克风设备',
      detail: '请检查麦克风是否已连接或被系统禁用，确认后重试。',
      canRetry: true,
    }
  }

  if (name === 'NotReadableError' || name === 'AbortError') {
    return {
      code: 'device-busy',
      title: '麦克风正被其他应用占用',
      detail:
        '麦克风正被其他应用占用（如微信通话、系统录音机、会议软件），请关闭后重试',
      canRetry: true,
    }
  }

  return {
    code: 'unknown',
    title: '无法启动麦克风录音',
    detail:
      error instanceof Error && error.message
        ? error.message
        : '麦克风初始化失败，请重试或改为导入录音文件',
    canRetry: true,
  }
}
