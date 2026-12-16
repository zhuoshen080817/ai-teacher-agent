import type { BoardTrigger } from '../components/DynamicBoard'
import type { KeywordMatchHit, TeachingBeat } from './keywordTrigger'

export type LiveState =
  | 'idle'
  | 'playing'
  | 'waiting'
  | 'quiz'
  | 'quiz-feedback'
  | 'paused'
  | 'explaining'
  | 'interrupting'
  | 'listening'
  | 'awaiting-input'
  | 'thinking'
  | 'resuming'
  | 'ended'

export type RemedialMode = 'companion' | 'quiz'

export type TtsStatus = 'idle' | 'loading' | 'playing' | 'silent'

export interface RemedialSegment {
  speech_intro: string
  html_code: string
  animation_trigger: string
  beats?: TeachingBeat[]
}

/** 伴读子智能体与主讲李老师之间的结构化系统指令。 */
export interface AgentCommand {
  id: string
  type: 'ESCALATE_REMEDIAL' | 'QUIZ_REMEDIAL' | 'RESUME_FROM_REMEDIAL'
  source: 'companion' | 'quiz' | 'teacher'
  target: 'teacher' | 'companion'
  focus: string
  reason?: string
  question?: string
  issuedAt: number
}

export interface LiveMachineState {
  liveState: LiveState
  liveIndex: number
  liveStepIndex: number
  liveCaption: string
  captionProgress: number | null
  triggeredBeatIds: string[]
  triggeredKeywordMap: Record<string, string>
  activeBeatId: string | null
  activeSentenceKeywords: string[]
  liveError: string
  ttsStatus: TtsStatus
  liveFocus: string
  liveHighlightLines: number[]
  boardTrigger: BoardTrigger | null
  isPreparing: boolean
  prepareLine: string
  showInterruptInput: boolean
  quizChoice: string | null
  quizVerdict: 'correct' | 'wrong' | null
  isEscalating: boolean
  companionRaised: boolean
  companionFocus: string
  remedialBoard: RemedialSegment | null
  remedialActive: boolean
  remedialKey: number
  remedialMode: RemedialMode
  lastCommand: AgentCommand | null
}

export const initialLiveState: LiveMachineState = {
  liveState: 'idle',
  liveIndex: 0,
  liveStepIndex: -1,
  liveCaption: '',
  captionProgress: null,
  triggeredBeatIds: [],
  triggeredKeywordMap: {},
  activeBeatId: null,
  activeSentenceKeywords: [],
  liveError: '',
  ttsStatus: 'idle',
  liveFocus: '',
  liveHighlightLines: [],
  boardTrigger: null,
  isPreparing: false,
  prepareLine: '',
  showInterruptInput: false,
  quizChoice: null,
  quizVerdict: null,
  isEscalating: false,
  companionRaised: false,
  companionFocus: '',
  remedialBoard: null,
  remedialActive: false,
  remedialKey: 0,
  remedialMode: 'companion',
  lastCommand: null,
}

