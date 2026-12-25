import {
  cancelPrefetchTts,
  playTts,
  TtsError,
  type TtsPlayback,
  type TtsProgress,
} from './tts'

export type AudioChannel = 'teacher' | 'companion' | 'system'

export interface AudioBusSnapshot {
  isPlaying: boolean
  activeChannel: AudioChannel | null
  speakingMessageId: string | null
  generation: number
}

export interface AudioBusPlayOptions {
  channel: AudioChannel
  speed?: number
  messageId?: string | null
  fetchTimeoutMs?: number
  playStartTimeoutMs?: number
  maxRetries?: number
  bypassCache?: boolean
  onStarted?: () => void
  onProgress?: (progress: TtsProgress) => void
}

export interface AudioProgressPayload {
  speaking: boolean
  channel: AudioChannel | null
  sentenceProgress: number
  segmentProgress: number
  speed: number
}

type AudioBusListener = (snapshot: AudioBusSnapshot) => void
type AudioProgressListener = (payload: AudioProgressPayload) => void

/**
 * 全局单一音频总线（AudioBus）：
 * 通过严格单调递增的 generation 代际令牌，确保同一时刻最多只有一路 TTS 音频播放，
 * 任何新播放或中断都会原子停止前序音频与在途请求，从根源杜绝叠音。
 */
export class AudioBus {
  private generation = 0
  private currentPlayback: TtsPlayback | null = null
  private activeChannel: AudioChannel | null = null
  private speakingMessageId: string | null = null
  private listeners = new Set<AudioBusListener>()
  private pl = new Set<AudioProgressListener>()
  private p = { s: false, r: 0, g: 0, v: 1, el: null as HTMLAudioElement | null }

  getSnapshot(): AudioBusSnapshot {
    return {
      isPlaying: this.currentPlayback !== null,
      activeChannel: this.activeChannel,
      speakingMessageId: this.speakingMessageId,
      generation: this.generation,
    }
  }

  subscribe(listener: AudioBusListener): () => void {
    this.listeners.add(listener)
    listener(this.getSnapshot())
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit() {
    const snapshot = this.getSnapshot()
    this.listeners.forEach((listener) => listener(snapshot))
  }

  getProgressSnapshot(): AudioProgressPayload {
    const p = this.p
    return {
      speaking: p.s && this.currentPlayback !== null,
      channel: this.activeChannel,
      sentenceProgress: p.r,
      segmentProgress: p.g,
      speed: p.v,
    }
  }

  getActiveAudioElement(): HTMLAudioElement | null {
    return this.p.s && this.currentPlayback ? this.p.el : null
  }

  subscribeProgress(listener: AudioProgressListener): () => void {
    this.pl.add(listener)
    listener(this.getProgressSnapshot())
    return () => this.pl.delete(listener)
  }

  private emitP() {
    if (!this.pl.size) return
    const snap = this.getProgressSnapshot()
    this.pl.forEach((fn) => fn(snap))
  }

  publishSegmentProgress(progress: number, speaking: boolean, speed?: number) {
    const p = this.p
    p.g = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0
    p.s = speaking
    if (speed && speed > 0) p.v = speed
    this.emitP()
  }

  isChannelPlaying(channel: AudioChannel): boolean {
    return this.currentPlayback !== null && this.activeChannel === channel
  }

  /** 停止当前正在播放或待播的音频，并推进代际号使所有旧回调失效。 */
  stopAll(channelFilter?: AudioChannel): number {
    if (channelFilter && this.activeChannel !== channelFilter) {
      return this.generation
    }
    this.generation += 1
    const playback = this.currentPlayback
    this.currentPlayback = null
    this.activeChannel = null
    this.speakingMessageId = null
    this.p = { s: false, r: 0, g: 0, v: this.p.v, el: null }
    if (playback) {
      try {
        playback.stop()
      } catch {
        // 停止异常不影响总线状态清理
      }
    }
    if (!channelFilter || channelFilter === 'teacher') {
      cancelPrefetchTts()
    }
    this.emit()
    this.emitP()
    return this.generation
  }

  /** 独占通道播报一段文本，自动停止任何已有音频，返回本次播报是否正常完成。 */
  async play(
    text: string,
    options: AudioBusPlayOptions,
  ): Promise<{ completed: boolean; generation: number }> {
    const trimmed = text.trim()
    if (!trimmed) {
      return { completed: true, generation: this.generation }
    }

    const token = this.stopAll()
    this.p.v = options.speed && Number.isFinite(options.speed) ? options.speed : 1
    const playback = playTts(trimmed, {
      speed: options.speed,
      fetchTimeoutMs: options.fetchTimeoutMs,
      playStartTimeoutMs: options.playStartTimeoutMs,
      maxRetries: options.maxRetries,
      bypassCache: options.bypassCache,
      onAudioElement: (el) => {
        if (this.generation === token) this.p.el = el
      },
      onProgress: (progress) => {
        if (this.generation !== token) return
        this.p.r = progress.ratio
        this.p.s = true
        options.onProgress?.(progress)
        this.emitP()
      },
    })

    // 二次校验：防止同步阶段被更高优先级中断抢占
    if (this.generation !== token) {
      playback.stop()
      return { completed: false, generation: token }
    }

    this.currentPlayback = playback
    this.activeChannel = options.channel
    this.speakingMessageId = options.messageId ?? null
    this.emit()

    void playback.started.then((didStart) => {
      if (this.generation !== token) {
        playback.stop()
        return
      }
      if (!didStart) return
      this.p.s = true
      this.emitP()
      options.onStarted?.()
    })

    try {
      await playback.finished
      const completed = this.generation === token
      return { completed, generation: token }
    } catch (error) {
      // 架构红线：已被新代际抢占或主动中止的旧请求，其延迟异常绝不得外抛污染新段
      if (
        this.generation !== token ||
        (error instanceof TtsError && error.code === 'aborted')
      ) {
        return { completed: false, generation: token }
      }
      throw error
    } finally {
      if (this.currentPlayback === playback) {
        this.currentPlayback = null
        this.activeChannel = null
        this.speakingMessageId = null
        this.p.s = false
        this.p.el = null
        this.emit()
        this.emitP()
      }
    }
  }
}

export const audioBus = new AudioBus()
