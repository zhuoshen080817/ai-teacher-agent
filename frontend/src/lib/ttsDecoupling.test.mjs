import assert from 'node:assert/strict'
import fs from 'node:fs'
import module from 'node:module'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// 为 Node 24 原生 TS 剥离解析无扩展名相对导入（如 ./tts -> ./tts.ts）
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL &&
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier)
    ) {
      const candidateUrl = new URL(`${specifier}.ts`, context.parentURL)
      if (candidateUrl.protocol === 'file:' && fs.existsSync(fileURLToPath(candidateUrl))) {
        return nextResolve(candidateUrl.href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

const { AudioBus } = await import('./audioBus.ts')
const {
  initialLiveState,
  isLiveBusyState,
  liveReducer,
} = await import('./liveReducer.ts')
const ttsMod = await import('./tts.ts')
const controllerMod = await import('./stagePlaybackController.ts')

const RAW_ENGLISH_LEAK_RE =
  /The request|timed out|NotAllowedError|AbortError|Failed to fetch|Load failed|NetworkError|TypeError/i

function makeDynamicSegment(id) {
  return {
    segment_id: id,
    speech_intro: `这是第 ${id} 段核心讲解。我们现在直接看第 ${id} 段动态板书结论。`,
    html_code: `<div class="reveal-p${id}" style="opacity:0">第 ${id} 段动态板书内容</div>`,
    animation_trigger: `reveal-p${id}`,
    beats: [],
    highlight_lines: [1],
    step_by_step: [],
    speech_text: '',
    board_content: '',
    quiz: null,
  }
}

function makeBeatsSegment(id) {
  return {
    segment_id: id,
    speech_intro: `第 ${id} 段指针本质讲解。指针保存的是内存地址。`,
    html_code: `<div class="reveal-p${id}">板书快照 ${id}</div>`,
    animation_trigger: `reveal-p${id}`,
    beats: [
      {
        id: `beat-${id}-1`,
        speech_text: `第 ${id} 段指针本质讲解。`,
        speech: `第 ${id} 段指针本质讲解。`,
        board_html: `<div>指针 ${id} = 内存地址</div>`,
        board: `指针 ${id} = 内存地址`,
        trigger_keywords: ['指针', '本质'],
        kind: 'concept',
      },
      {
        id: `beat-${id}-2`,
        speech_text: `指针保存的是内存地址。`,
        speech: `指针保存的是内存地址。`,
        board_html: `<div>地址步长 = sizeof(类型)</div>`,
        board: `地址步长 = sizeof(类型)`,
        trigger_keywords: ['内存地址'],
        kind: 'formula',
      },
    ],
    highlight_lines: [],
    step_by_step: [],
    speech_text: '',
    board_content: '',
    quiz: null,
  }
}

function createFakeAudioClass(behavior) {
  const instances = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.preload = ''
      this.playsInline = false
      this.paused = true
      this.ended = false
      this.currentTime = 0
      this.duration = 1.2
      this.onended = null
      this.onerror = null
      this.ontimeupdate = null
      this.onstalled = null
      this._timers = []
      instances.push(this)
    }

    play() {
      this.paused = false
      return behavior(this)
    }

    pause() {
      this.paused = true
      for (const timer of this._timers) clearTimeout(timer)
      this._timers = []
    }
  }
  return { FakeAudio, instances }
}

function createStoreHarness(bus, overrides = {}) {
  let state = { ...initialLiveState }
  const dispatch = (action) => {
    state = liveReducer(state, action)
  }
  const controller = new controllerMod.StagePlaybackController({
    audioBus: bus,
    getState: () => state,
    dispatch,
    getSpeed: () => 1.0,
    fetchTimeoutMs: overrides.fetchTimeoutMs ?? 80,
    playStartTimeoutMs: overrides.playStartTimeoutMs ?? 80,
    maxRetries: overrides.maxRetries ?? 0,
  })
  return {
    getState: () => state,
    dispatch,
    controller,
  }
}

async function flushMicrotasks(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('TTS 通道与视觉板书物理隔离防回归护栏', () => {
  let origFetch
  let origAudio
  let origCreateObjectURL
  let origRevokeObjectURL
  let origRaf
  let origCancelRaf

  beforeEach(() => {
    origFetch = globalThis.fetch
    origAudio = globalThis.Audio
    origCreateObjectURL = URL.createObjectURL
    origRevokeObjectURL = URL.revokeObjectURL
    origRaf = globalThis.requestAnimationFrame
    origCancelRaf = globalThis.cancelAnimationFrame

    URL.createObjectURL = () => 'blob:offline-test-audio'
    URL.revokeObjectURL = () => {}
    globalThis.requestAnimationFrame = () => 0
    globalThis.cancelAnimationFrame = () => {}
    ttsMod.clearTtsClientCache?.()
  })

  afterEach(() => {
    globalThis.fetch = origFetch
    globalThis.Audio = origAudio
    URL.createObjectURL = origCreateObjectURL
    URL.revokeObjectURL = origRevokeObjectURL
    globalThis.requestAnimationFrame = origRaf
    globalThis.cancelAnimationFrame = origCancelRaf
    ttsMod.clearTtsClientCache?.()
  })

  it('架构不变量：START_CLASS 不得触发全屏骨架屏，playing 状态不得锁死翻段/交互', () => {
    const started = liveReducer(initialLiveState, {
      type: 'START_CLASS',
      prepareLine: '准备中',
    })
    assert.equal(started.isPreparing, false, '开课/切段严禁覆盖 isPreparing 骨架遮罩')
    assert.equal(
      isLiveBusyState('playing'),
      false,
      '语音播放/加载态严禁锁死翻段与底部交互按钮',
    )
    assert.equal(
      isLiveBusyState('resuming'),
      false,
      '语音恢复态严禁锁死翻段与底部交互按钮',
    )
  })

  it('场景 1：/api/tts 永久挂起时，DynamicBoard 与 ChalkBoard 均 0ms 立即就绪且超时后优雅切静默模式', async () => {
    const signals = []
    globalThis.fetch = (_url, init = {}) => {
      signals.push(init.signal)
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        })
      })
    }
    const { FakeAudio } = createFakeAudioClass(() => Promise.resolve())
    globalThis.Audio = FakeAudio

    const bus = new AudioBus()
    const { getState, controller } = createStoreHarness(bus, {
      fetchTimeoutMs: 70,
      maxRetries: 0,
    })

    // 1A: DynamicBoard 分镜（html_code + animation_trigger）
    const segDyn = makeDynamicSegment(4)
    const runPromise = controller.presentSegment(segDyn, 3, { autoSpeak: true })

    // 同步断言：0ms（未 await TTS）板书触发器、讲稿文字、非遮挡、非锁死全部立即可用
    const immediate = getState()
    assert.equal(immediate.liveIndex, 3)
    assert.equal(immediate.isPreparing, false)
    assert.ok(immediate.boardTrigger, 'DynamicBoard trigger 必须 0 阻塞同步就绪')
    assert.equal(immediate.boardTrigger.trigger, 'reveal-p4')
    assert.ok(immediate.liveCaption.includes('第 4 段'), '讲稿文字必须立即呈现')
    assert.equal(isLiveBusyState(immediate.liveState), false)

    // 等待超时熔断完成
    await runPromise
    const afterTimeout = getState()
    assert.ok(signals.length >= 1)
    assert.equal(signals[0]?.aborted, true, '挂起超时后必须通过 AbortController 中止在途 fetch')
    assert.equal(afterTimeout.liveState, 'waiting', '超时后必须降级到可交互 waiting 静默态')
    assert.equal(afterTimeout.ttsStatus, 'silent')
    assert.ok(afterTimeout.boardTrigger, '降级后 DynamicBoard trigger 必须保持完整')
    assert.ok(afterTimeout.liveError.length > 0, '必须提供清晰中文静默提示')
    assert.equal(
      RAW_ENGLISH_LEAK_RE.test(afterTimeout.liveError),
      false,
      `错误提示不得暴露裸英文异常：${afterTimeout.liveError}`,
    )

    // 1B: ChalkBoard 分镜（beats 数组）同样 0ms 立即完整展示所有要点
    const segBeats = makeBeatsSegment(1)
    const runBeats = controller.presentSegment(segBeats, 0, { autoSpeak: true })
    const immediateBeats = getState()
    assert.deepEqual(immediateBeats.triggeredBeatIds, ['beat-1-1', 'beat-1-2'])
    assert.equal(immediateBeats.isPreparing, false)
    await runBeats
    assert.deepEqual(getState().triggeredBeatIds, ['beat-1-1', 'beat-1-2'])
  })

  it('场景 2：/api/tts 返回 504 / 500 或抛 TimeoutError 时优雅降级中文提示，一键重试放行后干净恢复', async () => {
    const responses = [
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ detail: 'The request timed out.' }), {
            status: 504,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ detail: 'Internal Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
      () => Promise.reject(new TypeError('The request timed out.')),
      () =>
        Promise.resolve(
          new Response(new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0]), {
            status: 200,
            headers: { 'Content-Type': 'audio/wav' },
          }),
        ),
    ]
    let idx = 0
    globalThis.fetch = () => {
      const fn = responses[Math.min(idx, responses.length - 1)]
      idx += 1
      return fn()
    }

    const { FakeAudio } = createFakeAudioClass((audio) => {
      const timer = setTimeout(() => {
        audio.currentTime = 1.2
        audio.ended = true
        audio.onended?.()
      }, 15)
      audio._timers.push(timer)
      return Promise.resolve()
    })
    globalThis.Audio = FakeAudio

    const bus = new AudioBus()
    const { getState, controller } = createStoreHarness(bus, { maxRetries: 0 })
    const seg = makeDynamicSegment(5)

    // 504 -> 500 -> TypeError("The request timed out.")
    for (let round = 0; round < 3; round += 1) {
      await controller.presentSegment(seg, 4, { autoSpeak: true, bypassCache: true })
      const st = getState()
      assert.equal(st.liveState, 'waiting')
      assert.equal(st.ttsStatus, 'silent')
      assert.ok(st.boardTrigger)
      assert.ok(st.liveError.length > 0)
      assert.equal(
        RAW_ENGLISH_LEAK_RE.test(st.liveError),
        false,
        `第 ${round + 1} 轮异常文案泄漏英文：${st.liveError}`,
      )
    }

    // 第 4 次：一键重试本段（Mock 音频放行）-> 错误清空、不弹骨架、正常播完
    const retryPromise = controller.retryCurrentSegment(seg, 4)
    assert.equal(getState().isPreparing, false, '重试本段不得弹出骨架屏遮挡既有板书')
    assert.equal(getState().liveError, '')
    await retryPromise
    assert.equal(getState().liveError, '')
    assert.equal(getState().ttsStatus, 'idle')
    assert.equal(getState().liveState, 'waiting')
  })

  it('场景 3：iOS Safari 自动播放拦截（NotAllowedError）与音频加载挂起均优雅切静默且不暴露英文', async () => {
    globalThis.fetch = () =>
      Promise.resolve(
        new Response(new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0]), {
          status: 200,
          headers: { 'Content-Type': 'audio/wav' },
        }),
      )

    // 3A: Safari NotAllowedError ("The request is not allowed by the user agent...")
    const blockedAudio = createFakeAudioClass(() =>
      Promise.reject(
        new DOMException(
          'The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.',
          'NotAllowedError',
        ),
      ),
    )
    globalThis.Audio = blockedAudio.FakeAudio

    const bus = new AudioBus()
    const { getState, controller } = createStoreHarness(bus)
    await controller.presentSegment(makeDynamicSegment(6), 5, { autoSpeak: true })

    const blockedState = getState()
    assert.equal(blockedState.liveState, 'waiting')
    assert.equal(blockedState.ttsStatus, 'silent')
    assert.ok(blockedState.boardTrigger)
    assert.equal(blockedState.boardTrigger.trigger, 'reveal-p6')
    assert.match(blockedState.liveError, /自动播放|自动朗读|重试本段/)
    assert.equal(
      RAW_ENGLISH_LEAK_RE.test(blockedState.liveError),
      false,
      `Safari 拦截文案不得暴露英文：${blockedState.liveError}`,
    )

    // 3B: Safari 音频 play() 永久挂起 -> 播放启动看门狗超时脱困
    const hungAudio = createFakeAudioClass(() => new Promise(() => {}))
    globalThis.Audio = hungAudio.FakeAudio
    await controller.presentSegment(makeDynamicSegment(7), 6, {
      autoSpeak: true,
      bypassCache: true,
    })
    const hungState = getState()
    assert.equal(hungState.liveState, 'waiting')
    assert.equal(hungState.ttsStatus, 'silent')
    assert.equal(RAW_ENGLISH_LEAK_RE.test(hungState.liveError), false)
  })

  it('场景 4：连续快速切段 5 次触发竞态，旧请求全部被 AbortController 取消且绝不覆写新段状态', async () => {
    const pendingFetches = []
    let releaseSeg5 = false
    const makeOkWavResponse = () =>
      new Response(new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0]), {
        status: 200,
        headers: { 'Content-Type': 'audio/wav' },
      })

    globalThis.fetch = (_url, init = {}) => {
      const body = typeof init.body === 'string' ? init.body : ''
      if (releaseSeg5) {
        return Promise.resolve(makeOkWavResponse())
      }
      const record = {
        signal: init.signal,
        body,
        resolve: null,
        reject: null,
      }
      pendingFetches.push(record)
      return new Promise((resolve, reject) => {
        record.resolve = resolve
        record.reject = reject
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    }

    const { FakeAudio } = createFakeAudioClass((audio) => {
      const timer = setTimeout(() => {
        audio.currentTime = 1.2
        audio.ended = true
        audio.onended?.()
      }, 15)
      audio._timers.push(timer)
      return Promise.resolve()
    })
    globalThis.Audio = FakeAudio

    const bus = new AudioBus()
    const { getState, controller } = createStoreHarness(bus, {
      fetchTimeoutMs: 2000,
      maxRetries: 0,
    })

    const runs = []
    for (let i = 0; i < 5; i += 1) {
      runs.push(controller.presentSegment(makeDynamicSegment(i + 1), i, { autoSpeak: true }))
    }

    // 切段完毕瞬间，前 4 段 fetch 的 AbortSignal 必须已全部置为 aborted=true
    assert.equal(pendingFetches.length, 5, '应为 5 次切段发起各自可取消的请求')
    for (let i = 0; i < 4; i += 1) {
      assert.equal(
        pendingFetches[i].signal?.aborted,
        true,
        `第 ${i + 1} 段过期请求必须立即被 AbortController 取消`,
      )
    }
    assert.equal(pendingFetches[4].signal?.aborted, false, '当前第 5 段请求必须保持存活')

    // 刻意在旧请求已被取消后再尝试延迟注入 500 错包，模拟网络回调乱序
    pendingFetches[0].reject?.(new Error('The request timed out.'))
    pendingFetches[2].resolve?.(new Response('boom', { status: 500 }))
    await flushMicrotasks()

    // 最终放行第 5 段音频（含后续句）
    releaseSeg5 = true
    pendingFetches[4].resolve?.(makeOkWavResponse())
    await Promise.all(runs)

    const finalState = getState()
    assert.equal(finalState.liveIndex, 4, '过期回调不得篡改当前分镜索引')
    assert.equal(finalState.boardTrigger?.trigger, 'reveal-p5')
    assert.equal(finalState.liveError, '', '过期段报错不得污染当前正常段落的错误状态')
    assert.equal(finalState.liveState, 'waiting')
    assert.ok(finalState.liveCaption.includes('第 5 段'))
  })

  it('文案净身护栏：所有常见英文网络/浏览器异常均被映射为简洁中文且无裸英文泄漏', () => {
    const samples = [
      new TypeError('The request timed out.'),
      new DOMException(
        'The request is not allowed by the user agent or the platform in the current context.',
        'NotAllowedError',
      ),
      new DOMException('The operation was aborted.', 'AbortError'),
      new TypeError('Failed to fetch'),
      new TypeError('Load failed'),
      new Error('HTTP 504 Gateway Timeout'),
      new Error('语音合成失败（model=cosyvoice-v3-flash）：The request timed out'),
    ]
    for (const err of samples) {
      const msg = ttsMod.formatTtsErrorMessage(err)
      assert.ok(msg.length >= 6 && msg.length <= 60, `提示文案应简洁清晰：${msg}`)
      assert.equal(
        RAW_ENGLISH_LEAK_RE.test(msg),
        false,
        `严禁暴露裸英文异常：${msg}`,
      )
    }
  })
})
