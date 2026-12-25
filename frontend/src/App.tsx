import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type DragEvent,
} from 'react'
import { motion } from 'motion/react'
import {
  BoardSuspenseFallback,
  Button,
  DrawerSuspenseFallback,
  Icon,
  IconButton,
  ModalSuspenseFallback,
  Toast,
} from './components/ui'
import { SPRINGS } from './styles/tokens'
import ChatPanel from './features/companion/ChatPanel'
import TopBar from './features/shell/TopBar'
import type { FavoriteTargetPayload } from './components/FavoriteConfirmModal'
import type {
  FavoriteRecord,
  FolderRecord,
  WrongQuestionRecord,
} from './components/FavoritesModal'
import MarkdownView from './components/MarkdownView'
import {
  loadClassroomRecorder,
  loadCourseMaterials,
  loadExamCenter,
  loadFavoriteConfirm,
  loadFavorites,
  loadMindmap,
  loadNotesDrawer,
  loadRecordingStore,
  loadRecoveryBanner,
  loadStage,
  prefetchClassroomRecorder,
  prefetchFavoriteConfirm,
  prefetchFavorites,
  prefetchMindmap,
  prefetchStage,
} from './lib/lazyModules'
import {
  COURSEWARE_ACCEPT,
  IMAGE_ACCEPT,
  MAX_IMAGE_COUNT,
  consumeFileInputChange,
  isSupportedCoursewareName,
  mergeSelectedImages,
  removeSelectedImageByKey,
  validateCoursewareFile,
  type CourseMaterialItem,
  type CourseMaterialsResponse,
  type CourseMaterialsSummary,
  type SelectedImageItem,
} from './lib/courseMaterials'
import type { RecordingSession } from './lib/recorder/recordingStore'
import { useStableCallback } from './lib/useStableCallback'

const Stage = lazy(loadStage)
const NotesDrawer = lazy(loadNotesDrawer)
const FavoriteConfirmModal = lazy(loadFavoriteConfirm)
const FavoritesModal = lazy(loadFavorites)
const MindmapModal = lazy(loadMindmap)
const ExamCenterModal = lazy(loadExamCenter)
const CourseMaterialsModal = lazy(loadCourseMaterials)
const ClassroomRecorder = lazy(loadClassroomRecorder)
const RecoveryBanner = lazy(loadRecoveryBanner)
import { audioBus } from './lib/audioBus'
import { beatsToStaticHtml } from './lib/boardUtils'
import { formatDateTime } from './lib/dateTime'
import {
  extractFallbackKeywords,
  matchKeywordTriggers,
  sanitizeBoardItemHtml,
  sliceSpokenText,
  type BeatKind,
  type TeachingBeat,
} from './lib/keywordTrigger'
import { splitSentences, streamSseText } from './lib/sentenceSync'
import {
  initialLiveState,
  isLiveActiveState,
  isLiveBusyState,
  liveReducer,
  type AgentCommand,
  type LiveState,
  type RemedialMode,
  type RemedialSegment,
} from './lib/liveReducer'
import {
  EXPLAINING_LINES,
  EXPLAIN_ERROR_LINES,
  FAILED_LINES,
  FINISHED_LINES,
  INTERRUPT_CUE_FALLBACKS,
  LISTENING_LINES,
  MIC_ERROR_LINES,
  NEED_NOTE_LINES,
  NO_SPEECH_LINES,
  PREPARE_LINES,
  QA_ERROR_LINES,
  READY_LINES,
  RESUME_CUE_FALLBACKS,
  THINKING_LINES,
  TTS_ERROR_LINES,
  pickLine,
} from './lib/teacherLines'
import { API_BASE_URL } from './lib/apiBase'
import {
  apiFetch,
  logoutAccessSession,
  onUnauthorized,
  startAuthStatusProbe,
  type AuthProbeHandle,
} from './lib/auth'
import AccessGate from './components/AccessGate'
import ColdStartOverlay from './components/ColdStartOverlay'
import {
  formatTtsErrorMessage,
  prefetchTts,
  setTtsSpeed,
} from './lib/tts'
import {
  resolveInitialCaption,
  StagePlaybackController,
} from './lib/stagePlaybackController'
import { uploadApiJson, uploadFilesInChunks } from './lib/upload'
import type { UploadProgress } from './lib/upload'

const MAX_UPLOAD_SIZE = 1536 * 1024 * 1024
const MAX_UPLOAD_SIZE_LABEL = '1.5GB'
const LARGE_FILE_WARNING_SIZE = 500 * 1024 * 1024
const LARGE_FILE_WARNING =
  '文件过大处理缓慢，建议先转为 MP3 格式以提升速度。'
const ALLOWED_AUDIO_EXTENSIONS = [
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'oga',
  'opus',
  'flac',
  'wma',
  'amr',
  'aiff',
  'aif',
  'mka',
  'webm',
  '3gp',
  'mp4',
  'caf',
  'ac3',
  'ape',
  'm4b',
]
function isSupportedCourseware(filename: string): boolean {
  return isSupportedCoursewareName(filename)
}
const POLL_INTERVAL = 2000
const RECOGNITION_TIMEOUT = 18000

type ConnectionStatus = 'loading' | 'connected' | 'error'
type Phase = 'idle' | 'uploading' | 'processing' | 'completed' | 'failed' | 'error'
type CopyState = 'idle' | 'copied' | 'error'
type ChatRole = 'user' | 'assistant'
type ChatAgent = 'companion' | 'teacher' | 'system'

interface ChatMessage {
  id: string
  role: ChatRole
  agent: ChatAgent
  content: string
}

type SelectedImage = SelectedImageItem

interface StoryboardStep {
  board_highlight: string
  highlight_lines: number[]
  speech_text: string
}

interface StoryboardQuiz {
  question: string
  options: string[]
  correct_answer: string
  explanation_correct: string
  explanation_wrong: string
  explanation_guess: string
}

interface StoryboardAction {
  type: 'speak' | 'animate'
  text?: string
  trigger?: string
  highlight_lines?: number[]
  ppt_page?: number | null
}

interface StoryboardSegment {
  segment_id: number
  speech_intro: string
  html_code: string
  animation_trigger: string
  beats?: TeachingBeat[]
  ppt_page?: number | null
  actions?: StoryboardAction[]
  // 旧分镜兼容字段
  speech_text: string
  board_content: string
  highlight_lines: number[]
  step_by_step: StoryboardStep[]
  quiz?: StoryboardQuiz | null
}

interface UploadResponse {
  task_id?: number
  filename?: string
  status?: string
  file_count?: number
  subject?: string
  ppt_chars?: number
  detail?: string
}

interface CompanionChatResponse {
  agent?: string
  action?: 'answer' | 'escalate'
  reply?: string
  focus?: string
  reason?: string
  detail?: string
}

interface RemedialResponse {
  agent?: string
  speech_intro?: string
  html_code?: string
  animation_trigger?: string
  beats?: unknown
  detail?: string
}

type FavoriteItem = FavoriteRecord

interface AskTeacherResponse {
  answer?: string
  intent?: string
  detail?: string
}

interface ExplainAgainResponse {
  explanation?: string
  detail?: string
}

interface QuickFeedbackState {
  kind: 'explain' | 'wrong' | 'correct' | 'guess'
  text: string
  streaming: boolean
  readyToContinue: boolean
  segmentIndex: number
  retryCount?: number
  chosenAnswer?: string
}

interface TeacherCueResponse {
  text?: string
  detail?: string
}

interface TtsInfo {
  model?: string
  voice?: string
  display_name?: string
}

/** 浏览器语音识别（非标准 API，需自行声明类型） */
interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  start: () => void
  stop: () => void
  abort: () => void
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
}

interface SpeechRecognitionEventLike {
  resultIndex: number
  results: {
    length: number
    [index: number]: {
      isFinal: boolean
      0: { transcript: string }
    }
  }
}

interface AsrSummary {
  completed: boolean
  total_chunks: number
  done_chunks: number
  failed_chunks: number
}

interface TaskDetail {
  task_id: number
  filename: string
  status: string
  result: string | null
  subject?: string
  course_name?: string | null
  folder_id?: number | null
  folder_name?: string | null
  is_course_favorited?: boolean
  progress?: number
  status_message?: string | null
  has_transcript?: boolean
  asr_summary?: AsrSummary | null
  storyboard?: StoryboardSegment[]
  mindmap_data?: string | null
  mindmap_status?: string
  materials?: CourseMaterialItem[]
  materials_summary?: CourseMaterialsSummary | null
  materials_context?: string
  created_at?: string
  detail?: string
}

interface TaskSummary {
  task_id: number
  filename: string
  subject?: string
  course_name?: string | null
  folder_id?: number | null
  folder_name?: string | null
  is_course_favorited?: boolean
  status: string
  has_result?: boolean
  has_mindmap?: boolean
  mindmap_status?: string
  created_at: string
}

function formatFileSize(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatSpeed(bytesPerSecond: number) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return '计算中'
  }
  if (bytesPerSecond >= 1024 * 1024) {
    return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`
  }
  return `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`
}

/** 音频去重键：文件名 + 大小相同即视为同一文件。 */
function audioFileKey(file: File) {
  return `${file.name}::${file.size}`
}

function fallbackCopy(text: string) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()

  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    document.body.removeChild(textarea)
  }
}

function splitNoteSegments(markdown: string) {
  return markdown
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((segment) => segment.trim())
    .filter(Boolean)
}

function toSpeechText(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```/g, ''))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[>#*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 从动态板书 HTML 中抽取纯文本，供「没听懂」重新讲解使用。 */
function htmlToPlainText(html: string) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1500)
}

function normalizeHighlightLines(value: unknown): number[] {
  if (!Array.isArray(value)) return []

  return value
    .filter(
      (line): line is number =>
        typeof line === 'number' &&
        Number.isFinite(line) &&
        Number.isInteger(line) &&
        line > 0,
    )
    .slice(0, 20)
}

function normalizeSteps(value: unknown): StoryboardStep[] {
  if (!Array.isArray(value)) return []

  return value
    .filter(
      (item): item is Record<string, unknown> =>
        typeof item === 'object' && item !== null,
    )
    .map((item) => ({
      board_highlight:
        typeof item.board_highlight === 'string'
          ? item.board_highlight.trim()
          : '',
      highlight_lines: normalizeHighlightLines(item.highlight_lines),
      speech_text:
        typeof item.speech_text === 'string' ? item.speech_text.trim() : '',
    }))
    .filter((step) => step.speech_text.length > 0)
    .slice(0, 8)
}

function normalizeQuiz(value: unknown): StoryboardQuiz | null {
  if (!value || typeof value !== 'object') return null

  const record = value as Record<string, unknown>
  const question =
    typeof record.question === 'string' ? record.question.trim() : ''
  const rawOptions = Array.isArray(record.options) ? record.options : []
  const options = rawOptions
    .filter((option): option is string => typeof option === 'string')
    .map((option) => option.replace(/^[A-Da-d]\s*[.、):：]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 4)

  if (!question || options.length < 2) return null

  const rawAnswer =
    typeof record.correct_answer === 'string'
      ? record.correct_answer.toUpperCase().replace(/[^A-D]/g, '').slice(0, 1)
      : ''
  const letter =
    rawAnswer && rawAnswer.charCodeAt(0) - 65 < options.length
      ? rawAnswer
      : 'A'

  const explanation = (key: string, fallback: string) => {
    const text = typeof record[key] === 'string' ? record[key].trim() : ''
    return text || fallback
  }

  return {
    question,
    options,
    correct_answer: letter,
    explanation_correct: explanation(
      'explanation_correct',
      '完全正确，咱们继续。',
    ),
    explanation_wrong: explanation(
      'explanation_wrong',
      '没关系，我们重新梳理一下这个知识点。',
    ),
    explanation_guess: explanation(
      'explanation_guess',
      '被你说对了，不过原理还是要讲清楚。',
    ),
  }
}

const VALID_BEAT_KINDS = new Set<BeatKind>([
  'concept',
  'formula',
  'code',
  'warning',
  'step',
])

function normalizeBeats(value: unknown): TeachingBeat[] {
  if (!Array.isArray(value)) return []
  const beats: TeachingBeat[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const rawSpeech =
      typeof record.speech_text === 'string'
        ? record.speech_text
        : typeof record.speech === 'string'
          ? record.speech
          : ''
    const speechText = rawSpeech.trim()

    const rawBoardHtml =
      typeof record.board_html === 'string'
        ? record.board_html.trim()
        : typeof record.board === 'string'
          ? record.board.trim()
          : ''
    const boardHtml = sanitizeBoardItemHtml(rawBoardHtml)
    if (!boardHtml) continue

    const boardPlain = (
      typeof record.board === 'string' && record.board.trim()
        ? record.board.trim()
        : htmlToPlainText(boardHtml)
    ).trim()
    if (!boardPlain) continue

    const rawKeywords = Array.isArray(record.trigger_keywords)
      ? record.trigger_keywords
          .filter((k): k is string => typeof k === 'string')
          .map((k) => k.trim())
          .filter((k) => k.length > 0 && k.length <= 24)
      : []
    const triggerKeywords =
      rawKeywords.length > 0
        ? Array.from(new Set(rawKeywords)).slice(0, 6)
        : extractFallbackKeywords(boardPlain, speechText)

    if (!speechText && triggerKeywords.length === 0) continue

    const rawKind =
      typeof record.kind === 'string'
        ? (record.kind.trim().toLowerCase() as BeatKind)
        : 'concept'
    const kind: BeatKind = VALID_BEAT_KINDS.has(rawKind) ? rawKind : 'concept'
    const id =
      typeof record.id === 'string' && record.id.trim()
        ? record.id.trim()
        : `beat-${beats.length + 1}`

    beats.push({
      id,
      speech_text: speechText,
      speech: speechText,
      board_html: boardHtml,
      board: boardPlain,
      trigger_keywords: triggerKeywords,
      kind,
    })
    if (beats.length >= 10) break
  }
  return beats
}

/** 安全渲染选择题题干/选项：支持 KaTeX 数学公式、保留代码符号并启用无连字等宽字体。 */
function renderQuizInlineText(text: string) {
  return <MarkdownView content={text} inline />
}

function splitFirstSentence(text: string) {
  return splitSentences(text)[0] ?? ''
}

function normalizePptPage(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 500) {
    return Math.floor(value)
  }
  if (typeof value === 'string') {
    const match = value.match(/\d+/)
    if (match) {
      const parsed = Number.parseInt(match[0], 10)
      if (parsed > 0 && parsed <= 500) return parsed
    }
  }
  return null
}

function normalizeTrigger(value: unknown) {
  if (typeof value !== 'string') return 'reveal-1'
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60)
  return cleaned || 'reveal-1'
}

function normalizeStoryboard(value: unknown): StoryboardSegment[] {
  if (!Array.isArray(value)) return []

  const segments: StoryboardSegment[] = []

  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue

    const record = item as Record<string, unknown>
    const speechIntro =
      typeof record.speech_intro === 'string'
        ? record.speech_intro.trim()
        : ''
    const htmlCode =
      typeof record.html_code === 'string' ? record.html_code.trim() : ''
    const beats = normalizeBeats(record.beats)
    const effectiveSpeech =
      speechIntro || beats.map((beat) => beat.speech_text || beat.speech).join('')
    // 保留显式 beats 走 ChalkBoard；仅含 html_code 的分镜走 DynamicBoard iframe，避免把 CSS 切片拼成伪节拍
    const resolvedBeats = beats
    const effectiveHtml =
      htmlCode ||
      (resolvedBeats.length > 0 ? beatsToStaticHtml(resolvedBeats) : '')
    const pptPage = normalizePptPage(record.ppt_page)

    if (effectiveSpeech && (effectiveHtml || resolvedBeats.length > 0)) {
      const trigger = normalizeTrigger(record.animation_trigger)
      const highlightLines = normalizeHighlightLines(record.highlight_lines)
      segments.push({
        segment_id: segments.length + 1,
        speech_intro: effectiveSpeech,
        html_code: effectiveHtml,
        animation_trigger: trigger,
        beats: resolvedBeats,
        ppt_page: pptPage,
        actions: [
          { type: 'speak', text: effectiveSpeech, ppt_page: pptPage },
          {
            type: 'animate',
            trigger,
            highlight_lines: highlightLines,
            ppt_page: pptPage,
          },
        ],
        speech_text: '',
        board_content: '',
        highlight_lines: highlightLines,
        step_by_step: [],
        quiz: normalizeQuiz(record.quiz),
      })
      if (segments.length >= 40) break
      continue
    }

    const boardContent =
      typeof record.board_content === 'string'
        ? record.board_content.trim()
        : ''
    const opening =
      typeof record.speech_text === 'string' ? record.speech_text.trim() : ''
    const steps = normalizeSteps(record.step_by_step)

    if (steps.length > 0) {
      segments.push({
        segment_id: segments.length + 1,
        speech_intro: '',
        html_code: '',
        animation_trigger: '',
        speech_text: opening,
        board_content: boardContent,
        highlight_lines: normalizeHighlightLines(record.highlight_lines),
        step_by_step: steps,
        quiz: normalizeQuiz(record.quiz),
      })
    } else if (opening) {
      // 兼容旧格式：没有 step_by_step 时把原讲稿作为唯一一步
      segments.push({
        segment_id: segments.length + 1,
        speech_intro: '',
        html_code: '',
        animation_trigger: '',
        speech_text: '',
        board_content: boardContent,
        highlight_lines: normalizeHighlightLines(record.highlight_lines),
        step_by_step: [
          {
            board_highlight: '',
            highlight_lines: normalizeHighlightLines(
              record.highlight_lines,
            ),
            speech_text: opening,
          },
        ],
        quiz: normalizeQuiz(record.quiz),
      })
    }

    if (segments.length >= 40) break
  }

  return segments
}

function buildFallbackStoryboard(markdown: string): StoryboardSegment[] {
  const segments: StoryboardSegment[] = []

  splitNoteSegments(markdown)
    .slice(0, 36)
    .forEach((segment) => {
      const speech = toSpeechText(segment)
      if (!speech) return

      segments.push({
        segment_id: segments.length + 1,
        speech_intro: '',
        html_code: '',
        animation_trigger: '',
        speech_text: '',
        board_content: segment,
        highlight_lines: [],
        step_by_step: [
          {
            board_highlight: '',
            highlight_lines: [],
            speech_text: speech,
          },
        ],
        quiz: null,
      })
    })

  return segments
}

interface WindowWithRecognition {
  SpeechRecognition?: new () => SpeechRecognitionLike
  webkitSpeechRecognition?: new () => SpeechRecognitionLike
}

function getSpeechRecognitionCtor() {
  const scope = window as unknown as WindowWithRecognition
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null
}

function buildResumeCommand(focus: string): AgentCommand {
  const now = Date.now()
  return {
    id: `cmd-${now}`,
    type: 'RESUME_FROM_REMEDIAL',
    source: 'teacher',
    target: 'companion',
    focus,
    issuedAt: now,
  }
}

function StatusBadge({ status }: { status: string }) {
  if (status === 'completed') {
    return (
      <span className="shrink-0 rounded-xs bg-success-soft px-2 py-0.5 text-meta text-success">
        已完成
      </span>
    )
  }

  if (status === 'failed') {
    return (
      <span className="shrink-0 rounded-xs bg-danger-soft px-2 py-0.5 text-meta text-danger">
        失败
      </span>
    )
  }

  if (status === 'cancelled') {
    return (
      <span className="shrink-0 rounded-xs bg-surface-3 px-2 py-0.5 text-meta text-fg-3">
        已取消
      </span>
    )
  }

  return (
    <span className="shrink-0 rounded-xs bg-accent-soft px-2 py-0.5 text-meta text-accent">
      处理中
    </span>
  )
}

interface WorkspaceAppProps {
  authRequired: boolean
  onLock: () => void
}