export type LiveAction =
  | { type: 'SET_STATE'; liveState: LiveState }
  | { type: 'SET_POSITION'; index: number; step: number }
  | { type: 'SET_CAPTION'; caption: string }
  | { type: 'SET_CAPTION_SYNC'; sentence: string; progress: number | null; resetKeywords?: boolean }
  | { type: 'TRIGGER_BOARD_ITEMS'; hits: KeywordMatchHit[] }
  | { type: 'REVEAL_REMAINING_BEATS'; ids: string[] }
  | { type: 'CLEAR_BOARD' }
  | { type: 'SET_ERROR'; error: string }
  | { type: 'SET_TTS_STATUS'; status: TtsStatus }
  | {
      type: 'PRESENT_SEGMENT'
      index: number
      step: number
      caption: string
      beatIds?: string[]
      boardTrigger?: BoardTrigger | null
      highlightLines?: number[]
      liveState: LiveState
      ttsStatus: TtsStatus
      focus?: string
    }
  | {
      type: 'ENTER_SILENT_MODE'
      error: string
      caption?: string
      revealBeatIds?: string[]
      nextLiveState?: LiveState
    }
  | { type: 'SET_FOCUS'; focus: string }
  | { type: 'SET_HIGHLIGHT_LINES'; lines: number[] }
  | { type: 'SET_BOARD_TRIGGER'; trigger: BoardTrigger | null }
  | { type: 'SET_PREPARING'; isPreparing: boolean; prepareLine?: string }
  | {
      type: 'SET_QUIZ_STATE'
      choice: string | null
      verdict: 'correct' | 'wrong' | null
    }
  | { type: 'SET_SHOW_INTERRUPT_INPUT'; show: boolean }
  | { type: 'BEGIN_INTERRUPT'; cancelEscalating?: boolean }
  | { type: 'INTERRUPT_FALLBACK_INPUT'; caption: string; error?: string }
  | { type: 'DISMISS_INTERRUPT_INPUT' }
  | {
      type: 'START_ESCALATION'
      mode: RemedialMode
      focus: string
      prepareLine: string
      command?: AgentCommand
    }
  | { type: 'ENTER_REMEDIAL'; segment: RemedialSegment }
  | { type: 'END_ESCALATION_LOADING' }
  | {
      type: 'FAIL_ESCALATION'
      error: string
      nextLiveState: LiveState
      resetMode?: boolean
    }
  | { type: 'EXIT_REMEDIAL'; nextLiveState: LiveState; command?: AgentCommand }
  | { type: 'START_CLASS'; prepareLine: string }
  | { type: 'STOP_CLASS' }
  | { type: 'RESET_SESSION'; nextIndex: number }
  | { type: 'JUMP_SEGMENT'; index: number }
  | { type: 'DISPATCH_AGENT_COMMAND'; command: AgentCommand }

// 架构红线：音频加载/播放态（playing/resuming）严禁锁死翻段、听懂了与底部交互按钮
export function isLiveBusyState(liveState: LiveState): boolean {
  return liveState === 'listening' || liveState === 'thinking'
}

export function isLiveActiveState(liveState: LiveState): boolean {
  return liveState !== 'idle' && liveState !== 'ended'
}

