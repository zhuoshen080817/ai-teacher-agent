/**
 * 课堂视觉先行、语音异步增强编排器（Visual-First, Audio-Non-Blocking）。
 *
 * 架构红线：板书渲染严禁等待 TTS Promise。
 * 切段、开课或重试本段时，必须先在 0ms 同步完成板书与讲稿字幕落盘，再在后台通过
 * 单调递增 sessionToken + AudioBus + AbortController 异步拉取并播放语音；任何语音
 * 加载挂起、504/500 超时、断网或 Safari 自动播放拦截都只影响伴音通道，自动优雅降级
 * 为「静默图文伴读模式」，绝不阻塞画面渲染或底部任何交互按钮。
 */

import type { AudioBus } from './audioBus'
import {
  matchKeywordTriggers,
  sliceSpokenText,
  type TeachingBeat,
} from './keywordTrigger'
import type { LiveAction, LiveMachineState } from './liveReducer'
import { splitSentences } from './sentenceSync'
import { formatTtsErrorMessage, prefetchTts } from './tts'

export interface PresentableSegment {
  segment_id?: number
  speech_intro: string
  html_code: string
  animation_trigger: string
  beats?: TeachingBeat[]
  highlight_lines?: number[]
  quiz?: unknown
}

export interface StagePlaybackControllerDeps {
  audioBus: AudioBus
  getState: () => LiveMachineState
  dispatch: (action: LiveAction) => void
  getSpeed: () => number
  fetchTimeoutMs?: number
  playStartTimeoutMs?: number
  maxRetries?: number
  prefetchNextSentence?: (sentence: string, speed: number) => void
  onSessionChange?: (session: number) => void
}

export interface PresentSegmentOptions {
  autoSpeak?: boolean
  bypassCache?: boolean
  messageId?: string | null
  isRemedial?: boolean
  onSilentFallback?: (friendlyMessage: string, error: unknown) => void
}

export function resolveSegmentSpeech(segment: PresentableSegment): string {
  const beats = segment.beats ?? []
  if (beats.length > 0) {
    const joined = beats
      .map((beat) => (beat.speech_text || beat.speech || '').trim())
      .filter(Boolean)
      .join('')
    if (joined) return joined
  }
  return (segment.speech_intro || '').trim()
}

export function resolveInitialCaption(speech: string): string {
  const sentences = splitSentences(speech)
  if (sentences.length > 0) return sentences[0]
  return speech.trim().slice(0, 120)
}

export class StagePlaybackController {
  private session = 0
  private triggerSeq = 0
  private pageSpokenText = ''
  private triggeredBeatSet = new Set<string>()
  private readonly deps: StagePlaybackControllerDeps

  constructor(deps: StagePlaybackControllerDeps) {
    this.deps = deps
  }

  getSession(): number {
    return this.session
  }

  /** 推进单调会话令牌并立即中止所有在途 TTS 与预取请求，防止过期回调覆写状态。 */
  cancel(): number {
    this.session += 1
    this.deps.onSessionChange?.(this.session)
    this.deps.audioBus.stopAll()
    return this.session
  }