function WorkspaceApp({ authRequired, onLock }: WorkspaceAppProps) {
  const [status, setStatus] = useState<ConnectionStatus>('loading')
  const [errorMessage, setErrorMessage] = useState('')

  const [phase, setPhase] = useState<Phase>('idle')
  const [subject, setSubject] = useState('')
  const [courseName, setCourseName] = useState('')
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [selectedPpt, setSelectedPpt] = useState<File | null>(null)
  const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([])
  const [pptTaskId, setPptTaskId] = useState<number | null>(null)
  const [batchCount, setBatchCount] = useState(0)
  const [taskId, setTaskId] = useState<number | null>(null)
  const [result, setResult] = useState('')
  const [uploadMessage, setUploadMessage] = useState('')
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const [uploadStage, setUploadStage] = useState<
    'warmup' | 'ppt' | 'image' | 'audio' | null
  >(null)
  const [recorderOpen, setRecorderOpen] = useState(false)
  const [recorderResumeSession, setRecorderResumeSession] =
    useState<RecordingSession | null>(null)
  const [recoverableSession, setRecoverableSession] =
    useState<RecordingSession | null>(null)
  const [failedBackupSession, setFailedBackupSession] =
    useState<RecordingSession | null>(null)
  const [uploadingRecordingId, setUploadingRecordingId] = useState<
    string | null
  >(null)
  const recordingTaskIdRef = useRef<number | null>(null)
  const recordingSessionIdRef = useRef<string | null>(null)
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(
    null,
  )
  const [processingProgress, setProcessingProgress] = useState(0)
  const [processingMessage, setProcessingMessage] = useState('')
  const [ttsInfo, setTtsInfo] = useState<TtsInfo | null>(null)
  const [ttsSpeed, setTtsSpeedState] = useState(1)
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(
    null,
  )
  const [quickFeedback, setQuickFeedback] =
    useState<QuickFeedbackState | null>(null)
  const [interruptInput, setInterruptInput] = useState('')
  const [mockLoading, setMockLoading] = useState(false)

  const [history, setHistory] = useState<TaskSummary[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')
  const [companionCollapsed, setCompanionCollapsed] = useState(false)
  const [companionMobileOpen, setCompanionMobileOpen] = useState(false)
  const [companionUnread, setCompanionUnread] = useState(false)
  const [toastMessage, setToastMessage] = useState<{
    text: string
    tone: 'ok' | 'warn'
  } | null>(null)
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null)
  const [notesDrawerOpen, setNotesDrawerOpen] = useState(false)
  const [notesDrawerMounted, setNotesDrawerMounted] = useState(false)
  const [asrSummary, setAsrSummary] = useState<AsrSummary | null>(null)
  const [retryingTaskId, setRetryingTaskId] = useState<number | null>(null)
  const [cancellingTask, setCancellingTask] = useState(false)
  const toastTimerRef = useRef<number>(0)

  function showToast(text: string, tone: 'ok' | 'warn' = 'ok') {
    window.clearTimeout(toastTimerRef.current)
    setToastMessage({ text, tone })
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null)
    }, 2400)
  }

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      agent: 'companion',
      content:
        '你好，我是伴读小助手。基础概念、刚才没听清的句子都可以先问我；遇到绕不过去的难点，我会替你把问题举手递给李老师。',
    },
  ])
  const [chatInput, setChatInput] = useState('')
  const [chatLoading, setChatLoading] = useState(false)

  // 课堂有限状态机（useReducer 统一管理授课/打断/补救/测验/字幕，消除分散状态竞争）
  const [live, dispatchLive] = useReducer(liveReducer, initialLiveState)
  const liveRef = useRef(live)
  useEffect(() => {
    liveRef.current = live
  }, [live])

  const {
    liveState,
    liveIndex,
    liveStepIndex,
    liveCaption,
    captionProgress,
    triggeredBeatIds,
    triggeredKeywordMap,
    activeBeatId,
    activeSentenceKeywords,
    liveError,
    ttsStatus,
    liveFocus,
    liveHighlightLines,
    boardTrigger,
    isPreparing,
    prepareLine,
    showInterruptInput,
    quizChoice,
    quizVerdict,
    isEscalating,
    companionRaised,
    companionFocus,
    remedialBoard,
    remedialActive,
    remedialKey,
    remedialMode,
  } = live

  const setLiveState = (next: LiveState) =>
    dispatchLive({ type: 'SET_STATE', liveState: next })
  const setLiveCaption = (caption: string) =>
    dispatchLive({ type: 'SET_CAPTION', caption })
  const setLiveError = (error: string) =>
    dispatchLive({ type: 'SET_ERROR', error })
  const setLiveFocus = (focus: string) =>
    dispatchLive({ type: 'SET_FOCUS', focus })
  const setLiveHighlightLines = (lines: number[]) =>
    dispatchLive({ type: 'SET_HIGHLIGHT_LINES', lines })
  const setIsPreparing = (value: boolean) =>
    dispatchLive({ type: 'SET_PREPARING', isPreparing: value })
  const setQuizChoice = (choice: string | null) =>
    dispatchLive({
      type: 'SET_QUIZ_STATE',
      choice,
      verdict: liveRef.current.quizVerdict,
    })
  const setQuizVerdict = (verdict: 'correct' | 'wrong' | null) =>
    dispatchLive({
      type: 'SET_QUIZ_STATE',
      choice: liveRef.current.quizChoice,
      verdict,
    })
  const setShowInterruptInput = (show: boolean) =>
    dispatchLive({ type: 'SET_SHOW_INTERRUPT_INPUT', show })

  useEffect(() => {
    return audioBus.subscribe((snapshot) => {
      setSpeakingMessageId(snapshot.speakingMessageId)
    })
  }, [])

  const [favorites, setFavorites] = useState<FavoriteItem[]>([])
  const [favoritesOpen, setFavoritesOpen] = useState(false)
  const [folders, setFolders] = useState<FolderRecord[]>([])
  const [foldersLoading, setFoldersLoading] = useState(false)
  const [uncategorizedCount, setUncategorizedCount] = useState(0)
  const [favoriteConfirmTarget, setFavoriteConfirmTarget] =
    useState<FavoriteTargetPayload | null>(null)
  const [mindmapModal, setMindmapModal] = useState<{
    open: boolean
    taskId: number | null
    title: string
  }>({ open: false, taskId: null, title: '' })
  const [examCenterOpen, setExamCenterOpen] = useState(false)
  const [materialsModalOpen, setMaterialsModalOpen] = useState(false)
  const [courseMaterials, setCourseMaterials] = useState<CourseMaterialItem[]>([])
  const [materialsSummary, setMaterialsSummary] =
    useState<CourseMaterialsSummary | null>(null)
  const [materialsContext, setMaterialsContext] = useState('')
  const [examCenterTab, setExamCenterTab] = useState<
    'create' | 'mistakes' | 'analysis' | 'exams'
  >('create')
  const [favoritesTab, setFavoritesTab] = useState<'favorites' | 'wrong'>(
    'favorites',
  )
  const [favoritesLoading, setFavoritesLoading] = useState(false)
  const [favoritesError, setFavoritesError] = useState('')
  const [wrongQuestions, setWrongQuestions] = useState<WrongQuestionRecord[]>(
    [],
  )
  const [wrongLoading, setWrongLoading] = useState(false)
  const [wrongError, setWrongError] = useState('')
  const [favoriteSaved, setFavoriteSaved] = useState(false)
  const [replayFavorite, setReplayFavorite] =
    useState<FavoriteItem | null>(null)
  const [replayRun, setReplayRun] = useState(0)
  const [replayTrigger, setReplayTrigger] = useState<{
    key: number
    trigger: string
  } | null>(null)

  const [storyboard, setStoryboard] = useState<StoryboardSegment[]>([])
  const [referenceAudio, setReferenceAudio] = useState<File | null>(null)
  const [largeFileHint, setLargeFileHint] = useState('')
  const [dragTarget, setDragTarget] = useState<
    'ppt' | 'image' | 'audio' | null
  >(null)

  const chatScrollRef = useRef<HTMLDivElement>(null)
  const imageUrlsRef = useRef<string[]>([])

  useEffect(() => {
    return () => {
      imageUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
      imageUrlsRef.current = []
    }
  }, [])
  const liveSessionRef = useRef(0)
  const liveIndexRef = useRef(0)
  const liveStepRef = useRef(-1)
  const ttsSpeedRef = useRef(1)
  const playbackControllerRef = useRef<StagePlaybackController | null>(null)
  if (!playbackControllerRef.current) {
    playbackControllerRef.current = new StagePlaybackController({
      audioBus,
      getState: () => liveRef.current,
      dispatch: dispatchLive,
      getSpeed: () => ttsSpeedRef.current,
      onSessionChange: (nextSession) => {
        liveSessionRef.current = nextSession
      },
    })
  }
  const cancelPlayback = () => {
    clearBoardAnimWaiter()
    return playbackControllerRef.current!.cancel()
  }
  const resumePointRef = useRef<{
    index: number
    step: number
    remedial?: boolean
  } | null>(null)
  const remedialRef = useRef<RemedialSegment | null>(null)
  const remedialResumeRef = useRef<{
    index: number
    step: number
  } | null>(null)
  const remedialModeRef = useRef<RemedialMode>('companion')
  const quizNextIndexRef = useRef<number | null>(null)
  const interruptContextRef = useRef('')
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const pageSpokenTextRef = useRef('')
  const triggeredBeatIdsRef = useRef<Set<string>>(new Set())
  const boardAnimWaiterRef = useRef<{
    key: number
    resolve: () => void
    timer: number
  } | null>(null)

  function clearBoardAnimWaiter() {
    const waiter = boardAnimWaiterRef.current
    if (!waiter) return
    window.clearTimeout(waiter.timer)
    boardAnimWaiterRef.current = null
    waiter.resolve()
  }

  function handleBoardAnimationComplete(triggerKey: number) {
    const waiter = boardAnimWaiterRef.current
    if (waiter && waiter.key === triggerKey) {
      clearBoardAnimWaiter()
    }
  }

  const noteSegments = useMemo(() => splitNoteSegments(result), [result])
  const liveStoryboard = useMemo(
    () =>
      storyboard.length > 0 ? storyboard : buildFallbackStoryboard(result),
    [storyboard, result],
  )
  const activeLiveSegment = liveStoryboard[liveIndex]
  const activeStep =
    liveStepIndex >= 0
      ? activeLiveSegment?.step_by_step[liveStepIndex]
      : undefined
  const totalSteps =
    remedialActive
      ? 1
      : activeLiveSegment?.html_code
        ? 1
        : (activeLiveSegment?.step_by_step.length ?? 0)
  const activeQuiz = remedialActive
    ? null
    : (activeLiveSegment?.quiz ?? null)
  const canFavorite = Boolean(
    remedialActive
      ? remedialBoard?.html_code || remedialBoard?.beats?.length
      : activeLiveSegment?.html_code || activeLiveSegment?.beats?.length,
  )
  const isLiveBusy = isLiveBusyState(liveState)
  const isLiveActive = isLiveActiveState(liveState)

  async function fetchHealth(signal?: AbortSignal) {
    const response = await apiFetch(`${API_BASE_URL}/api/health`, { signal })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    const data: {
      status?: string
      llm_provider?: string
      vision_provider?: string
      gemini_model?: string
    } = await response.json()
    if (data.status !== 'ok') {
      throw new Error('健康检查返回异常')
    }
  }

  async function probeHealth() {
    try {
      await fetchHealth()
      setStatus('connected')
      setErrorMessage('')
    } catch (error) {
      setStatus('error')
      setErrorMessage(error instanceof Error ? error.message : '未知错误')
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    fetchHealth(controller.signal)
      .then(() => {
        if (controller.signal.aborted) return
        setStatus('connected')
        setErrorMessage('')
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setStatus('error')
        setErrorMessage(error instanceof Error ? error.message : '未知错误')
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    let cancelled = false

    async function loadTtsInfo() {
      try {
        const response = await apiFetch(`${API_BASE_URL}/api/tts/info`)
        if (!response.ok) return

        const data = (await response.json()) as TtsInfo
        if (cancelled) return
        if (data.display_name?.trim()) {
          setTtsInfo(data)
        }
      } catch {
        // 音色信息加载失败时使用界面兜底文案，不影响主流程
      }
    }

    void loadTtsInfo()
    return () => {
      cancelled = true
    }
  }, [])

  async function fetchHistoryTasks(signal?: AbortSignal) {
    const response = await apiFetch(`${API_BASE_URL}/api/tasks?limit=20`, {
      signal,
    })
    const data = (await response.json()) as
      | TaskSummary[]
      | { detail?: string }

    if (!response.ok) {
      const detail =
        !Array.isArray(data) && typeof data.detail === 'string'
          ? data.detail
          : `HTTP ${response.status}`
      throw new Error(detail)
    }

    if (!Array.isArray(data)) {
      throw new Error('历史任务数据格式异常')
    }

    return data
  }

  async function loadHistory() {
    setHistoryLoading(true)
    setHistoryError('')

    try {
      const data = await fetchHistoryTasks()
      setHistory(data)
    } catch (error) {
      setHistoryError(
        error instanceof Error ? error.message : '历史记录加载失败',
      )
    } finally {
      setHistoryLoading(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    fetchHistoryTasks(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        setHistory(data)
        setHistoryError('')
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setHistoryError(
          error instanceof Error ? error.message : '历史记录加载失败',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setHistoryLoading(false)
        }
      })
    return () => controller.abort()
  }, [])

  function appendMessage(
    role: ChatRole,
    content: string,
    agent: ChatAgent = 'companion',
  ) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setMessages((previous) => [
      ...previous,
      { id, role, agent, content },
    ])
    return id
  }

  function truncateForTts(text: string, limit = 900) {
    const normalized = text.replace(/\s+/g, ' ').trim()
    if (normalized.length <= limit) return normalized

    const slice = normalized.slice(0, limit)
    const lastStop = Math.max(
      slice.lastIndexOf('。'),
      slice.lastIndexOf('！'),
      slice.lastIndexOf('？'),
      slice.lastIndexOf('.'),
      slice.lastIndexOf('!'),
      slice.lastIndexOf('?'),
    )
    return lastStop > limit * 0.6 ? slice.slice(0, lastStop + 1) : slice
  }

  /** 左侧聊天回答自动语音播报；经由 AudioBus 单一总线独占通道，直播播放时先原子暂停。 */
  async function speakChatReply(text: string, messageId: string) {
    if (!text.trim()) return

    const currentState = liveRef.current.liveState
    const shouldPauseLive =
      audioBus.isChannelPlaying('teacher') ||
      currentState === 'playing' ||
      currentState === 'explaining' ||
      currentState === 'resuming'

    if (shouldPauseLive) {
      resumePointRef.current = {
        index: liveIndexRef.current,
        step: liveStepRef.current,
        remedial: liveRef.current.remedialActive,
      }
      cancelPlayback()
      setLiveState('paused')
    }

    try {
      await audioBus.play(truncateForTts(text), {
        channel: 'companion',
        speed: ttsSpeedRef.current,
        messageId,
      })
    } catch {
      // 语音失败不影响文字回答
    }
  }

  useEffect(() => {
    const element = chatScrollRef.current
    if (element) {
      element.scrollTop = element.scrollHeight
    }
  }, [messages, chatLoading])

  useEffect(() => {
    return () => {
      clearBoardAnimWaiter()
      playbackControllerRef.current?.cancel()
      recognitionRef.current?.abort()
    }
  }, [])

  const keyHandlerRef = useRef({
    interruptClass: () => {},
    handleUnderstood: () => {},
    handleNotUnderstood: () => {},
    handleQuizStillNotUnderstood: () => {},
    startClass: () => {},
    resumeAfterInterrupt: () => {},
    handleQuizSelect: (_letter: string) => {},
    playQuizFeedback: (_kind: 'correct' | 'wrong' | 'guess', _chosen?: string) => {},
    advanceAfterQuiz: (_segmentIndex: number) => {},
  })

  const quickFeedbackRef = useRef(quickFeedback)
  const phaseRef = useRef(phase)
  const favoritesOpenRef = useRef(favoritesOpen)
  const favoriteConfirmOpenRef = useRef(favoriteConfirmTarget !== null)
  const mindmapOpenRef = useRef(mindmapModal.open)
  const examCenterOpenRef = useRef(examCenterOpen)
  const materialsModalOpenRef = useRef(materialsModalOpen)
  const recorderOpenRef = useRef(recorderOpen)

  useEffect(() => {
    function hasVisibleModalDialog(): boolean {
      const dialogs = document.querySelectorAll<HTMLElement>(
        '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
      )
      for (const dialog of dialogs) {
        if (dialog.hidden || dialog.closest('[hidden], [aria-hidden="true"]')) {
          continue
        }
        const style = window.getComputedStyle(dialog)
        if (style.display === 'none' || style.visibility === 'hidden') continue
        const rect = dialog.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return true
      }
      return false
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.isComposing) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (
        favoritesOpenRef.current ||
        favoriteConfirmOpenRef.current ||
        mindmapOpenRef.current ||
        examCenterOpenRef.current ||
        materialsModalOpenRef.current ||
        recorderOpenRef.current ||
        hasVisibleModalDialog()
      ) {
        return
      }

      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }

      const state = liveRef.current
      const currentState = state.liveState
      const qf = quickFeedbackRef.current

      // 空格：举手打断
      if (event.code === 'Space') {
        if (currentState !== 'playing' && currentState !== 'waiting') return
        event.preventDefault()
        keyHandlerRef.current.interruptClass()
        return
      }

      // 回车：按当前场景推进
      if (event.code === 'Enter') {
        if (qf?.kind === 'wrong' && qf.readyToContinue) {
          event.preventDefault()
          keyHandlerRef.current.advanceAfterQuiz(qf.segmentIndex)
          return
        }
        if (currentState === 'waiting' || currentState === 'playing') {
          event.preventDefault()
          keyHandlerRef.current.handleUnderstood()
          return
        }
        if (currentState === 'paused' && !state.showInterruptInput) {
          event.preventDefault()
          keyHandlerRef.current.resumeAfterInterrupt()
          return
        }
        if (currentState === 'quiz' && state.quizVerdict === 'correct') {
          event.preventDefault()
          keyHandlerRef.current.playQuizFeedback(
            'correct',
            state.quizChoice ?? '',
          )
          return
        }
        if (
          phaseRef.current === 'completed' &&
          (currentState === 'idle' || currentState === 'ended')
        ) {
          event.preventDefault()
          keyHandlerRef.current.startClass()
          return
        }
      }

      // 错题卡片停留时按 R：还是不懂，换更基础比喻再讲讲
      if (qf?.kind === 'wrong' && qf.readyToContinue && event.code === 'KeyR') {
        event.preventDefault()
        keyHandlerRef.current.handleQuizStillNotUnderstood()
        return
      }

      // 随堂小测快捷选 A-D / 1-4，及「我是蒙的」G
      if (currentState === 'quiz') {
        if (!state.quizChoice) {
          const letterMap: Record<string, string> = {
            KeyA: 'A',
            Digit1: 'A',
            KeyB: 'B',
            Digit2: 'B',
            KeyC: 'C',
            Digit3: 'C',
            KeyD: 'D',
            Digit4: 'D',
          }
          const picked = letterMap[event.code]
          if (picked) {
            event.preventDefault()
            keyHandlerRef.current.handleQuizSelect(picked)
            return
          }
        } else if (state.quizVerdict === 'correct' && event.code === 'KeyG') {
          event.preventDefault()
          keyHandlerRef.current.playQuizFeedback(
            'guess',
            state.quizChoice ?? '',
          )
          return
        }
      }

      if (currentState !== 'waiting') return

      // 右方向键：听懂了，下一步
      if (event.code === 'ArrowRight') {
        event.preventDefault()
        keyHandlerRef.current.handleUnderstood()
        return
      }

      // R 键：没听懂，再讲讲
      if (event.code === 'KeyR') {
        event.preventDefault()
        keyHandlerRef.current.handleNotUnderstood()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  function setLivePosition(index: number, step = -1) {
    liveIndexRef.current = index
    liveStepRef.current = step
    dispatchLive({ type: 'SET_POSITION', index, step })
  }

  function resetLiveSession(nextIndex = 0) {
    cancelPlayback()
    recognitionRef.current?.abort()
    recognitionRef.current = null
    remedialRef.current = null
    remedialResumeRef.current = null
    remedialModeRef.current = 'companion'
    quizNextIndexRef.current = null
    liveIndexRef.current = nextIndex
    liveStepRef.current = -1
    setQuickFeedback(null)
    dispatchLive({ type: 'RESET_SESSION', nextIndex })
  }

  useEffect(() => {
    if (phase !== 'processing' || taskId === null) return

    const controller = new AbortController()

    const timer = setInterval(async () => {
      try {
        const response = await apiFetch(`${API_BASE_URL}/api/task/${taskId}`, {
          signal: controller.signal,
        })
        const data = (await response.json()) as TaskDetail

        if (controller.signal.aborted) return

        if (!response.ok) {
          throw new Error(data.detail ?? `HTTP ${response.status}`)
        }

        if (typeof data.progress === 'number') {
          setProcessingProgress(
            Math.max(0, Math.min(100, Math.round(data.progress))),
          )
        }
        if (typeof data.status_message === 'string') {
          setProcessingMessage(data.status_message)
        }
        if (data.asr_summary !== undefined) {
          setAsrSummary(data.asr_summary ?? null)
        }

        if (data.status === 'completed') {
          clearInterval(timer)
          setResult(data.result ?? '')
          if (data.subject?.trim()) {
            setSubject(data.subject.trim())
          }
          setCourseName(data.course_name?.trim() || '')
          setCourseMaterials(Array.isArray(data.materials) ? data.materials : [])
          setMaterialsSummary(data.materials_summary ?? null)
          setMaterialsContext(data.materials_context ?? '')
          const segments = normalizeStoryboard(data.storyboard)
          setStoryboard(
            segments.length > 0
              ? segments
              : buildFallbackStoryboard(data.result ?? ''),
          )
          setPhase('completed')
          resetLiveSession(0)
          appendMessage('assistant', pickLine(READY_LINES), 'system')
          if (
            taskId === recordingTaskIdRef.current &&
            recordingSessionIdRef.current
          ) {
            const purgeId = recordingSessionIdRef.current
            recordingTaskIdRef.current = null
            recordingSessionIdRef.current = null
            setFailedBackupSession(null)
            void loadRecordingStore()
              .then((s) => s.purgeSession(purgeId))
              .catch(() => {})
          }
          void loadHistory()
        } else if (data.status === 'failed') {
          clearInterval(timer)
          setUploadMessage(data.result ?? '音频处理失败，请重新上传')
          setPhase('failed')
          resetLiveSession(0)
          appendMessage('assistant', pickLine(FAILED_LINES), 'system')
          if (
            taskId === recordingTaskIdRef.current &&
            recordingSessionIdRef.current
          ) {
            const backupId = recordingSessionIdRef.current
            void loadRecordingStore()
              .then((s) => s.getSession(backupId))
              .then((s) => {
                if (s && s.bytes > 0) setFailedBackupSession(s)
              })
              .catch(() => {})
          }
          void loadHistory()
        } else if (data.status === 'cancelled') {
          clearInterval(timer)
          resetLiveSession(0)
          imageUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
          imageUrlsRef.current = []
          setSelectedImages([])
          setSelectedFiles([])
          setSelectedPpt(null)
          setPptTaskId(null)
          setBatchCount(0)
          setTaskId(null)
          setAsrSummary(null)
          setProcessingProgress(0)
          setProcessingMessage('')
          setUploadStage(null)
          setUploadProgress(null)
          setUploadMessage('')
          setPhase('idle')
          showToast('当前整理任务已取消，可重新上传')
          void loadHistory()
        }
      } catch (error) {
        if (controller.signal.aborted) return
        clearInterval(timer)
        setPhase('error')
        setUploadMessage(
          error instanceof Error ? error.message : '查询任务状态失败',
        )
      }
    }, POLL_INTERVAL)

    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [phase, taskId])

  function stopClass() {
    cancelPlayback()
    recognitionRef.current?.abort()
    recognitionRef.current = null
    remedialRef.current = null
    remedialResumeRef.current = null
    remedialModeRef.current = 'companion'
    quizNextIndexRef.current = null
    setQuickFeedback(null)
    dispatchLive({ type: 'STOP_CLASS' })
  }

  /** 检测当前累计播报文字是否命中待触发板书的关键词/同义词，命中立刻渲染并固定在黑板上。 */
  function checkAndTriggerBoardKeywords(
    spokenSoFar: string,
    items: TeachingBeat[] | undefined,
    session: number,
  ) {
    if (!items || items.length === 0 || liveSessionRef.current !== session) return
    const hits = matchKeywordTriggers(
      spokenSoFar,
      items,
      triggeredBeatIdsRef.current,
    )
    if (hits.length === 0) return
    for (const hit of hits) {
      triggeredBeatIdsRef.current.add(hit.id)
    }
    dispatchLive({ type: 'TRIGGER_BOARD_ITEMS', hits })
  }

  /** 播放单句 TTS，逐字同步字幕并在监听到 trigger_keywords 时瞬间触发板书生长。 */
  async function speakSingleSentence(
    sentence: string,
    session: number,
    options: {
      messageId?: string | null
      onSentenceStart?: () => void
      keywordItems?: TeachingBeat[]
    } = {},
  ) {
    const clean = sentence.trim()
    if (!clean || liveSessionRef.current !== session) return

    const sentenceBaseSpoken = pageSpokenTextRef.current
    const syncState = { revealed: false }

    const syncAtRatio = (ratio: number) => {
      if (liveSessionRef.current !== session) return
      const spokenPrefix = sliceSpokenText(clean, ratio)
      checkAndTriggerBoardKeywords(
        `${sentenceBaseSpoken}${spokenPrefix}`,
        options.keywordItems,
        session,
      )
    }

    const handleStart = () => {
      if (liveSessionRef.current !== session) return
      if (!syncState.revealed) {
        syncState.revealed = true
        dispatchLive({ type: 'SET_TTS_STATUS', status: 'playing' })
        dispatchLive({
          type: 'SET_CAPTION_SYNC',
          sentence: clean,
          progress: 0.02,
          resetKeywords: true,
        })
        options.onSentenceStart?.()
        syncAtRatio(0.02)
      }
      setIsPreparing(false)
    }

    const playResult = await audioBus.play(clean, {
      channel: 'teacher',
      speed: ttsSpeedRef.current,
      messageId: options.messageId ?? null,
      onStarted: handleStart,
      onProgress: ({ ratio }) => {
        if (liveSessionRef.current !== session) return
        if (!syncState.revealed) handleStart()
        dispatchLive({
          type: 'SET_CAPTION_SYNC',
          sentence: clean,
          progress: ratio,
        })
        syncAtRatio(ratio)
      },
    })

    if (liveSessionRef.current === session && playResult.completed) {
      if (!syncState.revealed) handleStart()
      dispatchLive({
        type: 'SET_CAPTION_SYNC',
        sentence: clean,
        progress: 1,
      })
      pageSpokenTextRef.current = `${sentenceBaseSpoken}${clean}`
      checkAndTriggerBoardKeywords(
        pageSpokenTextRef.current,
        options.keywordItems,
        session,
      )
    }
  }

  /** 逐句顺序播报文本：自动拆句 + 预取下一句 TTS + 实时关键词板书监听。 */
  async function speakWithTts(
    text: string,
    session: number,
    messageId?: string | null,
    onSentenceStart?: (sentenceIndex: number, totalSentences: number) => void,
    keywordItems?: TeachingBeat[],
  ) {
    if (liveSessionRef.current !== session) return
    const sentences = splitSentences(text)
    if (sentences.length === 0) return

    for (let i = 0; i < sentences.length; i += 1) {
      if (liveSessionRef.current !== session) return
      await speakSingleSentence(sentences[i], session, {
        messageId,
        onSentenceStart: () => {
          // 错峰预取：当前句真正出声后再后台预取下一句，避免首次开讲并发抢网
          if (i + 1 < sentences.length && liveSessionRef.current === session) {
            prefetchTts(sentences[i + 1], ttsSpeedRef.current)
          }
          onSentenceStart?.(i, sentences.length)
        },
        keywordItems,
      })
    }
  }

  // 架构红线：板书渲染严禁等待 TTS Promise；统一交由 StagePlaybackController 同步呈板、异步播音
  async function playDynamicSegment(
    segmentIndex: number,
    options: { autoSpeak?: boolean; bypassCache?: boolean } = {},
  ) {
    const segment = liveStoryboard[segmentIndex]
    if (!segment) {
      setLiveState('ended')
      return
    }

    liveIndexRef.current = segmentIndex
    liveStepRef.current = 0
    setQuickFeedback(null)

    await playbackControllerRef.current!.presentSegment(segment, segmentIndex, {
      autoSpeak: options.autoSpeak ?? true,
      bypassCache: options.bypassCache ?? false,
      onSilentFallback: () => {
        appendMessage('assistant', pickLine(TTS_ERROR_LINES), 'system')
      },
    })
  }

  function buildLectureContext() {
    if (remedialActive && remedialRef.current) {
      return (
        `${remedialRef.current.speech_intro}\n` +
        `补充板书要点：${htmlToPlainText(
          remedialRef.current.html_code,
        ).slice(0, 1000)}`
      )
    }

    const segment = liveStoryboard[liveIndexRef.current]
    if (!segment) return ''

    if (segment.html_code) {
      return (
        `${segment.speech_intro}\n` +
        `板书要点：${htmlToPlainText(segment.html_code).slice(0, 1000)}`
      )
    }

    const step = segment.step_by_step[liveStepRef.current]
    const speech = step?.speech_text || segment.speech_text
    return `${speech}\n板书要点：${segment.board_content.slice(0, 1000)}`
  }

  function currentBoardSnapshot() {
    if (remedialActive && remedialBoard) {
      const snapshotHtml =
        remedialBoard.html_code ||
        (remedialBoard.beats?.length
          ? beatsToStaticHtml(remedialBoard.beats, remedialBoard.animation_trigger || 'reveal-remedial')
          : '')
      return {
        segment_id: liveIndexRef.current + 1,
        title: `补救：${companionFocus || '薄弱点'}`,
        speech_intro: remedialBoard.speech_intro,
        html_code: snapshotHtml,
        animation_trigger: remedialBoard.animation_trigger,
        board_content: '',
        source: remedialMode === 'quiz' ? 'quiz' : 'remedial',
      }
    }

    const segment = liveStoryboard[liveIndexRef.current]
    const snapshotHtml =
      segment?.html_code ||
      (segment?.beats?.length
        ? beatsToStaticHtml(segment.beats, segment.animation_trigger || 'reveal-beat')
        : '')
    if (!segment || !snapshotHtml) return null

    const title =
      liveFocus ||
      segment.beats?.[0]?.board ||
      htmlToPlainText(snapshotHtml).slice(0, 24) ||
      `第 ${liveIndexRef.current + 1} 段板书`

    return {
      segment_id: liveIndexRef.current + 1,
      title,
      speech_intro: segment.speech_intro,
      html_code: snapshotHtml,
      animation_trigger: segment.animation_trigger,
      board_content: '',
      source: 'segment',
    }
  }

  function saveCurrentBoard() {
    const snapshot = currentBoardSnapshot()
    if (!snapshot) return

    setFavoriteConfirmTarget({
      taskId: taskId ?? 0,
      favoriteType: 'board',
      defaultTitle: snapshot.title || '课堂板书',
      subject: subject.trim() || '通用课程',
      contentSummary: [
        courseName.trim(),
        snapshot.title,
        snapshot.speech_intro,
      ]
        .filter(Boolean)
        .join(' · '),
      boardSnapshot: snapshot,
    })
  }

  function openCourseFavoriteConfirm(
    targetTaskId: number,
    defaultTitle: string,
    targetSubject: string,
    summaryText: string,
  ) {
    setFavoriteConfirmTarget({
      taskId: targetTaskId,
      favoriteType: 'course',
      defaultTitle: defaultTitle.trim() || targetSubject.trim() || '课堂课程',
      subject: targetSubject.trim() || '通用课程',
      contentSummary: summaryText,
    })
  }

  async function loadFolders() {
    setFoldersLoading(true)
    try {
      const response = await apiFetch(`${API_BASE_URL}/api/folders`)
      if (!response.ok) return
      const data = (await response.json()) as {
        folders?: FolderRecord[]
        uncategorized_count?: number
      }
      if (Array.isArray(data.folders)) {
        setFolders(data.folders)
      }
      if (typeof data.uncategorized_count === 'number') {
        setUncategorizedCount(data.uncategorized_count)
      }
    } catch {
      // 忽略文件夹后台刷新错误
    } finally {
      setFoldersLoading(false)
    }
  }

  function chooseFavorite(item: FavoriteItem) {
    setReplayFavorite(item)
    setReplayRun((previous) => previous + 1)
    setReplayTrigger({
      key: Date.now(),
      trigger: item.animation_trigger || 'reveal-1',
    })
  }

  async function loadWrongQuestions() {
    setWrongLoading(true)
    setWrongError('')
    try {
      const response = await apiFetch(`${API_BASE_URL}/api/wrong_questions`)
      const data = (await response.json()) as
        | WrongQuestionRecord[]
        | { detail?: string }
      if (!response.ok) {
        throw new Error(
          !Array.isArray(data) && typeof data.detail === 'string'
            ? data.detail
            : `HTTP ${response.status}`,
        )
      }
      if (!Array.isArray(data)) {
        throw new Error('错题接口返回格式不正确')
      }
      setWrongQuestions(data)
    } catch (error) {
      setWrongError(
        error instanceof Error ? error.message : '错题本加载失败',
      )
    } finally {
      setWrongLoading(false)
    }
  }

  function openMindmapModal(targetTaskId: number, title: string) {
    setMindmapModal({
      open: true,
      taskId: targetTaskId,
      title: title.trim() || '课堂全局思维导图',
    })
  }

  async function openFavorites(initialTab: 'favorites' | 'wrong' = 'favorites') {
    setFavoritesTab(initialTab)
    setFavoritesOpen(true)
    setFavoritesLoading(true)
    setFavoritesError('')
    void loadWrongQuestions()
    void loadFolders()

    try {
      const response = await apiFetch(`${API_BASE_URL}/api/favorites`)
      const data = (await response.json()) as
        | FavoriteItem[]
        | { detail?: string }
      if (!response.ok) {
        throw new Error(
          'detail' in data
            ? (data.detail ?? `HTTP ${response.status}`)
            : `HTTP ${response.status}`,
        )
      }
      if (!Array.isArray(data)) {
        throw new Error('收藏接口返回格式不正确')
      }
      setFavorites(data)
      if (data.length > 0) {
        chooseFavorite(data[0])
      } else {
        setReplayFavorite(null)
        setReplayTrigger(null)
      }
    } catch (error) {
      setFavoritesError(
        error instanceof Error ? error.message : '收藏加载失败',
      )
    } finally {
      setFavoritesLoading(false)
    }
  }

  async function refreshFavoritesAndFolders() {
    await Promise.all([loadFolders(), openFavorites(favoritesTab)])
    void loadHistory()
  }

  async function renameOrMoveFavorite(
    favoriteId: string,
    payload: {
      custom_name?: string
      folder_id?: number | null
      clear_folder?: boolean
    },
  ) {
    try {
      const response = await apiFetch(
        `${API_BASE_URL}/api/favorites/${favoriteId}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      )
      const data = (await response.json()) as {
        favorite?: FavoriteItem
        detail?: string
      }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      if (data.favorite) {
        const updatedFav = data.favorite
        setFavorites((prev) =>
          prev.map((item) =>
            item.favorite_id === favoriteId ? updatedFav : item,
          ),
        )
        if (replayFavorite?.favorite_id === favoriteId) {
          setReplayFavorite(updatedFav)
        }
      }
      await loadFolders()
      void loadHistory()
      showToast('已更新收藏信息')
    } catch (error) {
      const msg = error instanceof Error ? error.message : '更新收藏失败'
      setFavoritesError(msg)
      showToast(msg, 'warn')
    }
  }

  async function removeFavorite(favoriteId: string) {
    try {
      const response = await apiFetch(
        `${API_BASE_URL}/api/favorites/${favoriteId}`,
        { method: 'DELETE' },
      )
      if (!response.ok) {
        const data = (await response.json()) as { detail?: string }
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }

      const remaining = favorites.filter(
        (item) => item.favorite_id !== favoriteId,
      )
      setFavorites(remaining)
      void loadFolders()
      void loadHistory()

      if (replayFavorite?.favorite_id === favoriteId) {
        if (remaining.length > 0) {
          chooseFavorite(remaining[0])
        } else {
          setReplayFavorite(null)
          setReplayTrigger(null)
        }
      }
    } catch (error) {
      setFavoritesError(
        error instanceof Error ? error.message : '删除收藏失败',
      )
    }
  }

  function replayFavoriteAgain() {
    if (!replayFavorite) return
    setReplayRun((previous) => previous + 1)
    setReplayTrigger({
      key: Date.now(),
      trigger: replayFavorite.animation_trigger || 'reveal-1',
    })
  }

  async function playRemedialSegment(
    segment: RemedialSegment,
    messageId?: string | null,
    options: { bypassCache?: boolean } = {},
  ) {
    liveStepRef.current = 0
    await playbackControllerRef.current!.presentSegment(
      segment,
      liveIndexRef.current,
      {
        autoSpeak: true,
        bypassCache: options.bypassCache ?? false,
        messageId,
        isRemedial: true,
      },
    )
  }

  /** 伴读举手：向主讲发送结构化系统指令，暂停原课堂并生成补救板书。 */
  async function startRemedial(
    question: string,
    focus: string,
    command?: AgentCommand,
  ) {
    if (!liveStoryboard.length) {
      appendMessage(
        'assistant',
        '我先把这个问题记下来。等课程开始后，我再替你把问题举手递给李老师。',
        'companion',
      )
      return
    }

    const currentLive = liveRef.current
    const classWasActive = isLiveActiveState(currentLive.liveState)
    remedialModeRef.current = 'companion'
    quizNextIndexRef.current = null
    if (!currentLive.remedialActive && classWasActive) {
      remedialResumeRef.current = {
        index: liveIndexRef.current,
        step: liveStepRef.current,
      }
    }

    const session = cancelPlayback()
    recognitionRef.current?.abort()
    recognitionRef.current = null

    dispatchLive({
      type: 'START_ESCALATION',
      mode: 'companion',
      focus,
      prepareLine: '李老师收到了伴读的系统指令，正在针对你的薄弱点重新备课…',
      command,
    })

    try {
      const response = await apiFetch(`${API_BASE_URL}/api/teacher_remedial`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question,
          focus,
          subject: subject.trim() || '通用课程',
          lecture_context: buildLectureContext(),
          note_context: buildNoteContextWithMaterials(),
          task_id: taskId && taskId > 0 ? taskId : null,
        }),
      })

      const data = (await response.json()) as RemedialResponse
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      if (
        typeof data.speech_intro !== 'string' ||
        !data.speech_intro.trim() ||
        typeof data.html_code !== 'string' ||
        !data.html_code.trim()
      ) {
        throw new Error('主讲老师返回的补救板书为空')
      }

      if (liveSessionRef.current !== session) return

      const beats = normalizeBeats(data.beats)
      const segment: RemedialSegment = {
        speech_intro: data.speech_intro.trim(),
        html_code:
          data.html_code || (beats.length > 0 ? beatsToStaticHtml(beats, 'reveal-remedial') : ''),
        animation_trigger:
          typeof data.animation_trigger === 'string' &&
          data.animation_trigger.trim()
            ? data.animation_trigger.trim()
            : 'reveal-remedial',
        beats,
      }

      remedialRef.current = segment
      dispatchLive({ type: 'ENTER_REMEDIAL', segment })
      const teacherMessageId = appendMessage(
        'assistant',
        segment.speech_intro,
        'teacher',
      )

      await playRemedialSegment(segment, teacherMessageId)
    } catch (error) {
      if (liveSessionRef.current !== session) return

      const message =
        error instanceof Error ? error.message : '补救讲解生成失败'
      appendMessage(
        'assistant',
        `李老师这边暂时没能生成补救板书：${message}`,
        'system',
      )

      const point = remedialResumeRef.current
      if (point) {
        resumePointRef.current = { ...point }
        dispatchLive({
          type: 'FAIL_ESCALATION',
          error: message,
          nextLiveState: 'paused',
        })
      } else {
        dispatchLive({
          type: 'FAIL_ESCALATION',
          error: message,
          nextLiveState: 'idle',
        })
      }
    } finally {
      dispatchLive({ type: 'END_ESCALATION_LOADING' })
    }
  }

  /** 伴读举手：向主讲发送结构化系统指令，暂停原课堂并生成补救板书。 */
  function finishRemedial() {
    const point = remedialResumeRef.current
    const mode = remedialModeRef.current
    const quizNext = quizNextIndexRef.current
    remedialResumeRef.current = null
    remedialRef.current = null
    remedialModeRef.current = 'companion'
    quizNextIndexRef.current = null
    const resumeCmd = buildResumeCommand(liveRef.current.companionFocus)

    if (mode === 'quiz') {
      if (
        quizNext !== null &&
        quizNext >= 0 &&
        quizNext < liveStoryboard.length
      ) {
        const session = cancelPlayback()
        appendMessage(
          'assistant',
          '这道错题讲完了，我们继续下一段。',
          'system',
        )
        dispatchLive({
          type: 'EXIT_REMEDIAL',
          nextLiveState: 'playing',
          command: resumeCmd,
        })
        void playSegmentIntro(quizNext, session)
      } else {
        dispatchLive({
          type: 'EXIT_REMEDIAL',
          nextLiveState: 'ended',
          command: resumeCmd,
        })
        appendMessage('assistant', pickLine(FINISHED_LINES), 'system')
      }
      return
    }

    if (!point) {
      dispatchLive({
        type: 'EXIT_REMEDIAL',
        nextLiveState: 'idle',
        command: resumeCmd,
      })
      appendMessage(
        'assistant',
        '这页补充讲解就先到这儿，需要的话可以继续问我。',
        'system',
      )
      return
    }

    const session = cancelPlayback()
    appendMessage(
      'assistant',
      '补充讲解结束，李老师回到刚才的课堂进度。',
      'system',
    )
    dispatchLive({
      type: 'EXIT_REMEDIAL',
      nextLiveState: 'playing',
      command: resumeCmd,
    })
    if (point.step >= 0) {
      void playStep(point.index, point.step, session)
    } else {
      void playSegmentIntro(point.index, session)
    }
  }

  async function playStep(
    segmentIndex: number,
    stepIndex: number,
    session: number,
    options: { bypassCache?: boolean } = {},
  ) {
    if (liveSessionRef.current !== session) return

    const segment = liveStoryboard[segmentIndex]
    if (!segment) {
      setLiveState('ended')
      return
    }

    // 新结构：DynamicBoard / ChalkBoard 走视觉先行控制器，绝不等待 TTS
    if (
      (segment.html_code || (segment.beats && segment.beats.length > 0)) &&
      segment.speech_intro
    ) {
      await playDynamicSegment(segmentIndex, {
        autoSpeak: true,
        bypassCache: options.bypassCache,
      })
      return
    }

    const step = segment.step_by_step[stepIndex]
    if (!step) {
      setLiveState('ended')
      return
    }

    const initialCaption = resolveInitialCaption(step.speech_text)
    liveIndexRef.current = segmentIndex
    liveStepRef.current = stepIndex
    dispatchLive({
      type: 'PRESENT_SEGMENT',
      index: segmentIndex,
      step: stepIndex,
      caption: initialCaption,
      highlightLines: step.highlight_lines,
      focus: step.board_highlight,
      liveState: 'playing',
      ttsStatus: 'loading',
    })

    const nextStep = segment.step_by_step[stepIndex + 1]
    if (nextStep) {
      prefetchTts(nextStep.speech_text)
    }

    try {
      await speakWithTts(step.speech_text, session)
    } catch (error) {
      if (liveSessionRef.current !== session) return
      dispatchLive({
        type: 'ENTER_SILENT_MODE',
        error: formatTtsErrorMessage(error),
        caption: initialCaption,
        nextLiveState: 'waiting',
      })
      appendMessage('assistant', pickLine(TTS_ERROR_LINES), 'system')
      return
    }

    if (liveSessionRef.current !== session) return
    dispatchLive({ type: 'SET_TTS_STATUS', status: 'idle' })

    // 最后一步讲完后，如果本分镜配有随堂小测，先答题再继续
    const isLastStep = stepIndex >= segment.step_by_step.length - 1
    if (isLastStep && segment.quiz) {
      setQuizChoice(null)
      setQuizVerdict(null)
      setLiveState('quiz')
      return
    }

    // 每讲完一步就停下来，等待学生确认懂了或没懂
    setLiveState('waiting')
  }

  async function playSegmentIntro(
    segmentIndex: number,
    session: number,
    options: { bypassCache?: boolean } = {},
  ) {
    if (liveSessionRef.current !== session) return

    const segment = liveStoryboard[segmentIndex]
    if (!segment) {
      setLiveState('ended')
      return
    }

    if (
      (segment.html_code || (segment.beats && segment.beats.length > 0)) &&
      segment.speech_intro
    ) {
      await playDynamicSegment(segmentIndex, {
        autoSpeak: true,
        bypassCache: options.bypassCache,
      })
      return
    }

    const introCaption = resolveInitialCaption(
      segment.speech_text || segment.step_by_step[0]?.speech_text || '',
    )
    setLivePosition(segmentIndex, -1)
    setLiveFocus('')
    setLiveHighlightLines(segment.highlight_lines)
    setLiveError('')
    setIsPreparing(false)
    if (introCaption) {
      dispatchLive({
        type: 'SET_CAPTION_SYNC',
        sentence: introCaption,
        progress: null,
      })
    }

    if (segment.step_by_step[0]) {
      prefetchTts(segment.step_by_step[0].speech_text)
    }

    if (segment.speech_text.trim()) {
      dispatchLive({ type: 'SET_TTS_STATUS', status: 'loading' })
      try {
        await speakWithTts(segment.speech_text, session)
      } catch (error) {
        if (liveSessionRef.current !== session) return
        dispatchLive({
          type: 'ENTER_SILENT_MODE',
          error: formatTtsErrorMessage(error),
          caption: introCaption,
          nextLiveState: 'waiting',
        })
        appendMessage('assistant', pickLine(TTS_ERROR_LINES), 'system')
        return
      }
      if (liveSessionRef.current !== session) return
    }

    void playStep(segmentIndex, 0, session, options)
  }

  function startClass() {
    if (isLiveActiveState(liveRef.current.liveState)) return
    if (!liveStoryboard.length) {
      setLiveError('当前笔记没有可讲解的分镜')
      return
    }

    const session = cancelPlayback()
    const startIndex =
      liveRef.current.liveState === 'ended' ? 0 : liveIndexRef.current

    dispatchLive({ type: 'START_CLASS', prepareLine: pickLine(PREPARE_LINES) })
    void playSegmentIntro(startIndex, session)
  }

  function replayCurrentSegment() {
    if (!liveStoryboard.length) return
    recognitionRef.current?.abort()
    recognitionRef.current = null
    setLiveError('')
    if (liveRef.current.remedialActive && remedialRef.current) {
      void playRemedialSegment(remedialRef.current, null, { bypassCache: true })
      return
    }
    const targetIndex = liveIndexRef.current
    const session = cancelPlayback()
    void playSegmentIntro(targetIndex, session, { bypassCache: true })
  }

  function advanceAfterQuiz(segmentIndex: number, session: number) {
    if (liveSessionRef.current !== session) return
    setQuickFeedback(null)

    if (segmentIndex + 1 < liveStoryboard.length) {
      setLiveState('playing')
      void playSegmentIntro(segmentIndex + 1, session)
      return
    }

    setLiveState('ended')
    appendMessage('assistant', pickLine(FINISHED_LINES), 'system')
  }

  async function recordWrongQuestion(
    segmentIndex: number,
    quiz: StoryboardQuiz,
    chosen: string,
  ) {
    const subj = subject.trim() || '通用课程'
    const optimistic: WrongQuestionRecord = {
      wrong_id: `${taskId ?? 0}-${segmentIndex + 1}-local`,
      task_id: taskId ?? 0,
      segment_id: segmentIndex + 1,
      question: quiz.question,
      options: quiz.options,
      correct_answer: quiz.correct_answer,
      chosen_answer: chosen,
      topic: quiz.question.slice(0, 60),
      subject: subj,
      created_at: new Date().toISOString(),
    }
    setWrongQuestions((prev) => [
      optimistic,
      ...prev.filter(
        (item) =>
          !(
            item.question === quiz.question &&
            item.segment_id === segmentIndex + 1
          ),
      ),
    ])

    try {
      await apiFetch(
        `${API_BASE_URL}/api/tasks/${taskId ?? 0}/wrong_questions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            segment_id: segmentIndex + 1,
            question: quiz.question,
            options: quiz.options,
            correct_answer: quiz.correct_answer,
            chosen_answer: chosen,
            topic: quiz.question.slice(0, 60),
            subject: subj,
          }),
        },
      )
    } catch {
      // 错题记录失败不影响课堂继续
    }
  }

  function handleQuizSelect(letter: string) {
    if (liveState !== 'quiz' || quizChoice) return

    const segment = liveStoryboard[liveIndexRef.current]
    const quiz = segment?.quiz
    if (!quiz) return

    setQuizChoice(letter)

    if (letter === quiz.correct_answer) {
      setQuizVerdict('correct')
      return
    }

    setQuizVerdict('wrong')
    void recordWrongQuestion(liveIndexRef.current, quiz, letter)
    void playQuizFeedback('wrong', letter)
  }

  /** 流式消费 SSE 并边收流边触发逐句 TTS（首句一到立刻发声，不等整段生成完）。 */
  async function streamAndSpeak(
    url: string,
    body: Record<string, unknown>,
    session: number,
    onTextUpdate?: (accumulated: string) => void,
  ): Promise<string> {
    const chainBox: { current: Promise<void> } = { current: Promise.resolve() }
    const streamState = { startedSpeaking: false }
    const queuedSentences: string[] = []

    const enqueueSentence = (sentence: string) => {
      const clean = sentence.trim()
      if (!clean || liveSessionRef.current !== session) return
      queuedSentences.push(clean)
      // 提前触发该句 TTS 合成缓存，让播放队列无缝衔接
      prefetchTts(clean, ttsSpeedRef.current)
      chainBox.current = chainBox.current.then(async () => {
        if (liveSessionRef.current !== session) return
        streamState.startedSpeaking = true
        await speakSingleSentence(clean, session)
      })
    }

    const fullText = await streamSseText(url, body, {
      onDelta: (_piece, accumulated) => {
        if (liveSessionRef.current !== session) return
        onTextUpdate?.(accumulated)
        // 音频尚未开始朗读前，把首句流式蹦字实时展示在字幕区，消除等待空白感
        if (!streamState.startedSpeaking) {
          const latestSentence =
            splitSentences(accumulated).at(-1) ?? accumulated
          dispatchLive({
            type: 'SET_CAPTION_SYNC',
            sentence: latestSentence,
            progress: null,
          })
        }
      },
      onSentence: enqueueSentence,
    })

    if (liveSessionRef.current !== session) return fullText
    onTextUpdate?.(fullText)
    if (queuedSentences.length === 0 && fullText.trim()) {
      enqueueSentence(fullText.trim())
    }
    await chainBox.current
    return fullText
  }

  async function playQuizFeedback(
    kind: 'correct' | 'wrong' | 'guess',
    chosen = '',
    options: { retryCount?: number; previousExplanation?: string } = {},
  ) {
    const segmentIndex = liveIndexRef.current
    const segment = liveStoryboard[segmentIndex]
    const quiz = segment?.quiz
    if (!quiz) return

    const retryCount = options.retryCount ?? 0
    const previousExplanation = (options.previousExplanation ?? '').trim()

    const session = cancelPlayback()
    setLiveError('')
    setLiveState('quiz-feedback')
    setLiveCaption(
      retryCount >= 1
        ? pickLine(EXPLAINING_LINES)
        : pickLine(THINKING_LINES),
    )
    setQuickFeedback({
      kind,
      text: '',
      streaming: true,
      readyToContinue: false,
      segmentIndex,
      retryCount,
      chosenAnswer: chosen,
    })

    const requestPayload = {
      question: quiz.question,
      options: quiz.options,
      correct_answer: quiz.correct_answer,
      chosen_answer: chosen,
      kind,
      subject: subject.trim() || '通用课程',
      retry_count: retryCount,
      previous_explanation: previousExplanation,
    }

    try {
      const finalText = await streamAndSpeak(
        `${API_BASE_URL}/api/quiz_feedback/stream`,
        requestPayload,
        session,
        (accumulated) => {
          setQuickFeedback((prev) =>
            prev
              ? {
                  ...prev,
                  text: accumulated,
                  streaming: true,
                  retryCount,
                  chosenAnswer: chosen,
                }
              : {
                  kind,
                  text: accumulated,
                  streaming: true,
                  readyToContinue: false,
                  segmentIndex,
                  retryCount,
                  chosenAnswer: chosen,
                },
          )
        },
      )
      if (liveSessionRef.current !== session) return
      if (kind === 'wrong') {
        // 答错只展示纯文本速解 + 语音，并给出「继续」与「还是不懂，再讲讲」双按钮
        setQuickFeedback({
          kind: 'wrong',
          text: finalText.trim(),
          streaming: false,
          readyToContinue: true,
          segmentIndex,
          retryCount,
          chosenAnswer: chosen,
        })
        return
      }
    } catch {
      if (liveSessionRef.current !== session) return
      // 流式接口异常时优先尝试同步重讲接口（保留 retry_count 换比喻能力），最后才退回静态预设文案
      let fallbackText =
        kind === 'correct'
          ? quiz.explanation_correct
          : kind === 'wrong'
            ? quiz.explanation_wrong
            : quiz.explanation_guess

      try {
        const resp = await apiFetch(`${API_BASE_URL}/api/quiz_feedback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestPayload),
        })
        if (resp.ok) {
          const data = (await resp.json()) as { reply?: string }
          if (typeof data.reply === 'string' && data.reply.trim()) {
            fallbackText = data.reply.trim()
          }
        }
      } catch {
        // 同步接口也不可用时沿用预设兜底文案
      }

      if (liveSessionRef.current !== session) return
      setQuickFeedback({
        kind,
        text: fallbackText,
        streaming: false,
        readyToContinue: kind === 'wrong',
        segmentIndex,
        retryCount,
        chosenAnswer: chosen,
      })
      try {
        await speakWithTts(fallbackText, session)
        if (liveSessionRef.current !== session) return
        if (kind === 'wrong') {
          setQuickFeedback({
            kind: 'wrong',
            text: fallbackText,
            streaming: false,
            readyToContinue: true,
            segmentIndex,
            retryCount,
            chosenAnswer: chosen,
          })
          return
        }
      } catch (error) {
        if (liveSessionRef.current !== session) return
        setLiveError(formatTtsErrorMessage(error))
        if (kind === 'wrong') {
          // 语音失败时保留已生成的文字点拨，方便用户继续或重试
          setQuickFeedback({
            kind: 'wrong',
            text: fallbackText,
            streaming: false,
            readyToContinue: true,
            segmentIndex,
            retryCount,
            chosenAnswer: chosen,
          })
          return
        }
        setQuickFeedback(null)
        setLiveState('quiz')
        return
      }
    }

    if (liveSessionRef.current !== session) return
    advanceAfterQuiz(segmentIndex, session)
  }

  function handleQuizStillNotUnderstood() {
    const current = quickFeedbackRef.current
    if (!current || current.kind !== 'wrong' || current.streaming) return
    const chosen = current.chosenAnswer ?? liveRef.current.quizChoice ?? ''
    void playQuizFeedback('wrong', chosen, {
      retryCount: (current.retryCount ?? 0) + 1,
      previousExplanation: current.text,
    })
  }

  function handleUnderstood() {
    if (liveState !== 'waiting' && liveState !== 'playing') return

    if (remedialActive) {
      finishRemedial()
      return
    }

    const segmentIndex = liveIndexRef.current
    const stepIndex = liveStepRef.current
    const segment = liveStoryboard[segmentIndex]
    if (!segment) return

    // 推进单调令牌并中止旧段 TTS，避免快速点击「听懂了」触发竞态
    const session = cancelPlayback()
    setLiveError('')

    if (stepIndex + 1 < segment.step_by_step.length) {
      setLiveState('playing')
      void playStep(segmentIndex, stepIndex + 1, session)
      return
    }

    if (segmentIndex + 1 < liveStoryboard.length) {
      setLiveState('playing')
      void playSegmentIntro(segmentIndex + 1, session)
      return
    }

    setLiveState('ended')
    appendMessage('assistant', pickLine(FINISHED_LINES), 'system')
  }

  async function handleNotUnderstood() {
    if (liveRef.current.liveState !== 'waiting') return

    const segmentIndex = liveIndexRef.current
    const stepIndex = liveStepRef.current
    const segment = liveStoryboard[segmentIndex]
    const remedial = liveRef.current.remedialActive ? remedialRef.current : null
    const isDynamic = Boolean(remedial || segment?.html_code || segment?.beats?.length)
    const step = segment?.step_by_step[stepIndex]
    if (!remedial && (!segment || (!isDynamic && !step))) return

    const session = cancelPlayback()
    setLiveError('')
    setLiveState('explaining')
    setLiveCaption(pickLine(EXPLAINING_LINES))
    setQuickFeedback({
      kind: 'explain',
      text: '',
      streaming: true,
      readyToContinue: false,
      segmentIndex,
    })

    const payload = {
      board_content: remedial
        ? remedial.beats?.length
          ? remedial.beats.map((b) => b.board).join('；')
          : htmlToPlainText(remedial.html_code)
        : segment?.beats?.length
          ? segment.beats.map((b) => b.board).join('；')
          : isDynamic
            ? htmlToPlainText(segment?.html_code ?? '')
            : segment?.board_content ?? '',
      step_speech: remedial
        ? remedial.speech_intro
        : isDynamic
          ? segment?.speech_intro ?? ''
          : step?.speech_text ?? '',
      subject: subject.trim() || '通用课程',
    }

    try {
      // 优先走 SSE 流式极简重讲（100字以内大白话 + 2-3秒秒级展示与TTS跟播）
      const finalText = await streamAndSpeak(
        `${API_BASE_URL}/api/explain_again/stream`,
        payload,
        session,
        (accumulated) => {
          setQuickFeedback({
            kind: 'explain',
            text: accumulated,
            streaming: true,
            readyToContinue: false,
            segmentIndex,
          })
        },
      )
      if (liveSessionRef.current !== session) return

      setQuickFeedback({
        kind: 'explain',
        text: finalText.trim(),
        streaming: false,
        readyToContinue: false,
        segmentIndex,
      })
      // 重新解释完仍停留在当前步骤，等待学生再次确认
      setLiveState('waiting')
    } catch (streamError) {
      if (liveSessionRef.current !== session) return

      // 降级回同步接口，避免浏览器代理拦截 SSE 时中断
      try {
        const response = await apiFetch(`${API_BASE_URL}/api/explain_again`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = (await response.json()) as ExplainAgainResponse
        if (!response.ok || typeof data.explanation !== 'string' || !data.explanation.trim()) {
          throw streamError
        }
        if (liveSessionRef.current !== session) return
        const cleanText = data.explanation.trim().slice(0, 200)
        setQuickFeedback({
          kind: 'explain',
          text: cleanText,
          streaming: false,
          readyToContinue: false,
          segmentIndex,
        })
        try {
          await speakWithTts(cleanText, session)
        } catch (ttsErr) {
          if (liveSessionRef.current !== session) return
          setLiveError(formatTtsErrorMessage(ttsErr))
        }
        if (liveSessionRef.current !== session) return
        setLiveState('waiting')
      } catch (error) {
        if (liveSessionRef.current !== session) return
        setQuickFeedback(null)
        setLiveError(formatTtsErrorMessage(error))
        appendMessage('assistant', pickLine(EXPLAIN_ERROR_LINES), 'teacher')
        setLiveState('waiting')
      }
    }
  }

  function listenOnce(): Promise<string> {
    return new Promise((resolve, reject) => {
      const RecognitionCtor = getSpeechRecognitionCtor()
      if (!RecognitionCtor) {
        reject(
          new Error('当前浏览器不支持麦克风识别，请使用 Chrome 或 Edge 浏览器'),
        )
        return
      }

      const recognition = new RecognitionCtor()
      recognition.lang = 'zh-CN'
      recognition.continuous = false
      recognition.interimResults = false
      recognition.maxAlternatives = 1

      let settled = false
      let timer = 0

      const finish = (action: () => void) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null
        }
        action()
      }

      timer = window.setTimeout(() => {
        finish(() => {
          try {
            recognition.stop()
          } catch {
            // 已结束时 stop 可能抛错，忽略即可
          }
          resolve('')
        })
      }, RECOGNITION_TIMEOUT)

      recognition.onresult = (event) => {
        let transcript = ''
        for (let i = 0; i < event.results.length; i += 1) {
          const alternative = event.results[i]?.[0]
          if (alternative?.transcript) {
            transcript += alternative.transcript
          }
        }
        finish(() => resolve(transcript.trim()))
      }

      recognition.onerror = (event) => {
        if (event.error === 'no-speech' || event.error === 'aborted') {
          finish(() => resolve(''))
          return
        }

        const message =
          event.error === 'not-allowed'
            ? '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试'
            : event.error === 'audio-capture'
              ? '未检测到可用的麦克风设备'
              : '语音识别失败，请稍后重试'
        finish(() => reject(new Error(message)))
      }

      recognition.onend = () => {
        finish(() => resolve(''))
      }

      recognitionRef.current = recognition
      try {
        recognition.start()
      } catch (error) {
        finish(() => reject(error))
      }
    })
  }

  function buildNoteContextWithMaterials(): string | null {
    const baseNote = result.trim()
    const extra = materialsContext.trim()
    if (!baseNote && !extra) return null
    if (!extra) return baseNote
    if (!baseNote) return extra
    return `${baseNote}\n\n## 课程补充课件与板书资料\n${extra}`
  }

  function applyCourseMaterialsUpdate(payload: CourseMaterialsResponse) {
    setCourseMaterials(Array.isArray(payload.materials) ? payload.materials : [])
    setMaterialsSummary(payload.materials_summary ?? null)
    setMaterialsContext(payload.materials_context ?? '')

    if (payload.reorganized) {
      const nextResult =
        typeof payload.result === 'string' ? payload.result : result
      const nextSegments = normalizeStoryboard(payload.storyboard)
      setResult(nextResult)
      if (nextSegments.length > 0) {
        setStoryboard(nextSegments)
        resetLiveSession(0)
      }
      appendMessage(
        'assistant',
        '已结合补充课件与板书图片更新本课讲义和动态板书，随时可重新点击「开始上课」体验新版讲解。',
        'system',
      )
    } else {
      appendMessage(
        'assistant',
        '已将补充课件/板书图片写入本课资料，现在可以直接在伴读区提问、举手答疑或去题库出题。',
        'system',
      )
    }
    showToast(
      payload.message ||
        (payload.reorganized
          ? '已融合更新课程讲义与板书'
          : '已补充进本课资料，立即可用于提问与出题'),
    )
    void loadHistory()
  }

  async function requestTeacherAnswer(question: string, context: string) {
    const response = await apiFetch(`${API_BASE_URL}/api/ask_teacher`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        user_question: question,
        context,
        subject: subject.trim() || '通用课程',
        task_id: taskId && taskId > 0 ? taskId : null,
      }),
    })

    const data = (await response.json()) as AskTeacherResponse

    if (!response.ok) {
      throw new Error(data.detail ?? `HTTP ${response.status}`)
    }
    if (typeof data.answer !== 'string' || !data.answer.trim()) {
      throw new Error('答疑接口返回内容为空')
    }

    return {
      intent:
        data.intent === 'pause'
          ? 'pause'
          : data.intent === 'slow_down'
            ? 'slow_down'
            : data.intent === 'speed_up'
              ? 'speed_up'
              : 'question',
      answer: data.answer.trim(),
    }
  }

  /** 由大模型现场生成串场语；失败时才用本地文案兜底 */
  async function requestTeacherCue(
    event: 'interrupt' | 'resume',
    context = '',
  ) {
    const fallback =
      event === 'interrupt'
        ? pickLine(INTERRUPT_CUE_FALLBACKS)
        : pickLine(RESUME_CUE_FALLBACKS)

    try {
      const response = await apiFetch(`${API_BASE_URL}/api/teacher_cue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event,
          context,
          subject: subject.trim() || '通用课程',
        }),
      })

      const data = (await response.json()) as TeacherCueResponse
      if (
        !response.ok ||
        typeof data.text !== 'string' ||
        !data.text.trim()
      ) {
        return fallback
      }
      return data.text.trim()
    } catch {
      return fallback
    }
  }

  /** 提交打断时的问题（语音或文字），走意图识别 + 语音回答 */
  async function handleInterruptQuestion(question: string) {
    const session = liveSessionRef.current
    const contextText = interruptContextRef.current ?? ''

    appendMessage('user', question)
    setShowInterruptInput(false)
    setInterruptInput('')
    setLiveState('thinking')
    setLiveCaption(pickLine(THINKING_LINES))

    try {
      const result = await requestTeacherAnswer(question, contextText)
      if (liveSessionRef.current !== session) return

      appendMessage('assistant', result.answer, 'teacher')
      setLiveState('interrupting')
      try {
        await speakWithTts(result.answer.slice(0, 1000), session)
      } catch (ttsErr) {
        if (liveSessionRef.current !== session) return
        setLiveError(formatTtsErrorMessage(ttsErr))
      }
      if (liveSessionRef.current !== session) return

      if (result.intent === 'slow_down' || result.intent === 'speed_up') {
        // 学生要求调整语速：切到对应原生语速，回应完直接接着讲
        changeTtsSpeed(result.intent === 'slow_down' ? 0.8 : 1.0)
        resumeAfterInterrupt()
        return
      }

      if (result.intent === 'question') {
        setLiveState('resuming')
        const cue = await requestTeacherCue('resume', contextText)
        if (liveSessionRef.current !== session) return
        try {
          await speakWithTts(cue, session)
        } catch (ttsErr) {
          if (liveSessionRef.current !== session) return
          setLiveError(formatTtsErrorMessage(ttsErr))
        }
        if (liveSessionRef.current !== session) return
      }

      // 不自动恢复，等待学生点击继续
      setLiveState('paused')
    } catch (error) {
      if (liveSessionRef.current !== session) return

      const message = error instanceof Error ? error.message : '答疑流程失败'
      setLiveError(message)
      appendMessage('assistant', pickLine(QA_ERROR_LINES), 'system')
      setLiveState('paused')
    }
  }

  async function interruptClass() {
    const currentLive = liveRef.current
    if (!isLiveActiveState(currentLive.liveState)) return

    const wasEscalating = currentLive.isEscalating
    if (wasEscalating) {
      remedialModeRef.current = 'companion'
      quizNextIndexRef.current = null
    }

    const session = cancelPlayback()
    const interruptedIndex = liveIndexRef.current
    const interruptedStep = liveStepRef.current
    const interruptedSegment = liveStoryboard[interruptedIndex]
    const contextText =
      currentLive.remedialActive && remedialRef.current
        ? remedialRef.current.speech_intro
        : interruptedSegment?.html_code
          ? interruptedSegment.speech_intro
          : interruptedStep >= 0
            ? interruptedSegment?.step_by_step[interruptedStep]?.speech_text ?? ''
            : interruptedSegment?.speech_text ?? ''

    resumePointRef.current = {
      index: interruptedIndex,
      step: interruptedStep,
      remedial: currentLive.remedialActive,
    }
    interruptContextRef.current = contextText

    // 经由 AudioBus 立刻停止所有正在播放的语音与板书动画等待器
    recognitionRef.current?.abort()
    recognitionRef.current = null

    setInterruptInput('')
    dispatchLive({ type: 'BEGIN_INTERRUPT', cancelEscalating: wasEscalating })

    try {
      const greeting = await requestTeacherCue('interrupt', contextText)
      if (liveSessionRef.current !== session) return
      try {
        await speakWithTts(greeting, session)
      } catch {
        // 问候语音失败不阻塞举手提问，继续进入收音/文字提问态
      }
      if (liveSessionRef.current !== session) return

      setLiveState('listening')
      setLiveCaption(pickLine(LISTENING_LINES))
      const question = await listenOnce()
      if (liveSessionRef.current !== session) return

      if (!question) {
        dispatchLive({
          type: 'INTERRUPT_FALLBACK_INPUT',
          caption: pickLine(NO_SPEECH_LINES),
        })
        return
      }

      await handleInterruptQuestion(question)
    } catch (error) {
      if (liveSessionRef.current !== session) return

      const message = error instanceof Error ? error.message : '打断流程失败'
      dispatchLive({
        type: 'INTERRUPT_FALLBACK_INPUT',
        caption: pickLine(MIC_ERROR_LINES),
        error: message,
      })
    }
  }

  function resumeAfterInterrupt() {
    const point = resumePointRef.current
    const session = cancelPlayback()

    setShowInterruptInput(false)
    setLiveError('')

    if (!point) {
      setLiveState('idle')
      return
    }

    setLiveState('playing')
    if (point.remedial && remedialRef.current) {
      void playRemedialSegment(remedialRef.current)
      return
    }
    if (point.step >= 0) {
      void playStep(point.index, point.step, session)
    } else {
      void playSegmentIntro(point.index, session)
    }
  }

  useEffect(() => {
    keyHandlerRef.current = {
      interruptClass: () => {
        void interruptClass()
      },
      handleUnderstood: () => {
        handleUnderstood()
      },
      handleNotUnderstood: () => {
        void handleNotUnderstood()
      },
      handleQuizStillNotUnderstood: () => {
        handleQuizStillNotUnderstood()
      },
      startClass: () => {
        startClass()
      },
      resumeAfterInterrupt: () => {
        resumeAfterInterrupt()
      },
      handleQuizSelect: (letter: string) => {
        handleQuizSelect(letter)
      },
      playQuizFeedback: (kind: 'correct' | 'wrong' | 'guess', chosen = '') => {
        void playQuizFeedback(kind, chosen)
      },
      advanceAfterQuiz: (segmentIndex: number) => {
        advanceAfterQuiz(segmentIndex, liveSessionRef.current)
      },
    }
    quickFeedbackRef.current = quickFeedback
    phaseRef.current = phase
    favoritesOpenRef.current = favoritesOpen
    favoriteConfirmOpenRef.current = favoriteConfirmTarget !== null
    mindmapOpenRef.current = mindmapModal.open
    examCenterOpenRef.current = examCenterOpen
    materialsModalOpenRef.current = materialsModalOpen
    recorderOpenRef.current = recorderOpen
  })

  async function hasRecorderDb(): Promise<boolean> {
    if (typeof indexedDB === 'undefined') return false
    if (typeof indexedDB.databases !== 'function') return true
    const dbs = await indexedDB.databases()
    return dbs.some((db) => db.name === 'ai-tutor-recorder')
  }

  // 空闲时检测本机是否有未上传录音（无录音库时零 chunk 请求）
  useEffect(() => {
    let cancelled = false
    const hasNative = Boolean(
      (
        window as unknown as {
          Capacitor?: { Plugins?: { ClassroomNativeRecorder?: unknown } }
        }
      ).Capacitor?.Plugins?.ClassroomNativeRecorder,
    )
    const check = () => {
      void hasRecorderDb()
        .then((exists) =>
          (exists || hasNative) && !cancelled
            ? loadRecordingStore().then((s) => s.purgeAndFindRecoverable())
            : null,
        )
        .then((found) => {
          if (!cancelled && found) setRecoverableSession(found)
        })
        .catch(() => {})
    }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (win.requestIdleCallback) {
      const id = win.requestIdleCallback(check, { timeout: 1500 })
      return () => {
        cancelled = true
        win.cancelIdleCallback?.(id)
      }
    }
    const id = window.setTimeout(check, 1500)
    return () => {
      cancelled = true
      window.clearTimeout(id)
    }
  }, [])

  // 录音接管层打开或存在未上传本机录音时拦截离开
  const hasPendingRecording =
    recorderOpen ||
    (recoverableSession !== null && recoverableSession.status !== 'uploaded')

  useEffect(() => {
    if (!hasPendingRecording) return
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [hasPendingRecording])

  function goToLiveSegment(index: number) {
    // 架构红线：playing（语音加载/播放）态严禁锁死切段，切段瞬间中止旧 TTS 并立即渲染新板书
    if (isLiveBusyState(liveRef.current.liveState) || liveRef.current.isEscalating) {
      return
    }
    if (index < 0 || index >= liveStoryboard.length) return

    const wasActive = isLiveActiveState(liveRef.current.liveState)
    recognitionRef.current?.abort()
    recognitionRef.current = null

    remedialRef.current = null
    remedialResumeRef.current = null
    remedialModeRef.current = 'companion'
    quizNextIndexRef.current = null
    liveIndexRef.current = index
    liveStepRef.current = -1
    setQuickFeedback(null)

    const targetSegment = liveStoryboard[index]
    if (
      targetSegment &&
      (targetSegment.html_code ||
        (targetSegment.beats && targetSegment.beats.length > 0)) &&
      targetSegment.speech_intro
    ) {
      void playDynamicSegment(index, { autoSpeak: wasActive })
      return
    }

    const session = cancelPlayback()
    dispatchLive({ type: 'JUMP_SEGMENT', index })
    if (wasActive) {
      setLiveState('playing')
      void playSegmentIntro(index, session)
    }
  }

  function changeTtsSpeed(speed: number) {
    ttsSpeedRef.current = speed
    setTtsSpeedState(speed)
    setTtsSpeed(speed)
    showToast(`讲课语速已调为 ${speed.toFixed(1)}x（下一句生效）`)
  }

  async function uploadPptFile(subjectValue: string): Promise<number> {
    if (!selectedPpt) {
      throw new Error('未选择 PPT 文件')
    }

    setUploadStage('ppt')
    setUploadProgress(null)

    const [uploaded] = await uploadFilesInChunks([selectedPpt], {
      onProgress: setUploadProgress,
      concurrency: 3,
    })

    const data = await uploadApiJson<UploadResponse>(
      '/api/upload_ppt/finalize',
      {
        upload_id: uploaded.uploadId,
        subject: subjectValue,
      },
    )

    if (typeof data.task_id !== 'number') {
      throw new Error('PPT 上传接口返回数据异常')
    }

    setPptTaskId(data.task_id)
    return data.task_id
  }

  async function uploadFiles(
    extraAudio?: File[],
    recordingSessionId?: string,
  ) {
    const isRecordingUpload = Boolean(recordingSessionId)
    const audioFiles = isRecordingUpload
      ? (extraAudio ?? [])
      : extraAudio
        ? [...selectedFiles, ...extraAudio]
        : selectedFiles
    if (!audioFiles.length || phase === 'uploading') return

    const normalizedSubject = subject.trim()

    setBatchCount(audioFiles.length)
    setTaskId(null)
    setResult('')
    setUploadMessage('')
    setCopyState('idle')
    setUploadStage(isRecordingUpload ? 'warmup' : null)
    setUploadProgress(null)
    setUploadingRecordingId(recordingSessionId ?? null)
    setFailedBackupSession(null)
    setStoryboard([])
    resetLiveSession(0)
    setPhase('uploading')

    try {
      if (recordingSessionId) {
        const store = await loadRecordingStore()
        await store.prepareSessionForUpload(recordingSessionId)
      }

      let currentTaskId = pptTaskId

      if (selectedPpt && currentTaskId === null) {
        currentTaskId = await uploadPptFile(normalizedSubject)
      }

      if (selectedImages.length > 0) {
        setUploadStage('image')
        setUploadProgress(null)

        const uploadedImages = await uploadFilesInChunks(
          selectedImages.map((item) => item.file),
          {
            onProgress: setUploadProgress,
            concurrency: 3,
          },
        )

        setUploadProgress({
          loaded: uploadedImages.reduce(
            (sum, item) => sum + item.size,
            0,
          ),
          total: uploadedImages.reduce(
            (sum, item) => sum + item.size,
            0,
          ),
          phase: 'finalizing',
          chunksDone: uploadedImages.length,
          chunksTotal: uploadedImages.length,
        })

        const imageData = await uploadApiJson<UploadResponse>(
          '/api/upload_images/finalize',
          {
            upload_ids: uploadedImages.map((item) => item.uploadId),
            task_id: currentTaskId,
            subject: normalizedSubject || '通用课程',
          },
        )

        if (typeof imageData.task_id !== 'number') {
          throw new Error('图片解析接口返回数据异常')
        }
        currentTaskId = imageData.task_id
      }

      setUploadStage('audio')
      setUploadProgress(null)

      const uploaded = await uploadFilesInChunks(audioFiles, {
        onProgress: setUploadProgress,
        concurrency: 4,
      })

      setUploadProgress({
        loaded: uploaded.reduce((sum, item) => sum + item.size, 0),
        total: uploaded.reduce((sum, item) => sum + item.size, 0),
        phase: 'finalizing',
        chunksDone: uploaded.length,
        chunksTotal: uploaded.length,
      })

      const data = await uploadApiJson<UploadResponse>(
        '/api/upload/finalize',
        {
          upload_ids: uploaded.map((item) => item.uploadId),
          task_id: currentTaskId,
          subject: normalizedSubject || '通用课程',
        },
      )

      if (typeof data.task_id !== 'number') {
        throw new Error('上传接口返回数据异常')
      }

      if (recordingSessionId) {
        const store = await loadRecordingStore()
        await store.markUploaded(recordingSessionId, data.task_id)
        recordingTaskIdRef.current = data.task_id
        recordingSessionIdRef.current = recordingSessionId
        setRecoverableSession(null)
      }

      setSelectedPpt(null)
      clearSelectedImages()
      setPptTaskId(null)
      if (!isRecordingUpload) {
        setSelectedFiles([])
        setLargeFileHint('')
      }

      setUploadStage(null)
      setUploadProgress(null)
      setUploadingRecordingId(null)
      setProcessingProgress(0)
      setProcessingMessage('文件已合并，后台预处理已启动，正在排队处理…')
      setTaskId(data.task_id)
      setPhase('processing')
      prefetchStage()
      void loadHistory()
    } catch (error) {
      setUploadStage(null)
      setUploadProgress(null)
      setUploadingRecordingId(null)
      setPhase('error')
      const baseMessage =
        error instanceof Error ? error.message : '上传失败，请稍后重试'
      if (recordingSessionId) {
        const store = await loadRecordingStore()
        const failed = await store.failSessionUpload(
          recordingSessionId,
          baseMessage,
        )
        setRecoverableSession(failed.recoverable)
        setUploadMessage(failed.message)
      } else {
        setUploadMessage(baseMessage)
      }
    }
  }

  function handleOpenRecorder(resume: RecordingSession | null = null) {
    if (phase === 'uploading') return
    audioBus.stopAll()
    setRecorderResumeSession(resume)
    setRecorderOpen(true)
  }

  function handleCloseRecorder() {
    setRecorderOpen(false)
    setRecorderResumeSession(null)
    void loadRecordingStore()
      .then((s) => s.findRecoverableSession())
      .then(setRecoverableSession)
      .catch(() => {})
  }

  function handleFinishRecording(files: File[], sessionId: string) {
    setRecorderOpen(false)
    setRecorderResumeSession(null)
    void uploadFiles(files, sessionId)
  }

  async function uploadSavedRecording(
    session: RecordingSession | null,
    isBackup: boolean,
  ) {
    if (!session || phase === 'uploading') return
    try {
      const store = await loadRecordingStore()
      const files = await store.buildUploadFilesOrPurge(session)
      if (!files) {
        showToast('本机录音为空或已过期', 'warn')
        if (isBackup) setFailedBackupSession(null)
        else setRecoverableSession(null)
        return
      }
      await uploadFiles(files, session.id)
    } catch {
      showToast('读取本机录音失败，请重试', 'warn')
    }
  }

  function handleDiscardRecoverable() {
    if (!recoverableSession || phase === 'uploading') return
    const targetId = recoverableSession.id
    setRecoverableSession(null)
    void loadRecordingStore()
      .then((s) => s.purgeSession(targetId))
      .catch(() => {})
    showToast('已放弃本机录音')
  }

  function handleAudioFiles(
    fileList: FileList | File[] | null | undefined,
  ) {
    if (!fileList || phase === 'uploading') return

    const incoming = Array.from(fileList)
    if (!incoming.length) return

    const invalid = incoming.find((file) => {
      const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
      return (
        !ALLOWED_AUDIO_EXTENSIONS.includes(extension) ||
        file.size > MAX_UPLOAD_SIZE
      )
    })

    if (invalid) {
      setPhase('error')
      setUploadMessage(
        invalid.size > MAX_UPLOAD_SIZE
          ? `文件「${invalid.name}」大小不能超过 ${MAX_UPLOAD_SIZE_LABEL}`
          : `文件「${invalid.name}」格式不支持，请上传常见音频格式（MP3 / WAV / M4A / AAC / OGG / FLAC 等）`,
      )
      return
    }

    // 追加而不是覆盖；同名同大小视为重复文件，自动忽略
    setSelectedFiles((previous) => {
      const keys = new Set(previous.map(audioFileKey))
      const unique = incoming.filter((file) => {
        const key = audioFileKey(file)
        if (keys.has(key)) return false
        keys.add(key)
        return true
      })
      return [...previous, ...unique]
    })

    const combined = [...selectedFiles, ...incoming]
    const needsConvert = combined.some((file) => {
      const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
      return file.size > LARGE_FILE_WARNING_SIZE && extension !== 'mp3'
    })

    setLargeFileHint(needsConvert ? LARGE_FILE_WARNING : '')
    setBatchCount(0)
    setTaskId(null)
    setPhase('idle')
    setUploadMessage('')
    setCopyState('idle')
    setUploadStage(null)
    setUploadProgress(null)
  }

  function removeAudioFile(index: number) {
    const next = selectedFiles.filter(
      (_, itemIndex) => itemIndex !== index,
    )
    setSelectedFiles(next)

    if (!next.length) {
      setLargeFileHint('')
      setBatchCount(0)
    }
    setUploadStage(null)
    setUploadProgress(null)
    if (phase === 'error') {
      setPhase('idle')
      setUploadMessage('')
    }
  }

  function handleImageFiles(
    fileList: FileList | File[] | null | undefined,
    options?: { silentPhaseError?: boolean; allowSameName?: boolean },
  ): string | null {
    if (!fileList || phase === 'uploading') return null

    const merged = mergeSelectedImages(selectedImages, fileList, {
      maxCount: MAX_IMAGE_COUNT,
      allowSameName: options?.allowSameName ?? true,
    })

    if (merged.error) {
      if (!options?.silentPhaseError) {
        setPhase('error')
        setUploadMessage(merged.error)
      }
      return merged.error
    }

    if (merged.added.length === 0) return null
    for (const item of merged.added) {
      if (item.url) imageUrlsRef.current.push(item.url)
    }
    setSelectedImages(merged.items)
    if (!options?.silentPhaseError) {
      setPhase('idle')
      setUploadMessage('')
    }
    setUploadStage(null)
    setUploadProgress(null)
    return null
  }

  function removeImage(key: string) {
    const { items, removed } = removeSelectedImageByKey(selectedImages, key)
    if (removed?.url) {
      imageUrlsRef.current = imageUrlsRef.current.filter(
        (url) => url !== removed.url,
      )
    }
    setSelectedImages(items)
    setUploadStage(null)
    setUploadProgress(null)
    if (phase === 'error') {
      setPhase('idle')
      setUploadMessage('')
    }
  }

  function clearSelectedImages() {
    selectedImages.forEach((item) => URL.revokeObjectURL(item.url))
    imageUrlsRef.current = []
    setSelectedImages([])
  }

  function handlePptFile(
    file: File | null | undefined,
    options?: { silentPhaseError?: boolean },
  ): string | null {
    if (!file || phase === 'uploading') return null

    const validationError = validateCoursewareFile(
      file,
      MAX_UPLOAD_SIZE,
      MAX_UPLOAD_SIZE_LABEL,
    )
    if (validationError) {
      if (!options?.silentPhaseError) {
        setSelectedPpt(null)
        setPptTaskId(null)
        setPhase('error')
        setUploadMessage(validationError)
      }
      return validationError
    }

    setSelectedPpt(file)
    setPptTaskId(null)
    setUploadStage(null)
    setUploadProgress(null)
    if (!options?.silentPhaseError) {
      setUploadMessage('')
      setPhase('idle')
    }
    return null
  }

  /** 从拖拽事件里取文件；微信等客户端偶尔只写 items，不写 files。 */
  function extractDroppedFiles(event: DragEvent<HTMLElement>) {
    const transfer = event.dataTransfer
    if (!transfer) return []

    const files = Array.from(transfer.files ?? [])
    if (files.length > 0) return files

    const fromItems: File[] = []
    for (const item of Array.from(transfer.items ?? [])) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file) fromItems.push(file)
    }
    return fromItems
  }

  function handleUploadDragOver(
    event: DragEvent<HTMLElement>,
    target: 'ppt' | 'image' | 'audio',
  ) {
    if (phase === 'uploading') return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDragTarget(target)
  }

  function handleUploadDragLeave(
    event: DragEvent<HTMLElement>,
    target: 'ppt' | 'image' | 'audio',
  ) {
    // 在子元素之间移动时也会触发 dragleave，用 relatedTarget 过滤掉
    const related = event.relatedTarget as Node | null
    if (related && event.currentTarget.contains(related)) return
    setDragTarget((current) => (current === target ? null : current))
  }

  function handleUploadDrop(
    event: DragEvent<HTMLElement>,
    target: 'ppt' | 'image' | 'audio',
  ) {
    event.preventDefault()
    event.stopPropagation()
    setDragTarget(null)

    if (phase === 'uploading') return

    const files = extractDroppedFiles(event)
    if (!files.length) {
      setPhase('error')
      setUploadMessage('没有识别到文件，请从微信聊天窗口重新拖拽一次')
      return
    }

    if (target === 'ppt') {
      const ppt = files.find((file) => isSupportedCourseware(file.name))
      if (!ppt) {
        setPhase('error')
        setUploadMessage('课件仅支持 .pptx 或 .pdf 格式')
        return
      }
      handlePptFile(ppt)
      return
    }

    if (target === 'image') {
      handleImageFiles(files, { allowSameName: false })
      return
    }

    handleAudioFiles(files)
  }

  function resetFlow() {
    resetLiveSession(0)
    setPhase('idle')
    setSelectedFiles([])
    setSelectedPpt(null)
    clearSelectedImages()
    setPptTaskId(null)
    setBatchCount(0)
    setTaskId(null)
    setAsrSummary(null)
    setMaterialsModalOpen(false)
    setCourseMaterials([])
    setMaterialsSummary(null)
    setMaterialsContext('')
    setResult('')
    setUploadMessage('')
    setCopyState('idle')
    setUploadStage(null)
    setUploadProgress(null)
    setUploadingRecordingId(null)
    setFailedBackupSession(null)
    setProcessingProgress(0)
    setProcessingMessage('')
    setStoryboard([])
  }

  async function cancelProcessingTask() {
    if (cancellingTask) return
    const targetId = taskId
    setCancellingTask(true)
    try {
      if (targetId !== null && targetId > 0) {
        try {
          await apiFetch(`${API_BASE_URL}/api/task/${targetId}/cancel`, {
            method: 'POST',
          })
        } catch {
          // 即使网络波动，前端也立即停止轮询并清理状态让用户重新上传
        }
      }
      resetFlow()
      showToast('已取消当前整理任务，请重新选择文件')
      appendMessage('assistant', '已取消当前整理任务，可以重新上传文件。', 'system')
      void loadHistory()
    } finally {
      setCancellingTask(false)
    }
  }

  async function retryFailedTask(targetTaskId: number) {
    if (retryingTaskId === targetTaskId) return
    setRetryingTaskId(targetTaskId)
    try {
      const response = await apiFetch(
        `${API_BASE_URL}/api/task/${targetTaskId}/retry`,
        { method: 'POST' },
      )
      const data = (await response.json()) as {
        restarted?: boolean
        message?: string
        detail?: string
        asr_summary?: AsrSummary | null
      }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      if (data.restarted === false) {
        showToast(data.message || '任务已完成，无需重试')
        await openHistoryTask(targetTaskId)
        return
      }
      setTaskId(targetTaskId)
      setAsrSummary(data.asr_summary ?? null)
      setProcessingProgress(0)
      setProcessingMessage('已从上次完成的分片断点恢复，无需重新上传…')
      setUploadMessage('')
      setPhase('processing')
      showToast('已启动断点重试，已完成的分片会自动跳过')
      void loadHistory()
    } catch (error) {
      showToast(
        `断点重试失败：${error instanceof Error ? error.message : '未知错误'}`,
        'warn',
      )
    } finally {
      setRetryingTaskId(null)
    }
  }

  async function openHistoryTask(id: number) {
    prefetchStage()
    resetLiveSession(0)
    setHistoryError('')
    setUploadMessage('')
    setResult('')
    setCourseName('')
    setCopyState('idle')
    setSelectedFiles([])
    setSelectedPpt(null)
    clearSelectedImages()
    setPptTaskId(null)
    setBatchCount(0)
    setStoryboard([])
    setAsrSummary(null)
    setMaterialsModalOpen(false)
    setCourseMaterials([])
    setMaterialsSummary(null)
    setMaterialsContext('')

    try {
      const response = await apiFetch(`${API_BASE_URL}/api/task/${id}`)
      const data = (await response.json()) as TaskDetail

      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }

      setTaskId(id)
      setAsrSummary(data.asr_summary ?? null)
      setCourseMaterials(Array.isArray(data.materials) ? data.materials : [])
      setMaterialsSummary(data.materials_summary ?? null)
      setMaterialsContext(data.materials_context ?? '')
      if (data.subject?.trim()) {
        setSubject(data.subject.trim())
      }
      setCourseName(data.course_name?.trim() || '')

      if (data.status === 'completed') {
        const nextResult = data.result ?? ''
        const segments = normalizeStoryboard(data.storyboard)
        setResult(nextResult)
        setStoryboard(
          segments.length > 0
            ? segments
            : buildFallbackStoryboard(nextResult),
        )
        setPhase('completed')
      } else if (data.status === 'failed') {
        setUploadMessage(data.result ?? '该任务处理失败')
        setPhase('failed')
        setFailedBackupSession(null)
        void hasRecorderDb()
          .then((exists) =>
            exists
              ? loadRecordingStore().then((s) => s.findSessionByTaskId(id))
              : null,
          )
          .then((backup) => {
            if (backup) setFailedBackupSession(backup)
          })
          .catch(() => {})
      } else if (data.status === 'cancelled') {
        setPhase('idle')
        showToast('该任务已取消，可点击「断点重试」恢复或重新上传')
      } else {
        setProcessingProgress(
          typeof data.progress === 'number' ? data.progress : 0,
        )
        setProcessingMessage(
          data.status_message ?? '正在处理，请耐心等待…',
        )
        setPhase('processing')
      }
    } catch (error) {
      setPhase('error')
      setUploadMessage(
        error instanceof Error ? error.message : '加载历史任务失败',
      )
    }
  }

  async function loadMockTask() {
    if (mockLoading) return
    prefetchStage()

    setMockLoading(true)

    try {
      const response = await apiFetch(`${API_BASE_URL}/api/mock_task`)
      const data = (await response.json()) as TaskDetail

      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      if (data.status !== 'completed') {
        throw new Error('测试数据状态异常')
      }

      const segments = normalizeStoryboard(data.storyboard)
      if (!segments.length) {
        throw new Error('测试数据缺少可用的分镜')
      }

      resetLiveSession(0)
      setPhase('completed')
      setTaskId(data.task_id ?? 0)
      setSubject(data.subject?.trim() || '测试课程')
      setCourseName(data.course_name?.trim() || '')
      setResult(data.result ?? '')
      setStoryboard(segments)
      setMaterialsModalOpen(false)
      setCourseMaterials(Array.isArray(data.materials) ? data.materials : [])
      setMaterialsSummary(data.materials_summary ?? null)
      setMaterialsContext(data.materials_context ?? '')
      setSelectedFiles([])
      setSelectedPpt(null)
      clearSelectedImages()
      setPptTaskId(null)
      setBatchCount(0)
      setUploadMessage('')
      setCopyState('idle')
      setHistoryError('')
      appendMessage(
        'assistant',
        '已加载测试数据，可直接点击「开始上课」验证直播间。',
        'system',
      )
    } catch (error) {
      appendMessage(
        'assistant',
        `测试数据加载失败：${
          error instanceof Error ? error.message : '未知错误'
        }`,
      )
    } finally {
      setMockLoading(false)
    }
  }

  async function copyResult() {
    if (!result) return

    let success = false

    try {
      await navigator.clipboard.writeText(result)
      success = true
    } catch {
      success = fallbackCopy(result)
    }

    setCopyState(success ? 'copied' : 'error')
    showToast(
      success ? '复习笔记已复制到剪贴板' : '复制失败，请手动选中复制',
      success ? 'ok' : 'warn',
    )
    window.setTimeout(() => setCopyState('idle'), 2000)
  }

  async function copyMessageText(messageId: string, text: string) {
    let success = false
    try {
      await navigator.clipboard.writeText(text)
      success = true
    } catch {
      success = fallbackCopy(text)
    }
    if (success) {
      setCopiedMessageId(messageId)
      showToast('回答内容已复制')
      window.setTimeout(() => {
        setCopiedMessageId((prev) => (prev === messageId ? null : prev))
      }, 1800)
    }
  }

  async function sendChat(messageOverride?: string, escalateEnabled = true) {
    const text = (messageOverride ?? chatInput).trim()
    if (!text || chatLoading || isEscalating) return

    appendMessage('user', text)
    setChatInput('')
    setChatLoading(true)

    const history = messages.slice(-8).map((message) => ({
      sender:
        message.role === 'user'
          ? 'student'
          : message.agent === 'teacher'
            ? 'teacher'
            : message.agent === 'system'
              ? 'system'
              : 'companion',
      content: message.content,
    }))

    try {
      const response = await apiFetch(`${API_BASE_URL}/api/companion_chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: text,
          subject: subject.trim() || '通用课程',
          note_context: buildNoteContextWithMaterials(),
          lecture_context: buildLectureContext() || null,
          history,
          escalate_enabled: escalateEnabled,
          task_id: taskId && taskId > 0 ? taskId : null,
        }),
      })

      const data = (await response.json()) as CompanionChatResponse

      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }

      if (typeof data.reply !== 'string' || !data.reply.trim()) {
        throw new Error('伴读接口返回内容为空')
      }

      const replyId = appendMessage('assistant', data.reply, 'companion')
      const focus = (data.focus ?? '').trim()

      if (data.action === 'escalate' && escalateEnabled) {
        if (!liveStoryboard.length) {
          appendMessage(
            'assistant',
            '伴读想替你举手，但课程还没开始。先加载课程内容，我才能把问题递给李老师。',
            'system',
          )
          void speakChatReply(data.reply, replyId)
          return
        }

        const command: AgentCommand = {
          id: `cmd-${Date.now()}`,
          type: 'ESCALATE_REMEDIAL',
          source: 'companion',
          target: 'teacher',
          focus: focus || text.slice(0, 40),
          reason: (data.reason ?? '').trim(),
          question: text,
          issuedAt: Date.now(),
        }
        dispatchLive({ type: 'DISPATCH_AGENT_COMMAND', command })
        appendMessage(
          'assistant',
          `[系统指令] 伴读向主讲李老师发送补救指令：针对「${command.focus}」暂停原进度并重讲`,
          'system',
        )
        setChatLoading(false)
        await startRemedial(text, command.focus, command)
        return
      }

      void speakChatReply(data.reply, replyId)
    } catch (error) {
      appendMessage(
        'assistant',
        `抱歉，伴读暂时无法回答：${
          error instanceof Error ? error.message : '未知错误'
        }`,
        'companion',
      )
    } finally {
      setChatLoading(false)
    }
  }

  function runQuickAction(action: 'summary' | 'explain' | 'quiz') {
    if (chatLoading || isEscalating) return

    if (!result) {
      appendMessage('assistant', pickLine(NEED_NOTE_LINES), 'companion')
      return
    }

    const prompt =
      action === 'summary'
        ? '请总结当前复习笔记的核心内容，并列出 3 个复习重点。'
        : action === 'explain'
          ? '请从当前复习笔记中选择一个重要概念，并用大白话举例解释。'
          : '请结合当前复习笔记，给我出 1 道最容易考错的选择题，先别给答案，等我作答。'

    void sendChat(prompt, false)
  }

  const showUploadArea =
    phase !== 'processing' && phase !== 'completed' && phase !== 'failed'

  const canStart = selectedFiles.length > 0 && phase !== 'uploading'

  const hasNativeRecorder =
    typeof window !== 'undefined' &&
    Boolean(
      (
        window as unknown as {
          Capacitor?: { Plugins?: { ClassroomNativeRecorder?: unknown } }
        }
      ).Capacitor?.Plugins?.ClassroomNativeRecorder,
    )
  const hasSecureMedia =
    hasNativeRecorder ||
    (typeof navigator !== 'undefined' &&
      Boolean(
        navigator.mediaDevices &&
          typeof navigator.mediaDevices.getUserMedia === 'function',
      ))
  const hasMediaRecorder =
    hasNativeRecorder ||
    (typeof window !== 'undefined' && typeof window.MediaRecorder === 'function')
  const isWeChatBrowser =
    typeof navigator !== 'undefined' &&
    /MicroMessenger/i.test(navigator.userAgent || '')

  const uploadPercent =
    uploadProgress && uploadProgress.total > 0
      ? Math.min(
          100,
          Math.round((uploadProgress.loaded / uploadProgress.total) * 100),
        )
      : 0

  const isFocusDimmed =
    phase === 'completed' &&
    (liveState === 'playing' ||
      liveState === 'explaining' ||
      liveState === 'resuming')

  const handleExpandCompanion = useCallback(
    () => setCompanionCollapsed(false),
    [],
  )
  const handleCollapseCompanion = useCallback(
    () => setCompanionCollapsed(true),
    [],
  )
  const handleToggleCompanion = useCallback(
    () => setCompanionCollapsed((prev) => !prev),
    [],
  )
  const handleToggleNotesDrawer = useCallback(() => {
    setNotesDrawerOpen((prev) => {
      const next = !prev
      if (next) setNotesDrawerMounted(true)
      return next
    })
  }, [])
  const handleCloseNotesDrawer = useCallback(() => setNotesDrawerOpen(false), [])
  const handleOpenExamCenter = useCallback(() => {
    setExamCenterTab('create')
    setExamCenterOpen(true)
  }, [])
  const handleOpenMaterials = useCallback(() => {
    setMaterialsModalOpen(true)
  }, [])
  const handleStopCompanionSpeaking = useCallback(
    () => audioBus.stopAll('companion'),
    [],
  )
  const handleCloseQuickFeedback = useCallback(() => setQuickFeedback(null), [])
  const handleDismissInterrupt = useCallback(
    () => dispatchLive({ type: 'DISMISS_INTERRUPT_INPUT' }),
    [],
  )
  const handleDismissLiveError = useCallback(() => setLiveError(''), [])

  const stableResetFlow = useStableCallback(resetFlow)
  const stableShowToast = useStableCallback(showToast)
  const stableOpenFavorites = useStableCallback(() => {
    void openFavorites('favorites')
  })
  const stableOpenWrongBook = useStableCallback(() => {
    void openFavorites('wrong')
  })
  const stableLoadMockTask = useStableCallback(() => {
    void loadMockTask()
  })
  const stableProbeHealth = useStableCallback(() => {
    void probeHealth()
  })
  const stableOpenCurrentMindmap = useStableCallback(() => {
    if (taskId !== null) {
      openMindmapModal(
        taskId,
        subject.trim() ? `${subject.trim()} 知识导图` : '课堂全局思维导图',
      )
    }
  })
  const stableCopyMessage = useStableCallback((id: string, content: string) => {
    void copyMessageText(id, content)
  })
  const stableSpeakMessage = useStableCallback((content: string, id: string) => {
    void speakChatReply(content, id)
  })
  const stableSendChat = useStableCallback(() => {
    void sendChat()
  })
  const stableRunQuickAction = useStableCallback(runQuickAction)
  const stableBoardAnimationComplete = useStableCallback(
    handleBoardAnimationComplete,
  )
  const stableSaveCurrentBoard = useStableCallback(saveCurrentBoard)
  const stableGoToLiveSegment = useStableCallback(goToLiveSegment)
  const stableAdvanceAfterQuiz = useStableCallback((segmentIndex: number) => {
    advanceAfterQuiz(segmentIndex, liveSessionRef.current)
  })
  const stableQuizStillNotUnderstood = useStableCallback(
    handleQuizStillNotUnderstood,
  )
  const stableSubmitInterruptQuestion = useStableCallback((question: string) => {
    void handleInterruptQuestion(question)
  })
  const stableResumeAfterInterrupt = useStableCallback(resumeAfterInterrupt)
  const stableInterruptClass = useStableCallback(() => {
    void interruptClass()
  })
  const stableReplayCurrentSegment = useStableCallback(replayCurrentSegment)
  const stableQuizSelect = useStableCallback(handleQuizSelect)
  const stablePlayQuizFeedback = useStableCallback(
    (kind: 'correct' | 'guess', chosenAnswer: string) => {
      void playQuizFeedback(kind, chosenAnswer)
    },
  )
  const stableUnderstood = useStableCallback(handleUnderstood)
  const stableNotUnderstood = useStableCallback(() => {
    void handleNotUnderstood()
  })
  const stableStartClass = useStableCallback(startClass)
  const stableStopClass = useStableCallback(stopClass)
  const stableChangeTtsSpeed = useStableCallback(changeTtsSpeed)
  const handleOpenCompanionMobile = useCallback(
    () => setCompanionMobileOpen(true),
    [],
  )

  return (
    <main className="workspace-backdrop flex h-[100dvh] flex-col overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-fg-1">
      <Toast message={toastMessage} />

      <TopBar
        phase={phase}
        companionCollapsed={companionCollapsed}
        onExpandCompanion={handleExpandCompanion}
        onToggleCompanion={handleToggleCompanion}
        courseName={courseName}
        subject={subject}
        status={status}
        errorMessage={errorMessage}
        mockLoading={mockLoading}
        onResetFlow={stableResetFlow}
        onOpenExamCenter={handleOpenExamCenter}
        onOpenFavorites={stableOpenFavorites}
        onLoadMockTask={stableLoadMockTask}
        onProbeHealth={stableProbeHealth}
        onToggleNotesDrawer={handleToggleNotesDrawer}
        notesDrawerOpen={notesDrawerOpen}
        onOpenMindmap={stableOpenCurrentMindmap}
        canOpenMindmap={taskId !== null}
        onOpenMaterials={handleOpenMaterials}
        canOpenMaterials={phase === 'completed' && taskId !== null && taskId > 0}
        materialsCount={materialsSummary?.total_count ?? courseMaterials.length}
        isFocusDimmed={isFocusDimmed}
        authRequired={authRequired}
        onLock={onLock}
        onNotify={stableShowToast}
      />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <ChatPanel
          collapsed={companionCollapsed}
          onCollapse={handleCollapseCompanion}
          onExpand={handleExpandCompanion}
          chatScrollRef={chatScrollRef}
          messages={messages}
          speakingMessageId={speakingMessageId}
          copiedMessageId={copiedMessageId}
          onCopyMessage={stableCopyMessage}
          onSpeakMessage={stableSpeakMessage}
          onStopSpeaking={handleStopCompanionSpeaking}
          chatLoading={chatLoading}
          isEscalating={isEscalating}
          hasResult={Boolean(result)}
          chatInput={chatInput}
          onChatInputChange={setChatInput}
          onSendChat={stableSendChat}
          onRunQuickAction={stableRunQuickAction}
          isLiveActive={isLiveActive}
          isFocusDimmed={isFocusDimmed}
          mobileOpen={companionMobileOpen}
          onMobileOpenChange={setCompanionMobileOpen}
          hideMobileFab={phase === 'completed' || recorderOpen}
          onUnreadChange={setCompanionUnread}
        />

        <section
          className={`workspace-backdrop order-1 min-w-0 flex-1 lg:order-2 ${
            phase === 'completed'
              ? 'flex min-h-0 flex-col overflow-hidden p-0 lg:p-3 lg:pl-0'
              : 'dark-scroll overflow-y-auto'
          }`}
        >
          <div
            className={
              phase === 'completed'
                ? 'flex min-h-0 flex-1 flex-col'
                : 'mx-auto w-full max-w-5xl px-4 pt-4 pb-28 lg:px-6 lg:py-8'
            }
          >

            {showUploadArea && (
              <motion.div
                animate={{ scale: dragTarget ? 1.01 : 1 }}
                transition={SPRINGS.ui}
                className={`rounded-lg border border-line-subtle bg-stage p-4 shadow-e2 transition-colors sm:p-6 ${
                  dragTarget
                    ? 'outline-2 outline-dashed outline-accent/50 outline-offset-2'
                    : ''
                }`}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => event.preventDefault()}
              >
                {recoverableSession && (
                  <Suspense fallback={null}>
                    <RecoveryBanner
                      session={recoverableSession}
                      busy={phase === 'uploading'}
                      onUpload={() =>
                        void uploadSavedRecording(recoverableSession, false)
                      }
                      onResume={() => handleOpenRecorder(recoverableSession)}
                      onDiscard={handleDiscardRecoverable}
                    />
                  </Suspense>
                )}

                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <h1 className="text-display font-semibold text-fg-1">
                      开始一节新课
                    </h1>
                    <p className="mt-1 text-body text-fg-2">
                      现场直录或导入录音，可叠加 PPT/PDF 与板书照片，自动生成 1 对 1 动态课堂。
                    </p>
                  </div>
                  <div className="hidden flex-wrap items-center gap-2 text-meta text-fg-3 lg:flex">
                    <span>① 录制或导入</span>
                    <span aria-hidden="true">→</span>
                    <span>② 提炼笔记与节拍</span>
                    <span aria-hidden="true">→</span>
                    <span className="text-accent">③ 边讲边写</span>
                  </div>
                </div>

                <div className="mt-6 flex flex-col gap-4 lg:grid lg:grid-cols-5 lg:gap-4">
                  <section className="flex flex-col justify-between rounded-md border border-line-subtle bg-surface-1 p-4 lg:col-span-3 lg:p-5">
                    <div className="flex items-start gap-3">
                      <div className="flex size-touch shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                        <Icon name="record" className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <h2 className="text-read font-semibold text-fg-1">
                          直接录制课堂
                        </h2>
                        <p className="mt-0.5 text-meta text-fg-3">
                          上课时打开，下课点完成即生成课程 · 切后台/断网不丢
                        </p>
                      </div>
                    </div>

                    <div className="mt-4">
                      {!hasSecureMedia ? (
                        <p className="rounded-sm bg-accent-soft px-3 py-2 text-meta text-accent">
                          需要在 HTTPS 安全连接下才能录音
                        </p>
                      ) : (
                        <>
                          <Button
                            variant="primary"
                            size="lg"
                            className="w-full"
                            disabled={!hasMediaRecorder || phase === 'uploading'}
                            onPointerEnter={prefetchClassroomRecorder}
                            onFocus={prefetchClassroomRecorder}
                            onClick={() => handleOpenRecorder(null)}
                          >
                            <Icon name="record" className="h-4 w-4" />
                            开始录制
                          </Button>
                          {!hasMediaRecorder && (
                            <p className="mt-2 text-meta text-fg-3">
                              当前浏览器不支持直录，请用系统浏览器打开或改用下方「导入录音文件」
                            </p>
                          )}
                          {hasMediaRecorder && isWeChatBrowser && (
                            <p className="mt-2 text-meta text-accent">
                              微信内录音可能被系统中断，建议点右上角「在浏览器打开」
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </section>

                  <div className="flex flex-col lg:col-span-2">
                    <label
                      htmlFor="audio-upload"
                      onDragEnter={(event) =>
                        handleUploadDragOver(event, 'audio')
                      }
                      onDragOver={(event) =>
                        handleUploadDragOver(event, 'audio')
                      }
                      onDragLeave={(event) =>
                        handleUploadDragLeave(event, 'audio')
                      }
                      onDrop={(event) => handleUploadDrop(event, 'audio')}
                      className={`flex min-h-touch cursor-pointer items-center gap-3 rounded-md border px-4 py-3 transition-colors active:bg-surface-3 ${
                        dragTarget === 'audio'
                          ? 'border-accent/50 bg-surface-3'
                          : 'border-line-subtle bg-surface-2 hover:border-line hover:bg-surface-3'
                      } ${
                        phase === 'uploading'
                          ? 'pointer-events-none opacity-60'
                          : ''
                      }`}
                    >
                      <input
                        id="audio-upload"
                        type="file"
                        multiple
                        accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.opus,.flac,.wma,.amr,.aiff,.aif,.mka,.webm,.3gp,.mp4,.caf,.ac3,.ape,.m4b"
                        className="hidden"
                        onChange={(event) => {
                          handleAudioFiles(event.target.files)
                          event.target.value = ''
                        }}
                      />
                      <Icon name="upload" className="h-5 w-5 text-fg-2" />
                      <div className="min-w-0">
                        <p className="text-body font-medium text-fg-1">
                          导入录音文件
                        </p>
                        <p className="mt-0.5 truncate text-meta text-fg-3">
                          {selectedFiles.length > 0
                            ? `已选择 ${selectedFiles.length} 个音频`
                            : `已有录音？常见格式 ≤ ${MAX_UPLOAD_SIZE_LABEL}`}
                        </p>
                      </div>
                    </label>

                    <p className="mt-4 text-meta text-fg-3 lg:mt-3">可选资料</p>

                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <label
                        htmlFor="ppt-upload"
                        onDragEnter={(event) =>
                          handleUploadDragOver(event, 'ppt')
                        }
                        onDragOver={(event) =>
                          handleUploadDragOver(event, 'ppt')
                        }
                        onDragLeave={(event) =>
                          handleUploadDragLeave(event, 'ppt')
                        }
                        onDrop={(event) => handleUploadDrop(event, 'ppt')}
                        className={`flex min-h-touch cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2.5 transition-colors active:bg-surface-3 ${
                          dragTarget === 'ppt'
                            ? 'border-accent/50 bg-surface-3'
                            : 'border-line-subtle bg-surface-2 hover:border-line hover:bg-surface-3'
                        } ${
                          phase === 'uploading'
                            ? 'pointer-events-none opacity-60'
                            : ''
                        }`}
                      >
                        <input
                          id="ppt-upload"
                          type="file"
                          accept={COURSEWARE_ACCEPT}
                          className="sr-only"
                          onChange={(event) => {
                            const files = consumeFileInputChange(event.target)
                            if (files[0]) handlePptFile(files[0])
                          }}
                        />
                        <Icon name="file" className="h-5 w-5 text-fg-2" />
                        <div className="min-w-0">
                          <p className="truncate text-ui font-medium text-fg-1">
                            PPT / PDF
                          </p>
                          <p className="mt-0.5 truncate text-meta text-fg-3">
                            {selectedPpt ? (
                              selectedPpt.name
                            ) : (
                              <>
                                <span className="lg:hidden">可选 · .pptx / .pdf</span>
                                <span className="hidden lg:inline">
                                  可选 · .pptx / .pdf · 支持拖拽
                                </span>
                              </>
                            )}
                          </p>
                        </div>
                      </label>

                      <label
                        htmlFor="image-upload"
                        onDragEnter={(event) =>
                          handleUploadDragOver(event, 'image')
                        }
                        onDragOver={(event) =>
                          handleUploadDragOver(event, 'image')
                        }
                        onDragLeave={(event) =>
                          handleUploadDragLeave(event, 'image')
                        }
                        onDrop={(event) => handleUploadDrop(event, 'image')}
                        className={`flex min-h-touch cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2.5 transition-colors active:bg-surface-3 ${
                          dragTarget === 'image'
                            ? 'border-accent/50 bg-surface-3'
                            : 'border-line-subtle bg-surface-2 hover:border-line hover:bg-surface-3'
                        } ${
                          phase === 'uploading'
                            ? 'pointer-events-none opacity-60'
                            : ''
                        }`}
                      >
                        <input
                          id="image-upload"
                          type="file"
                          multiple
                          accept={IMAGE_ACCEPT}
                          className="sr-only"
                          onChange={(event) => {
                            const files = consumeFileInputChange(event.target)
                            if (files.length) handleImageFiles(files)
                          }}
                        />
                        <Icon name="image" className="h-5 w-5 text-fg-2" />
                        <div className="min-w-0">
                          <p className="truncate text-ui font-medium text-fg-1">
                            板书图片
                          </p>
                          <p className="mt-0.5 truncate text-meta text-fg-3">
                            {selectedImages.length > 0
                              ? `已选择 ${selectedImages.length} 张`
                              : '可选 · 黑板 / 习题'}
                          </p>
                        </div>
                      </label>
                    </div>
                  </div>
                </div>

                {selectedPpt && (
                  <div className="mt-3 flex items-center justify-between gap-3 rounded-sm bg-surface-2 px-4 py-2 text-ui text-fg-2">
                    <span className="truncate">
                      课件：{selectedPpt.name}（{formatFileSize(selectedPpt.size)}）
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPpt(null)
                        setPptTaskId(null)
                      }}
                      className="inline-flex min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center rounded-xs px-2 text-meta text-fg-3 transition-colors hover:text-danger active:bg-surface-3 lg:min-h-0 lg:min-w-0 lg:px-0"
                    >
                      移除
                    </button>
                  </div>
                )}

                {selectedImages.length > 0 && (
                  <div className="mt-3 rounded-md border border-line-subtle bg-surface-1 p-3">
                    <div className="flex items-center justify-between gap-3 text-meta">
                      <span className="text-fg-2">
                        补充图片 {selectedImages.length} 张
                      </span>
                      <button
                        type="button"
                        onClick={clearSelectedImages}
                        className="inline-flex min-h-touch min-w-touch cursor-pointer items-center justify-center rounded-xs px-2 text-meta text-fg-3 transition-colors hover:text-danger active:bg-surface-2 lg:min-h-0 lg:min-w-0 lg:px-0"
                      >
                        清空
                      </button>
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6">
                      {selectedImages.map((item) => (
                        <div
                          key={item.key}
                          className="group relative aspect-square overflow-hidden rounded-xs border border-line-subtle bg-surface-2"
                          title={item.file.name}
                        >
                          <img
                            src={item.url}
                            alt={item.file.name}
                            className="h-full w-full object-cover"
                          />
                          <button
                            type="button"
                            onClick={() => removeImage(item.key)}
                            aria-label={`移除图片 ${item.file.name}`}
                            className="absolute right-0.5 top-0.5 flex size-touch cursor-pointer items-center justify-center rounded-full bg-surface-1/90 text-body text-fg-1 opacity-100 transition-opacity lg:right-1 lg:top-1 lg:h-5 lg:w-5 lg:bg-surface-1 lg:text-meta lg:opacity-0 lg:group-hover:opacity-100"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {largeFileHint && (
                  <p className="mt-3 rounded-sm bg-accent-soft px-3 py-2 text-meta text-accent">
                    {largeFileHint}
                  </p>
                )}

                {selectedFiles.length > 0 && (
                  <div className="mt-3 rounded-md border border-line-subtle bg-surface-1 p-3">
                    <div className="flex items-center justify-between text-meta text-fg-3">
                      <span>已选择 {selectedFiles.length} 个音频</span>
                      <span className="tabular-nums">
                        共{' '}
                        {formatFileSize(
                          selectedFiles.reduce(
                            (total, file) => total + file.size,
                            0,
                          ),
                        )}
                      </span>
                    </div>
                    <ul className="dark-scroll mt-2 max-h-36 divide-y divide-line-subtle overflow-y-auto">
                      {selectedFiles.map((file, index) => (
                        <li
                          key={audioFileKey(file)}
                          className="flex items-center justify-between gap-3 py-1.5 text-meta"
                        >
                          <span className="truncate text-fg-2">
                            {index + 1}. {file.name}
                          </span>
                          <span className="flex shrink-0 items-center gap-2">
                            <span className="tabular-nums text-fg-3">
                              {formatFileSize(file.size)}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeAudioFile(index)}
                              aria-label={`移除 ${file.name}`}
                              className="flex size-touch cursor-pointer items-center justify-center rounded-full text-fg-3 transition-colors hover:bg-danger-soft hover:text-danger active:bg-danger-soft lg:h-5 lg:w-5"
                            >
                              ×
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void uploadFiles()}
                  disabled={!canStart}
                  className="mt-5 flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-sm bg-accent px-5 text-ui font-semibold text-on-accent transition-colors hover:bg-accent-hover active:bg-accent-press disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-disabled lg:h-11"
                >
                  {phase === 'uploading'
                    ? uploadStage === 'warmup'
                      ? '正在唤醒云端服务…'
                      : uploadingRecordingId
                        ? `正在上传${selectedPpt ? '课件、' : ''}${
                            selectedImages.length ? '图片与' : ''
                          }课堂直录${uploadProgress ? ` · ${uploadPercent}%` : '…'}`
                        : `正在上传${selectedPpt ? '课件、' : ''}${
                            selectedImages.length ? '图片与' : ''
                          } ${batchCount || selectedFiles.length} 个音频${
                            uploadProgress ? ` · ${uploadPercent}%` : '…'
                          }`
                    : selectedFiles.length === 0
                      ? '先录制或导入录音'
                      : '生成课程'}
                </button>

                {phase === 'uploading' && (
                  <div className="mt-4 rounded-md bg-surface-1 p-4">
                    <div className="flex items-center justify-between gap-3 text-meta">
                      <span className="text-fg-2">
                        {uploadStage === 'warmup'
                          ? '正在唤醒云端服务…（录音已安全保存在本机）'
                          : uploadStage === 'ppt'
                            ? uploadProgress?.phase === 'merging'
                              ? 'PPT 分片已上传，服务器正在合并文件…'
                              : uploadProgress?.phase === 'finalizing'
                                ? 'PPT 已合并，正在解析课件内容…'
                                : 'PPT 正在分片并行上传…'
                            : uploadStage === 'image'
                              ? uploadProgress?.phase === 'merging'
                                ? '图片分片已上传，服务器正在合并文件…'
                                : uploadProgress?.phase === 'finalizing'
                                  ? '图片已合并，AI 正在识别黑板与题目…'
                                  : `正在分片并行上传 ${selectedImages.length} 张图片…`
                              : uploadStage === 'audio'
                                ? uploadProgress?.phase === 'merging'
                                  ? '音频分片已上传，服务器正在合并文件…'
                                  : uploadProgress?.phase === 'finalizing'
                                    ? '音频已合并，正在创建任务并启动后台预处理…'
                                    : uploadProgress && uploadPercent >= 100
                                      ? '分片上传完成，正在合并文件…'
                                      : uploadingRecordingId
                                        ? '正在上传课堂直录（本机已备份，可随时重试）…'
                                        : `正在分片并行上传 ${batchCount || selectedFiles.length} 个音频…`
                                : '正在准备上传…'}
                      </span>
                      <span className="font-semibold tabular-nums text-fg-1">
                        {uploadProgress ? `${uploadPercent}%` : '—'}
                      </span>
                    </div>

                    <div className="mt-2 h-0.5 overflow-hidden rounded-full bg-line-subtle">
                      <motion.div
                        className="h-full bg-accent"
                        animate={{
                          width: uploadProgress
                            ? `${Math.max(uploadPercent, 2)}%`
                            : '25%',
                        }}
                        transition={SPRINGS.ui}
                      />
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-meta text-fg-3">
                      <span className="tabular-nums">
                        {uploadProgress?.phase === 'merging'
                          ? '分片已全部到达 · 服务器正在合并'
                          : uploadProgress?.phase === 'finalizing'
                            ? '文件已合并 · 后台预处理即将启动'
                            : uploadProgress
                              ? `${formatFileSize(
                                  uploadProgress.loaded,
                                )} / ${formatFileSize(
                                  uploadProgress.total,
                                )}${
                                  uploadProgress.speed
                                    ? ` · ${formatSpeed(uploadProgress.speed)}`
                                    : ''
                                }${
                                  typeof uploadProgress.chunksTotal ===
                                    'number' &&
                                  uploadProgress.chunksTotal > 0
                                    ? ` · 分片 ${
                                        uploadProgress.chunksDone ?? 0
                                      }/${uploadProgress.chunksTotal}`
                                    : ''
                                }`
                              : '等待浏览器开始传输…'}
                      </span>
                      <span className="hidden sm:inline">4 路分片并行上传</span>
                    </div>
                  </div>
                )}

                {phase === 'error' && uploadMessage && (
                  <div className="mt-3 rounded-sm bg-danger-soft px-3 py-2 text-body text-danger">
                    {uploadMessage}
                  </div>
                )}
              </motion.div>
            )}

            {phase === 'processing' && (
              <div className="rounded-lg bg-stage px-5 py-6 shadow-e2 lg:px-8 lg:py-8">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="text-subtitle font-medium text-fg-1">
                      AI 正在整理你的课堂
                    </h2>
                    <p className="mt-1.5 min-h-5.5 text-body text-fg-2">
                      {processingMessage || '正在准备处理…'}
                    </p>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="text-display font-semibold tabular-nums text-fg-1">
                      {processingProgress}
                      <span className="ml-0.5 text-read font-medium text-fg-3">
                        %
                      </span>
                    </p>
                  </div>
                </div>

                <div className="mt-6 h-0.5 w-full overflow-hidden rounded-full bg-line-subtle">
                  <motion.div
                    className="h-full bg-accent"
                    animate={{ width: `${Math.max(processingProgress, 2)}%` }}
                    transition={SPRINGS.ui}
                  />
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-meta text-fg-3">
                  <span className="tabular-nums">
                    {batchCount > 0
                      ? `共 ${batchCount} 个音频${selectedPpt ? ' · 已结合 PPT' : ''}`
                      : '正在合并整理'}
                    {asrSummary && asrSummary.total_chunks > 0
                      ? ` · 转写分片 ${asrSummary.done_chunks}/${asrSummary.total_chunks}`
                      : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => void cancelProcessingTask()}
                    disabled={cancellingTask}
                    className="inline-flex min-h-touch min-w-touch cursor-pointer items-center justify-center rounded-xs px-2 text-ui text-fg-3 transition-colors hover:text-danger active:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-45 lg:min-h-0 lg:min-w-0 lg:px-0"
                  >
                    {cancellingTask ? '正在取消…' : '取消任务'}
                  </button>
                </div>
              </div>
            )}

            {phase === 'completed' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <Suspense fallback={<BoardSuspenseFallback />}>
                  <Stage
                    subject={subject}
                    liveState={liveState}
                    ttsStatus={ttsStatus}
                    liveIndex={liveIndex}
                    liveStepIndex={liveStepIndex}
                    totalSteps={totalSteps}
                    liveStoryboard={liveStoryboard}
                    activeLiveSegment={activeLiveSegment}
                    activeStep={activeStep}
                    activeQuiz={activeQuiz}
                    liveCaption={liveCaption}
                    captionProgress={captionProgress}
                    triggeredBeatIds={triggeredBeatIds}
                    triggeredKeywordMap={triggeredKeywordMap}
                    activeBeatId={activeBeatId}
                    activeSentenceKeywords={activeSentenceKeywords}
                    liveError={liveError}
                    liveFocus={liveFocus}
                    liveHighlightLines={liveHighlightLines}
                    boardTrigger={boardTrigger}
                    isPreparing={isPreparing}
                    prepareLine={prepareLine}
                    showInterruptInput={showInterruptInput}
                    interruptInput={interruptInput}
                    quizChoice={quizChoice}
                    quizVerdict={quizVerdict}
                    isEscalating={isEscalating}
                    companionRaised={companionRaised}
                    companionFocus={companionFocus}
                    remedialBoard={remedialBoard}
                    remedialActive={remedialActive}
                    remedialKey={remedialKey}
                    remedialMode={remedialMode}
                    quickFeedback={quickFeedback}
                    canFavorite={canFavorite}
                    favoriteSaved={favoriteSaved}
                    isLiveBusy={isLiveBusy}
                    isLiveActive={isLiveActive}
                    referenceAudio={referenceAudio}
                    ttsInfo={ttsInfo}
                    ttsSpeed={ttsSpeed}
                    splitFirstSentence={splitFirstSentence}
                    renderQuizInlineText={renderQuizInlineText}
                    onBoardAnimationComplete={stableBoardAnimationComplete}
                    onSaveBoard={stableSaveCurrentBoard}
                    onGoToSegment={stableGoToLiveSegment}
                    onCloseQuickFeedback={handleCloseQuickFeedback}
                    onAdvanceAfterQuiz={stableAdvanceAfterQuiz}
                    onQuizStillNotUnderstood={stableQuizStillNotUnderstood}
                    onOpenWrongBook={stableOpenWrongBook}
                    onInterruptInputChange={setInterruptInput}
                    onSubmitInterruptQuestion={stableSubmitInterruptQuestion}
                    onDismissInterrupt={handleDismissInterrupt}
                    onResumeAfterInterrupt={stableResumeAfterInterrupt}
                    onInterruptClass={stableInterruptClass}
                    onReplaySegment={stableReplayCurrentSegment}
                    onDismissError={handleDismissLiveError}
                    onQuizSelect={stableQuizSelect}
                    onPlayQuizFeedback={stablePlayQuizFeedback}
                    onUnderstood={stableUnderstood}
                    onNotUnderstood={stableNotUnderstood}
                    onStartClass={stableStartClass}
                    onStopClass={stableStopClass}
                    onReferenceAudioChange={setReferenceAudio}
                    onChangeTtsSpeed={stableChangeTtsSpeed}
                    dimmedByDrawer={notesDrawerOpen}
                    authRequired={authRequired}
                    onLock={onLock}
                    onOpenCompanion={handleOpenCompanionMobile}
                    companionUnread={companionUnread}
                  />
                </Suspense>

                {(notesDrawerMounted || notesDrawerOpen) && (
                  <Suspense
                    fallback={notesDrawerOpen ? <DrawerSuspenseFallback /> : null}
                  >
                    <NotesDrawer
                      open={notesDrawerOpen}
                      onClose={handleCloseNotesDrawer}
                      courseName={courseName}
                      subject={subject}
                      result={result}
                      taskId={taskId}
                      noteSegments={noteSegments}
                      copyState={copyState}
                      onFavoriteCourse={() =>
                        openCourseFavoriteConfirm(
                          taskId ?? 0,
                          courseName.trim() || subject.trim() || '课堂精华课程',
                          subject.trim() || '通用课程',
                          result,
                        )
                      }
                      onOpenMindmap={stableOpenCurrentMindmap}
                      onCopyResult={() => void copyResult()}
                    />
                  </Suspense>
                )}
              </div>
            )}

            {phase === 'failed' && (
              <div>
                <div className="rounded-lg border border-danger/30 bg-danger-soft p-5 lg:p-6">
                  <div className="flex items-center gap-2 text-danger">
                    <Icon name="alert" className="h-5 w-5" />
                    <span className="text-body font-semibold">处理失败</span>
                  </div>

                  <p className="mt-3 whitespace-pre-wrap break-words text-body text-fg-1">
                    {uploadMessage}
                  </p>

                  {asrSummary && asrSummary.total_chunks > 0 && (
                    <p className="mt-2 text-meta text-fg-2">
                      已完成语音转写分片 {asrSummary.done_chunks}/
                      {asrSummary.total_chunks}，点击下方「从断点继续重试」会自动跳过已转写分片。
                    </p>
                  )}
                </div>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:flex sm:flex-wrap">
                  {taskId !== null && taskId > 0 && (
                    <button
                      type="button"
                      onClick={() => void retryFailedTask(taskId)}
                      disabled={retryingTaskId === taskId}
                      className="min-h-touch cursor-pointer rounded-sm bg-accent px-5 py-2.5 text-ui font-semibold text-on-accent transition-colors hover:bg-accent-hover active:bg-accent-press disabled:opacity-45"
                    >
                      {retryingTaskId === taskId
                        ? '正在恢复断点…'
                        : '从断点继续重试'}
                    </button>
                  )}
                  {failedBackupSession && (
                    <button
                      type="button"
                      onClick={() =>
                        void uploadSavedRecording(failedBackupSession, true)
                      }
                      className="min-h-touch cursor-pointer rounded-sm border border-line bg-surface-3 px-5 py-2.5 text-ui font-medium text-fg-1 shadow-e1 transition-colors hover:border-line-strong active:bg-surface-2"
                    >
                      用本机录音副本重新上传
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={resetFlow}
                    className="min-h-touch cursor-pointer rounded-sm bg-surface-2 px-5 py-2.5 text-ui font-medium text-fg-1 shadow-e1 transition-colors hover:bg-surface-3 active:bg-surface-3"
                  >
                    重新上传
                  </button>
                </div>
              </div>
            )}

            {phase !== 'completed' && (
              <section className="mt-8 pb-4">
                <div className="flex items-end justify-between gap-4">
                  <div>
                    <h2 className="text-read font-semibold text-fg-1">
                      历史记录
                    </h2>
                    <p className="mt-0.5 text-meta text-fg-3">
                      最近 20 节课，点击继续学习
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onMouseEnter={prefetchFavorites}
                      onFocus={prefetchFavorites}
                      onClick={() => void openFavorites('favorites')}
                      className="inline-flex min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center rounded-sm bg-surface-2 px-3 py-1.5 text-meta font-medium text-fg-2 shadow-e1 transition-colors hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3 lg:hidden"
                    >
                      我的收藏夹
                    </button>
                    <IconButton
                      icon="refresh"
                      label="刷新历史记录"
                      tooltip="刷新历史记录"
                      disabled={historyLoading}
                      onClick={() => void loadHistory()}
                    />
                  </div>
                </div>

                {historyError && (
                  <div className="mt-3 rounded-sm bg-danger-soft px-3 py-2 text-meta text-danger">
                    {historyError}
                  </div>
                )}

                {historyLoading && history.length === 0 ? (
                  <div
                    role="status"
                    aria-live="polite"
                    aria-busy="true"
                    aria-label="正在加载历史记录"
                    className="mt-4 overflow-hidden rounded-lg border border-line-subtle bg-surface-1"
                  >
                    <ul className="divide-y divide-line-subtle">
                      {[
                        { titleW: 'w-[48%]', metaW: 'w-[34%]' },
                        { titleW: 'w-[60%]', metaW: 'w-[42%]' },
                        { titleW: 'w-[42%]', metaW: 'w-[30%]' },
                        { titleW: 'w-[54%]', metaW: 'w-[36%]' },
                      ].map((row, idx) => (
                        <li
                          key={`history-skeleton-${idx}`}
                          className="flex flex-col justify-between gap-2 px-4 py-3 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0 flex-1 space-y-2 py-0.5">
                            <div className="flex items-center gap-2">
                              <div className={`chalk-skeleton-bar h-4 ${row.titleW}`} />
                              <div className="chalk-skeleton-bar h-4 w-14 shrink-0" />
                            </div>
                            <div className={`chalk-skeleton-bar h-3 ${row.metaW}`} />
                          </div>
                          <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
                            <div className="chalk-skeleton-bar h-6 w-16" />
                            <div className="chalk-skeleton-bar h-6 w-16" />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : history.length === 0 ? (
                  <div className="mt-4 rounded-lg border border-dashed border-line bg-surface-1 px-4 py-8 text-center text-ui text-fg-3">
                    还没有课程。点『开始录制』或导入一段录音，几分钟后即可开课。
                  </div>
                ) : (
                  <div className="mt-4 overflow-hidden rounded-lg border border-line-subtle bg-surface-1">
                    <ul className="divide-y divide-line-subtle">
                      {history.map((item) => {
                        const isActive = item.task_id === taskId
                        const displayTitle =
                          item.course_name?.trim() || item.filename

                        return (
                          <li
                            key={item.task_id}
                            className={`flex flex-col items-stretch gap-1 transition-colors sm:flex-row sm:items-center sm:gap-2 ${
                              isActive ? 'bg-surface-3' : 'hover:bg-surface-2'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => void openHistoryTask(item.task_id)}
                              className="flex min-h-touch min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-3.5 text-left"
                            >
                              <div className="min-w-0 flex-1">
                                <span
                                  title={displayTitle}
                                  className="line-clamp-2 break-words text-body font-medium text-fg-1 lg:block lg:truncate"
                                >
                                  {displayTitle}
                                </span>
                                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-fg-3">
                                  <StatusBadge status={item.status} />
                                  {item.folder_name && (
                                    <span className="shrink-0 rounded-xs bg-accent-soft px-2 py-0.5 text-meta text-accent">
                                      {item.folder_name}
                                    </span>
                                  )}
                                  {item.subject && (
                                    <span className="rounded-xs bg-surface-3 px-1.5 py-0.5 text-meta text-fg-2">
                                      {item.subject}
                                    </span>
                                  )}
                                  <span className="tabular-nums">
                                    {formatDateTime(item.created_at)}
                                  </span>
                                  {item.course_name?.trim() && (
                                    <span className="hidden max-w-45 truncate text-meta sm:inline">
                                      {item.filename}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <Icon
                                name="chevron-right"
                                className="text-fg-3"
                              />
                            </button>

                            {item.status === 'completed' && (
                              <div className="flex shrink-0 items-center gap-2 px-4 pb-3 sm:mr-3 sm:gap-1.5 sm:px-0 sm:pb-0">
                                <button
                                  type="button"
                                  onMouseEnter={prefetchFavoriteConfirm}
                                  onFocus={prefetchFavoriteConfirm}
                                  onClick={() =>
                                    openCourseFavoriteConfirm(
                                      item.task_id,
                                      item.course_name?.trim() ||
                                        item.subject?.trim() ||
                                        item.filename,
                                      item.subject?.trim() || '通用课程',
                                      `${item.course_name || item.subject || ''}（${item.filename}）`,
                                    )
                                  }
                                  className={`inline-flex min-h-touch min-w-touch flex-1 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-xs px-3 py-1 text-meta font-medium transition-colors sm:flex-none lg:min-h-0 lg:min-w-0 lg:px-2.5 ${
                                    item.is_course_favorited
                                      ? 'bg-accent-soft text-accent'
                                      : 'bg-surface-2 text-fg-2 hover:bg-surface-3 hover:text-fg-1'
                                  }`}
                                >
                                  {item.is_course_favorited ? '已收藏' : '收藏课程'}
                                </button>
                                <button
                                  type="button"
                                  onMouseEnter={prefetchMindmap}
                                  onFocus={prefetchMindmap}
                                  onClick={() =>
                                    openMindmapModal(
                                      item.task_id,
                                      item.course_name?.trim() || item.filename,
                                    )
                                  }
                                  className="inline-flex min-h-touch min-w-touch flex-1 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xs bg-surface-2 px-3 py-1 text-meta font-medium text-fg-2 transition-colors hover:bg-surface-3 hover:text-fg-1 sm:flex-none lg:min-h-0 lg:min-w-0 lg:px-2.5"
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                      item.has_mindmap
                                        ? 'bg-success'
                                        : 'bg-accent'
                                    }`}
                                  />
                                  思维导图
                                </button>
                              </div>
                            )}

                            {(item.status === 'failed' ||
                              item.status === 'cancelled') && (
                              <div className="px-4 pb-3 sm:mr-3 sm:px-0 sm:pb-0">
                                <button
                                  type="button"
                                  onClick={() => void retryFailedTask(item.task_id)}
                                  disabled={retryingTaskId === item.task_id}
                                  className="inline-flex min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center rounded-xs bg-accent-soft px-3 py-1 text-meta font-medium text-accent transition-colors hover:bg-accent hover:text-on-accent disabled:opacity-45 lg:min-h-0 lg:min-w-0 lg:px-2.5"
                                >
                                  {retryingTaskId === item.task_id
                                    ? '重试中…'
                                    : '断点重试'}
                                </button>
                              </div>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )}
              </section>
            )}
          </div>
        </section>
      </div>

      {favoritesOpen && (
        <Suspense fallback={<ModalSuspenseFallback label="正在打开收藏夹…" />}>
          <FavoritesModal
            open={favoritesOpen}
            apiBaseUrl={API_BASE_URL}
            activeTab={favoritesTab}
            onTabChange={setFavoritesTab}
            onClose={() => setFavoritesOpen(false)}
            favorites={favorites}
            favoritesLoading={favoritesLoading}
            favoritesError={favoritesError}
            folders={folders}
            foldersLoading={foldersLoading}
            uncategorizedCount={uncategorizedCount}
            onFoldersChanged={refreshFavoritesAndFolders}
            replayFavorite={replayFavorite}
            replayRun={replayRun}
            replayTrigger={replayTrigger}
            onChooseFavorite={chooseFavorite}
            onReplayAgain={replayFavoriteAgain}
            onRemoveFavorite={(favoriteId) => void removeFavorite(favoriteId)}
            onRenameOrMoveFavorite={renameOrMoveFavorite}
            onOpenCourseTask={(targetTaskId) => {
              if (targetTaskId === 0) {
                void loadMockTask()
              } else {
                void openHistoryTask(targetTaskId)
              }
            }}
            wrongQuestions={wrongQuestions}
            wrongLoading={wrongLoading}
            wrongError={wrongError}
            onRefreshWrong={() => void loadWrongQuestions()}
          />
        </Suspense>
      )}

      {favoriteConfirmTarget !== null && (
        <Suspense
          fallback={<ModalSuspenseFallback label="正在准备收藏窗口…" compact />}
        >
          <FavoriteConfirmModal
            open={favoriteConfirmTarget !== null}
            apiBaseUrl={API_BASE_URL}
            target={favoriteConfirmTarget}
            onClose={() => setFavoriteConfirmTarget(null)}
            onSaved={({ folderName, favoriteType }) => {
              setFavoriteConfirmTarget(null)
              if (favoriteType === 'board') {
                setFavoriteSaved(true)
                window.setTimeout(() => setFavoriteSaved(false), 2000)
              }
              showToast(
                `已收藏${favoriteType === 'course' ? '整门课程' : '板书'}至「${folderName || '未分类'}」`,
              )
              void loadFolders()
              void loadHistory()
            }}
          />
        </Suspense>
      )}

      {mindmapModal.open && (
        <Suspense fallback={<ModalSuspenseFallback label="正在加载思维导图…" />}>
          <MindmapModal
            open={mindmapModal.open}
            taskId={mindmapModal.taskId}
            title={mindmapModal.title}
            apiBaseUrl={API_BASE_URL}
            onClose={() => {
              setMindmapModal((prev) => ({ ...prev, open: false }))
              void loadHistory()
            }}
            onNotify={showToast}
          />
        </Suspense>
      )}

      {examCenterOpen && (
        <Suspense
          fallback={<ModalSuspenseFallback label="正在进入题库与考试中心…" />}
        >
          <ExamCenterModal
            open={examCenterOpen}
            initialTab={examCenterTab}
            apiBaseUrl={API_BASE_URL}
            tasks={history}
            currentTaskId={taskId}
            onClose={() => setExamCenterOpen(false)}
            onNotify={showToast}
          />
        </Suspense>
      )}

      {materialsModalOpen && taskId !== null && taskId > 0 && (
        <Suspense
          fallback={<ModalSuspenseFallback label="正在打开补充课件与板书窗口…" />}
        >
          <CourseMaterialsModal
            open={materialsModalOpen}
            taskId={taskId}
            courseTitle={courseName.trim() || subject.trim() || '当前课程'}
            materials={courseMaterials}
            materialsSummary={materialsSummary}
            maxUploadSize={MAX_UPLOAD_SIZE}
            maxUploadSizeLabel={MAX_UPLOAD_SIZE_LABEL}
            onClose={() => setMaterialsModalOpen(false)}
            onUpdated={applyCourseMaterialsUpdate}
          />
        </Suspense>
      )}

      {recorderOpen && (
        <Suspense fallback={null}>
          <ClassroomRecorder
            resumeSession={recorderResumeSession}
            pptName={selectedPpt?.name ?? null}
            imageCount={selectedImages.length}
            selectedImages={selectedImages}
            onSelectPpt={(file) =>
              handlePptFile(file, { silentPhaseError: true })
            }
            onRemovePpt={() => {
              setSelectedPpt(null)
              setPptTaskId(null)
            }}
            onSelectImages={(files) =>
              handleImageFiles(files, {
                silentPhaseError: true,
                allowSameName: true,
              })
            }
            onRemoveImage={removeImage}
            onClose={handleCloseRecorder}
            onFinish={handleFinishRecording}
          />
        </Suspense>
      )}
    </main>
  )
}

type AuthGatePhase = 'checking' | 'locked' | 'ready' | 'error'

const COLD_START_WAKEUP_DELAY_MS = 3000
const COLD_START_RETRY_INTERVAL_MS = 3500
const COLD_START_MAX_WINDOW_MS = 75000

function App() {
  const [authPhase, setAuthPhase] = useState<AuthGatePhase>('checking')
  const [authRequired, setAuthRequired] = useState(false)
  const [gateNotice, setGateNotice] = useState('')
  const [statusError, setStatusError] = useState('')
  const [checkSessionId, setCheckSessionId] = useState(0)
  const [showWakeupCard, setShowWakeupCard] = useState(false)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const probeHandleRef = useRef<AuthProbeHandle | null>(null)

  useEffect(() => {
    if (authPhase !== 'checking') return

    const probe = startAuthStatusProbe({
      wakeupDelayMs: COLD_START_WAKEUP_DELAY_MS,
      retryIntervalMs: COLD_START_RETRY_INTERVAL_MS,
      maxRetryWindowMs: COLD_START_MAX_WINDOW_MS,
      onWakeupDelayElapsed: () => setShowWakeupCard(true),
      onElapsedSeconds: (seconds) => setElapsedSeconds(seconds),
      onReconnectAttempt: (attempt) => setReconnectAttempt(attempt),
      onSuccess: (info) => {
        setAuthRequired(info.auth_required)
        if (info.auth_required && !info.authenticated) {
          setAuthPhase('locked')
        } else {
          setGateNotice('')
          setAuthPhase('ready')
        }
      },
      onError: (message) => {
        setStatusError(message)
        setAuthPhase('error')
      },
    })
    probeHandleRef.current = probe

    return () => {
      probeHandleRef.current = null
      probe.dispose()
    }
  }, [authPhase, checkSessionId])

  useEffect(() => {
    return onUnauthorized(() => {
      audioBus.stopAll()
      setAuthRequired(true)
      setGateNotice('登录会话已失效，请重新输入访问口令')
      setAuthPhase('locked')
    })
  }, [])

  const handleLock = useCallback(() => {
    audioBus.stopAll()
    void logoutAccessSession()
    setGateNotice('已安全锁定工作台')
    setAuthPhase('locked')
  }, [])

  const handleWakeupRetryNow = useCallback(() => {
    probeHandleRef.current?.retryNow()
  }, [])

  if (authPhase === 'checking') {
    return (
      <ColdStartOverlay
        showWakeupCard={showWakeupCard}
        elapsedSeconds={elapsedSeconds}
        reconnectAttempt={reconnectAttempt}
        onRetryNow={handleWakeupRetryNow}
      />
    )
  }

  if (authPhase === 'error') {
    return (
      <main className="workspace-backdrop flex min-h-[100dvh] w-full flex-col items-center justify-center px-4 py-8 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-fg-1">
        <section className="stage-frame w-full max-w-sm rounded-lg border border-line-subtle bg-stage p-6 shadow-e2 sm:p-8">
          <div className="flex items-center gap-3">
            <div className="flex size-touch shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
              <Icon name="alert" className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-subtitle font-semibold text-fg-1">
                后端服务暂不可达
              </h1>
              <p className="mt-0.5 text-meta text-fg-3">李老师 1v1 动态课堂</p>
            </div>
          </div>
          <p className="mt-4 text-body text-fg-2">
            {statusError || '正在等待服务就绪，云容器首次冷启动通常需要 20–50 秒。'}
          </p>
          <button
            type="button"
            onClick={() => {
              setShowWakeupCard(false)
              setElapsedSeconds(0)
              setReconnectAttempt(0)
              setStatusError('')
              setAuthPhase('checking')
              setCheckSessionId((id) => id + 1)
            }}
            className="mt-5 flex min-h-touch w-full cursor-pointer items-center justify-center rounded-sm bg-accent px-4 py-2.5 text-ui font-semibold text-on-accent transition-colors hover:bg-accent-hover active:bg-accent-press"
          >
            重新连接
          </button>
        </section>
      </main>
    )
  }

  if (authPhase === 'locked') {
    return (
      <AccessGate
        notice={gateNotice}
        onAuthenticated={() => {
          setGateNotice('')
          setAuthRequired(true)
          setAuthPhase('ready')
        }}
      />
    )
  }

  return <WorkspaceApp authRequired={authRequired} onLock={handleLock} />
}

export default App