export function liveReducer(
  state: LiveMachineState,
  action: LiveAction,
): LiveMachineState {
  switch (action.type) {
    case 'SET_STATE':
      return {
        ...state,
        liveState: action.liveState,
        showInterruptInput:
          action.liveState === 'awaiting-input'
            ? state.showInterruptInput
            : false,
      }
    case 'SET_POSITION':
      // 换页（切换分镜）时强制擦除上一页板书与触发记录
      return {
        ...state,
        liveIndex: action.index,
        liveStepIndex: action.step,
        ...(action.index !== state.liveIndex
          ? {
              triggeredBeatIds: [],
              triggeredKeywordMap: {},
              activeBeatId: null,
              activeSentenceKeywords: [],
              captionProgress: null,
            }
          : {}),
      }
    case 'SET_CAPTION':
      return {
        ...state,
        liveCaption: action.caption,
        captionProgress: null,
        activeSentenceKeywords: [],
      }
    case 'SET_CAPTION_SYNC':
      return {
        ...state,
        liveCaption: action.sentence,
        captionProgress: action.progress,
        ...(action.resetKeywords ? { activeSentenceKeywords: [] } : {}),
      }
    case 'TRIGGER_BOARD_ITEMS': {
      if (action.hits.length === 0) return state
      const existing = new Set(state.triggeredBeatIds)
      const nextIds = [...state.triggeredBeatIds]
      const nextMap = { ...state.triggeredKeywordMap }
      const nextSentenceKeywords = [...state.activeSentenceKeywords]
      let latestId = state.activeBeatId

      for (const hit of action.hits) {
        if (!existing.has(hit.id)) {
          existing.add(hit.id)
          nextIds.push(hit.id)
          nextMap[hit.id] = hit.keyword
          latestId = hit.id
        }
        if (hit.keyword && !nextSentenceKeywords.includes(hit.keyword)) {
          nextSentenceKeywords.push(hit.keyword)
        }
      }

      return {
        ...state,
        triggeredBeatIds: nextIds,
        triggeredKeywordMap: nextMap,
        activeBeatId: latestId,
        activeSentenceKeywords: nextSentenceKeywords,
      }
    }
    case 'REVEAL_REMAINING_BEATS': {
      const existing = new Set(state.triggeredBeatIds)
      const added = action.ids.filter((id) => id && !existing.has(id))
      if (added.length === 0) return state
      const nextMap = { ...state.triggeredKeywordMap }
      for (const id of added) {
        if (!nextMap[id]) nextMap[id] = '本页小结'
      }
      return {
        ...state,
        triggeredBeatIds: [...state.triggeredBeatIds, ...added],
        triggeredKeywordMap: nextMap,
        activeBeatId: added[added.length - 1],
      }
    }
    case 'CLEAR_BOARD':
      return {
        ...state,
        triggeredBeatIds: [],
        triggeredKeywordMap: {},
        activeBeatId: null,
        activeSentenceKeywords: [],
      }
    case 'SET_ERROR':
      return { ...state, liveError: action.error }
    case 'SET_TTS_STATUS':
      return { ...state, ttsStatus: action.status }
    case 'PRESENT_SEGMENT': {
      // 架构红线：板书渲染严禁等待 TTS Promise；切段瞬间同步就绪全部板书、触发器与讲稿字幕
      const beatIds = (action.beatIds ?? []).filter(Boolean)
      const keywordMap: Record<string, string> = {}
      for (const id of beatIds) {
        keywordMap[id] = ''
      }
      return {
        ...state,
        liveIndex: action.index,
        liveStepIndex: action.step,
        liveState: action.liveState,
        ttsStatus: action.ttsStatus,
        isPreparing: false,
        liveError: '',
        liveCaption: action.caption,
        captionProgress: null,
        activeSentenceKeywords: [],
        triggeredBeatIds: beatIds,
        triggeredKeywordMap: keywordMap,
        activeBeatId: null,
        boardTrigger: action.boardTrigger ?? null,
        liveHighlightLines: action.highlightLines ?? [],
        liveFocus: action.focus ?? '',
        quizChoice: null,
        quizVerdict: null,
        showInterruptInput: false,
      }
    }
    case 'ENTER_SILENT_MODE': {
      const existing = new Set(state.triggeredBeatIds)
      const added = (action.revealBeatIds ?? []).filter(
        (id) => id && !existing.has(id),
      )
      const nextBeatIds =
        added.length > 0
          ? [...state.triggeredBeatIds, ...added]
          : state.triggeredBeatIds
      return {
        ...state,
        isPreparing: false,
        ttsStatus: 'silent',
        liveError: action.error,
        liveState: action.nextLiveState ?? 'waiting',
        ...(action.caption
          ? {
              liveCaption: action.caption,
              captionProgress: 1,
            }
          : {}),
        triggeredBeatIds: nextBeatIds,
      }
    }
    case 'SET_FOCUS':
      return { ...state, liveFocus: action.focus }
    case 'SET_HIGHLIGHT_LINES':
      return { ...state, liveHighlightLines: action.lines }
    case 'SET_BOARD_TRIGGER':
      return { ...state, boardTrigger: action.trigger }
    case 'SET_PREPARING':
      return {
        ...state,
        isPreparing: action.isPreparing,
        prepareLine:
          action.prepareLine !== undefined
            ? action.prepareLine
            : state.prepareLine,
      }
    case 'SET_QUIZ_STATE':
      return {
        ...state,
        quizChoice: action.choice,
        quizVerdict: action.verdict,
      }
    case 'SET_SHOW_INTERRUPT_INPUT':
      return {
        ...state,
        showInterruptInput: action.show,
      }
    case 'BEGIN_INTERRUPT':
      return {
        ...state,
        liveState: 'interrupting',
        liveError: '',
        showInterruptInput: false,
        isPreparing: false,
        ...(action.cancelEscalating
          ? {
              isEscalating: false,
              companionRaised: false,
              companionFocus: '',
              remedialMode: 'companion' as RemedialMode,
            }
          : {}),
      }
    case 'INTERRUPT_FALLBACK_INPUT':
      // 麦克风失败或未听到语音时从 listening 切入 awaiting-input，防止状态卡死
      return {
        ...state,
        liveState: 'awaiting-input',
        showInterruptInput: true,
        liveCaption: action.caption,
        liveError: action.error ?? state.liveError,
      }
    case 'DISMISS_INTERRUPT_INPUT':
      return {
        ...state,
        showInterruptInput: false,
        liveState: 'paused',
      }
    case 'START_ESCALATION':
      return {
        ...state,
        remedialMode: action.mode,
        companionRaised: true,
        companionFocus: action.focus,
        liveError: '',
        quizChoice: null,
        quizVerdict: null,
        boardTrigger: null,
        showInterruptInput: false,
        liveState: 'playing',
        prepareLine: action.prepareLine,
        isPreparing: true,
        isEscalating: true,
        lastCommand: action.command ?? state.lastCommand,
      }
    case 'ENTER_REMEDIAL': {
      const remedialBeatIds = (action.segment.beats ?? []).map((b) => b.id)
      const nextKey = state.remedialKey + 1
      return {
        ...state,
        remedialBoard: action.segment,
        remedialActive: true,
        remedialKey: nextKey,
        isPreparing: false,
        isEscalating: false,
        triggeredBeatIds: remedialBeatIds,
        triggeredKeywordMap: {},
        activeBeatId: null,
        activeSentenceKeywords: [],
        liveCaption: action.segment.speech_intro,
        captionProgress: null,
        boardTrigger: action.segment.html_code
          ? {
              key: nextKey,
              trigger: action.segment.animation_trigger || 'reveal-remedial',
            }
          : null,
      }
    }
    case 'END_ESCALATION_LOADING':
      return {
        ...state,
        isEscalating: false,
        isPreparing: false,
      }
    case 'FAIL_ESCALATION':
      return {
        ...state,
        companionRaised: false,
        isEscalating: false,
        isPreparing: false,
        liveError: action.error,
        liveState: action.nextLiveState,
        ...(action.resetMode ? { remedialMode: 'companion' as RemedialMode } : {}),
      }
    case 'EXIT_REMEDIAL':
      return {
        ...state,
        remedialMode: 'companion',
        remedialBoard: null,
        remedialActive: false,
        companionRaised: false,
        companionFocus: '',
        boardTrigger: null,
        triggeredBeatIds: [],
        triggeredKeywordMap: {},
        activeBeatId: null,
        activeSentenceKeywords: [],
        quizChoice: null,
        quizVerdict: null,
        showInterruptInput: false,
        liveState: action.nextLiveState,
        lastCommand: action.command ?? state.lastCommand,
      }
    case 'START_CLASS':
      // 架构红线：开课与重试本段不得用 isPreparing 骨架屏遮挡已就绪板书
      return {
        ...state,
        liveError: '',
        ttsStatus: 'loading',
        quizChoice: null,
        quizVerdict: null,
        showInterruptInput: false,
        prepareLine: action.prepareLine,
        isPreparing: false,
        liveState: 'playing',
      }
    case 'STOP_CLASS':
      return {
        ...state,
        isPreparing: false,
        ttsStatus: 'idle',
        boardTrigger: null,
        triggeredBeatIds: [],
        triggeredKeywordMap: {},
        activeBeatId: null,
        activeSentenceKeywords: [],
        showInterruptInput: false,
        isEscalating: false,
        remedialMode: 'companion',
        remedialBoard: null,
        remedialActive: false,
        companionRaised: false,
        companionFocus: '',
        liveState: 'idle',
      }
    case 'RESET_SESSION':
      return {
        ...initialLiveState,
        liveIndex: action.nextIndex,
        liveStepIndex: -1,
      }
    case 'JUMP_SEGMENT':
      return {
        ...initialLiveState,
        liveIndex: action.index,
        liveStepIndex: -1,
      }
    case 'DISPATCH_AGENT_COMMAND':
      return {
        ...state,
        lastCommand: action.command,
      }
    default:
      return state
  }
}