  /**
   * 同步展示板书与讲稿字幕，再按需异步播放 TTS。
   * 架构红线：板书渲染严禁等待 TTS Promise。
   */
  async presentSegment(
    segment: PresentableSegment,
    index: number,
    options: PresentSegmentOptions = {},
  ): Promise<void> {
    const session = this.cancel()
    const autoSpeak = options.autoSpeak ?? true
    const beats = segment.beats ?? []
    const beatIds = beats.map((beat) => beat.id).filter(Boolean)
    const segmentSpeech = resolveSegmentSpeech(segment)
    const initialCaption = resolveInitialCaption(segmentSpeech)
    const highlightLines = segment.highlight_lines ?? []

    // 同步提交视觉层状态：ChalkBoard 全量要点与 DynamicBoard 触发器在 0ms 就绪
    this.pageSpokenText = ''
    this.triggeredBeatSet = new Set()
    const nextTrigger = segment.html_code
      ? {
          key: ++this.triggerSeq,
          trigger: segment.animation_trigger || 'reveal-1',
          highlightLines,
        }
      : null

    this.deps.dispatch({
      type: 'PRESENT_SEGMENT',
      index,
      step: 0,
      caption: initialCaption,
      beatIds,
      boardTrigger: nextTrigger,
      highlightLines,
      liveState: autoSpeak ? 'playing' : 'idle',
      ttsStatus: autoSpeak && segmentSpeech ? 'loading' : 'idle',
    })

    if (!autoSpeak) return

    const sentences = splitSentences(segmentSpeech)
    if (sentences.length === 0) {
      if (this.session !== session) return
      this.deps.audioBus.publishSegmentProgress(1, false, this.deps.getSpeed())
      this.deps.dispatch({ type: 'SET_TTS_STATUS', status: 'idle' })
      this.deps.dispatch({
        type: 'SET_STATE',
        liveState: !options.isRemedial && segment.quiz ? 'quiz' : 'waiting',
      })
      return
    }

    const totalChars = Math.max(
      1,
      sentences.reduce((n, s) => n + Math.max(1, s.trim().length), 0),
    )
    let doneChars = 0
    const emitSeg = (ratio: number, len: number, speaking: boolean) =>
      this.deps.audioBus.publishSegmentProgress(
        (doneChars + len * Math.max(0, Math.min(1, ratio))) / totalChars,
        speaking,
        this.deps.getSpeed(),
      )
    const prefetchFn = this.deps.prefetchNextSentence ?? prefetchTts

    try {
      for (let i = 0; i < sentences.length; i += 1) {
        if (this.session !== session) return
        const sentence = sentences[i].trim()
        if (!sentence) continue

        const sentenceLen = Math.max(1, sentence.length)
        const sentenceBase = this.pageSpokenText
        let revealed = false

        const syncKeywords = (ratio: number) => {
          if (this.session !== session || beats.length === 0) return
          const prefix = sliceSpokenText(sentence, ratio)
          const hits = matchKeywordTriggers(
            `${sentenceBase}${prefix}`,
            beats,
            this.triggeredBeatSet,
          )
          if (hits.length === 0) return
          for (const hit of hits) {
            this.triggeredBeatSet.add(hit.id)
          }
          this.deps.dispatch({ type: 'TRIGGER_BOARD_ITEMS', hits })
        }

        const handleStart = () => {
          if (this.session !== session || revealed) return
          revealed = true
          this.deps.dispatch({ type: 'SET_TTS_STATUS', status: 'playing' })
          this.deps.dispatch({
            type: 'SET_CAPTION_SYNC',
            sentence,
            progress: 0.02,
            resetKeywords: true,
          })
          emitSeg(0.02, sentenceLen, true)
          syncKeywords(0.02)
          if (i + 1 < sentences.length && this.session === session) {
            prefetchFn(sentences[i + 1], this.deps.getSpeed())
          }
        }

        const result = await this.deps.audioBus.play(sentence, {
          channel: 'teacher',
          speed: this.deps.getSpeed(),
          messageId: options.messageId ?? null,
          fetchTimeoutMs: this.deps.fetchTimeoutMs,
          playStartTimeoutMs: this.deps.playStartTimeoutMs,
          maxRetries: this.deps.maxRetries,
          bypassCache: Boolean(options.bypassCache && i === 0),
          onStarted: handleStart,
          onProgress: ({ ratio }) => {
            if (this.session !== session) return
            if (!revealed) handleStart()
            this.deps.dispatch({
              type: 'SET_CAPTION_SYNC',
              sentence,
              progress: ratio,
            })
            emitSeg(ratio, sentenceLen, true)
            syncKeywords(ratio)
          },
        })

        if (this.session !== session || !result.completed) return

        if (!revealed) handleStart()
        emitSeg(1, sentenceLen, i < sentences.length - 1)
        doneChars += sentenceLen
        this.deps.dispatch({
          type: 'SET_CAPTION_SYNC',
          sentence,
          progress: 1,
        })
        this.pageSpokenText = `${sentenceBase}${sentence}`
        syncKeywords(1)
      }
    } catch (error) {
      if (this.session !== session) return
      this.deps.audioBus.publishSegmentProgress(1, false, this.deps.getSpeed())
      const friendly = formatTtsErrorMessage(error)
      if (!friendly) return
      this.deps.dispatch({
        type: 'ENTER_SILENT_MODE',
        error: friendly,
        caption: initialCaption,
        revealBeatIds: beatIds,
        nextLiveState: 'waiting',
      })
      options.onSilentFallback?.(friendly, error)
      return
    }

    if (this.session !== session) return
    if (!options.isRemedial && this.deps.getState().liveIndex !== index) return

    this.deps.audioBus.publishSegmentProgress(1, false, this.deps.getSpeed())
    this.deps.dispatch({ type: 'SET_TTS_STATUS', status: 'idle' })
    this.deps.dispatch({
      type: 'SET_STATE',
      liveState: !options.isRemedial && segment.quiz ? 'quiz' : 'waiting',
    })
  }

  /** 一键重试当前段落语音：绕过坏缓存、不弹骨架屏、保持板书完整可见。 */
  async retryCurrentSegment(
    segment: PresentableSegment,
    index: number,
    options: Omit<PresentSegmentOptions, 'autoSpeak' | 'bypassCache'> = {},
  ): Promise<void> {
    await this.presentSegment(segment, index, {
      ...options,
      autoSpeak: true,
      bypassCache: true,
    })
  }
}
