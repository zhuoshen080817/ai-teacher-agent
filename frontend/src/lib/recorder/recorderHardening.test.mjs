import assert from 'node:assert/strict'
import fs from 'node:fs'
import module from 'node:module'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// 为 Node 24 原生 TS 剥离解析无扩展名相对导入（如 ./mediaSupport -> ./mediaSupport.ts）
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

function compareIdbKeys(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length)
    for (let i = 0; i < len; i += 1) {
      const diff = compareIdbKeys(a[i], b[i])
      if (diff !== 0) return diff
    }
    return a.length - b.length
  }
  if (a === b) return 0
  if (a < b) return -1
  return 1
}

class FakeIDBKeyRange {
  constructor(lower, upper) {
    this.lower = lower
    this.upper = upper
  }

  static bound(lower, upper) {
    return new FakeIDBKeyRange(lower, upper)
  }

  includes(key) {
    return compareIdbKeys(key, this.lower) >= 0 && compareIdbKeys(key, this.upper) <= 0
  }
}

function createFakeIndexedDB() {
  const stores = new Map([
    ['sessions', new Map()],
    ['chunks', new Map()],
  ])
  const storeKeyPaths = new Map([
    ['sessions', 'id'],
    ['chunks', ['sessionId', 'segment', 'index']],
  ])
  const openDatabases = new Set()

  function extractKey(storeName, value) {
    const keyPath = storeKeyPaths.get(storeName)
    if (Array.isArray(keyPath)) {
      return keyPath.map((field) => value[field])
    }
    return value[keyPath]
  }

  function serializeKey(key) {
    return JSON.stringify(key)
  }

  function createObjectStore(name) {
    if (!stores.has(name)) {
      stores.set(name, new Map())
    }
    return {
      put(value) {
        const key = extractKey(name, value)
        stores.get(name).set(serializeKey(key), { key, value })
        const req = { result: key, error: null, onsuccess: null, onerror: null }
        queueMicrotask(() => req.onsuccess?.())
        return req
      },
      get(key) {
        const entry = stores.get(name).get(serializeKey(key))
        const req = {
          result: entry ? entry.value : undefined,
          error: null,
          onsuccess: null,
          onerror: null,
        }
        queueMicrotask(() => req.onsuccess?.())
        return req
      },
      getAll(range) {
        const entries = Array.from(stores.get(name).values())
          .filter((entry) => (!range ? true : range.includes(entry.key)))
          .sort((a, b) => compareIdbKeys(a.key, b.key))
          .map((entry) => entry.value)
        const req = { result: entries, error: null, onsuccess: null, onerror: null }
        queueMicrotask(() => req.onsuccess?.())
        return req
      },
      delete(keyOrRange) {
        const map = stores.get(name)
        if (keyOrRange instanceof FakeIDBKeyRange) {
          for (const [k, entry] of map.entries()) {
            if (keyOrRange.includes(entry.key)) {
              map.delete(k)
            }
          }
        } else {
          map.delete(serializeKey(keyOrRange))
        }
        const req = { result: undefined, error: null, onsuccess: null, onerror: null }
        queueMicrotask(() => req.onsuccess?.())
        return req
      },
    }
  }

  const fakeIdb = {
    open() {
      const db = {
        objectStoreNames: {
          contains(name) {
            return stores.has(name)
          },
        },
        createObjectStore(name, opts) {
          if (opts?.keyPath) {
            storeKeyPaths.set(name, opts.keyPath)
          }
          if (!stores.has(name)) {
            stores.set(name, new Map())
          }
          return createObjectStore(name)
        },
        transaction() {
          const tx = {
            error: null,
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore(name) {
              return createObjectStore(name)
            },
          }
          setTimeout(() => {
            tx.oncomplete?.()
          }, 0)
          return tx
        },
        close() {
          openDatabases.delete(db)
          db.onclose?.()
        },
        onversionchange: null,
        onclose: null,
      }
      openDatabases.add(db)
      const req = {
        result: db,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      }
      queueMicrotask(() => {
        req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req
    },
    reset() {
      for (const map of stores.values()) {
        map.clear()
      }
    },
    closeAll() {
      for (const db of Array.from(openDatabases)) {
        db.close()
      }
    },
    getRawChunks() {
      return Array.from(stores.get('chunks').values()).map((entry) => entry.value)
    },
    getRawSession(id) {
      return stores.get('sessions').get(serializeKey(id))?.value ?? null
    },
  }

  return fakeIdb
}

function createFakeStream() {
  const track = {
    readyState: 'live',
    muted: false,
    onended: null,
    onmute: null,
    onunmute: null,
    stopCalls: 0,
    stop() {
      this.stopCalls += 1
      this.readyState = 'ended'
    },
    setMuted(nextMuted) {
      this.muted = nextMuted
      if (nextMuted) {
        this.onmute?.()
      } else {
        this.onunmute?.()
      }
    },
  }
  return {
    track,
    getAudioTracks() {
      return [track]
    },
    getTracks() {
      return [track]
    },
  }
}

function createBrowserEnv() {
  const windowListeners = new Map()
  const documentListeners = new Map()
  const activeIntervals = new Map()
  const activeTimeouts = new Map()
  const recordedTimeoutDelays = []
  let nextTimerId = 1

  const audioContextInstances = []
  const mediaRecorderInstances = []
  const wakeLockSentinels = []

  let activeWebLocks = 0
  let supportedMimePredicate = () => true
  let recorderFallbackOnOptions = false
  let recorderActualMimeType = ''
  let getUserMediaImpl = async () => createFakeStream()
  let enumerateDevicesImpl = null
  let wakeLockRequestImpl = null

  function addListener(map, type, fn) {
    if (!map.has(type)) map.set(type, new Set())
    map.get(type).add(fn)
  }

  function removeListener(map, type, fn) {
    map.get(type)?.delete(fn)
  }

  function dispatch(map, type) {
    for (const fn of Array.from(map.get(type) ?? [])) {
      fn()
    }
  }

  class FakeAudioContext {
    constructor() {
      this.state = 'running'
      this.resumeCalls = 0
      this.closeCalls = 0
      this.sources = []
      this.analysers = []
      audioContextInstances.push(this)
    }

    async resume() {
      this.resumeCalls += 1
      this.state = 'running'
    }

    async close() {
      this.closeCalls += 1
      this.state = 'closed'
    }

    createMediaStreamSource() {
      const source = {
        disconnectCalls: 0,
        connectedTo: null,
        connect(target) {
          this.connectedTo = target
        },
        disconnect() {
          this.disconnectCalls += 1
        },
      }
      this.sources.push(source)
      return source
    }

    createAnalyser() {
      const analyser = {
        fftSize: 512,
        smoothingTimeConstant: 0.6,
        disconnectCalls: 0,
        getFloatTimeDomainData(buf) {
          buf.fill(0.1)
        },
        disconnect() {
          this.disconnectCalls += 1
        },
      }
      this.analysers.push(analyser)
      return analyser
    }
  }

  class FakeMediaRecorder {
    static isTypeSupported(mimeType) {
      return supportedMimePredicate(mimeType)
    }

    constructor(stream, options) {
      if (options && recorderFallbackOnOptions) {
        throw new Error('Unsupported MediaRecorder options')
      }
      this.stream = stream
      this.options = options
      this.mimeType = recorderActualMimeType || options?.mimeType || ''
      this.state = 'inactive'
      this.ondataavailable = null
      this.onerror = null
      this.onstop = null
      this.requestDataCalls = 0
      this.stopCalls = 0
      this.startCalls = 0
      mediaRecorderInstances.push(this)
    }

    start() {
      this.startCalls += 1
      this.state = 'recording'
    }

    pause() {
      this.state = 'paused'
    }

    resume() {
      this.state = 'recording'
    }

    requestData() {
      this.requestDataCalls += 1
    }

    stop() {
      this.stopCalls += 1
      this.state = 'inactive'
      const handler = this.onstop
      if (handler) {
        queueMicrotask(() => handler.call(this, {}))
      }
    }

    emitData(blob) {
      this.ondataavailable?.({ data: blob })
    }
  }

  const realSetTimeout = globalThis.setTimeout.bind(globalThis)
  const realClearTimeout = globalThis.clearTimeout.bind(globalThis)

  const fakeWindow = {
    location: { origin: 'https://recorder.test' },
    MediaRecorder: FakeMediaRecorder,
    AudioContext: FakeAudioContext,
    addEventListener(type, fn) {
      addListener(windowListeners, type, fn)
    },
    removeEventListener(type, fn) {
      removeListener(windowListeners, type, fn)
    },
    setInterval(fn, ms) {
      const id = nextTimerId++
      activeIntervals.set(id, { fn, ms })
      return id
    },
    clearInterval(id) {
      activeIntervals.delete(id)
    },
    setTimeout(fn, ms) {
      recordedTimeoutDelays.push(ms)
      const id = nextTimerId++
      const nativeId = realSetTimeout(() => {
        activeTimeouts.delete(id)
        fn()
      }, Math.min(ms, 20))
      activeTimeouts.set(id, nativeId)
      return id
    },
    clearTimeout(id) {
      const nativeId = activeTimeouts.get(id)
      if (nativeId !== undefined) {
        realClearTimeout(nativeId)
        activeTimeouts.delete(id)
      }
    },
  }

  const fakeDocument = {
    visibilityState: 'visible',
    hidden: false,
    addEventListener(type, fn) {
      addListener(documentListeners, type, fn)
    },
    removeEventListener(type, fn) {
      removeListener(documentListeners, type, fn)
    },
  }

  const fakeNavigator = {
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',
    maxTouchPoints: 5,
    mediaDevices: {
      getUserMedia(constraints) {
        return getUserMediaImpl(constraints)
      },
      enumerateDevices() {
        if (enumerateDevicesImpl) {
          return enumerateDevicesImpl()
        }
        return Promise.resolve([])
      },
    },
    locks: {
      async request(_name, _opts, cb) {
        if (activeWebLocks > 0) {
          return cb(null)
        }
        activeWebLocks += 1
        try {
          return await cb({ name: 'classroom-recorder' })
        } finally {
          activeWebLocks -= 1
        }
      },
    },
    wakeLock: {
      async request() {
        if (wakeLockRequestImpl) {
          return wakeLockRequestImpl()
        }
        const sentinel = {
          released: false,
          releaseCalls: 0,
          listeners: new Map(),
          async release() {
            this.releaseCalls += 1
            this.released = true
            for (const fn of this.listeners.get('release') ?? []) {
              fn()
            }
          },
          addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, new Set())
            this.listeners.get(type).add(fn)
          },
        }
        wakeLockSentinels.push(sentinel)
        return sentinel
      },
    },
    storage: {
      async persist() {
        return true
      },
      async estimate() {
        return { quota: 2 * 1024 * 1024 * 1024, usage: 1024 }
      },
    },
  }

  return {
    window: fakeWindow,
    document: fakeDocument,
    navigator: fakeNavigator,
    FakeMediaRecorder,
    FakeAudioContext,
    audioContextInstances,
    mediaRecorderInstances,
    wakeLockSentinels,
    activeIntervals,
    activeTimeouts,
    recordedTimeoutDelays,
    getActiveWebLocks: () => activeWebLocks,
    getWindowListenerCount: (type) => windowListeners.get(type)?.size ?? 0,
    getDocumentListenerCount: (type) => documentListeners.get(type)?.size ?? 0,
    setSupportedMimePredicate(fn) {
      supportedMimePredicate = fn
    },
    setRecorderFallback(fallbackOnOptions, actualMimeType) {
      recorderFallbackOnOptions = fallbackOnOptions
      recorderActualMimeType = actualMimeType
    },
    setGetUserMedia(fn) {
      getUserMediaImpl = fn
    },
    setEnumerateDevices(fn) {
      enumerateDevicesImpl = fn
    },
    setWakeLockRequest(fn) {
      wakeLockRequestImpl = fn
    },
    emitVisibility(state) {
      fakeDocument.visibilityState = state
      fakeDocument.hidden = state === 'hidden'
      dispatch(documentListeners, 'visibilitychange')
    },
    emitPageHide() {
      dispatch(windowListeners, 'pagehide')
    },
    cleanupPendingTimers() {
      for (const nativeId of activeTimeouts.values()) {
        realClearTimeout(nativeId)
      }
      activeTimeouts.clear()
      activeIntervals.clear()
    },
  }
}

async function flushAsyncWork(rounds = 5) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

const originalGlobals = {
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  MediaRecorder: Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder'),
  AudioContext: Object.getOwnPropertyDescriptor(globalThis, 'AudioContext'),
  indexedDB: Object.getOwnPropertyDescriptor(globalThis, 'indexedDB'),
  IDBKeyRange: Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange'),
  XMLHttpRequest: Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest'),
  fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
}

function setGlobal(key, value) {
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  })
}

function restoreGlobals() {
  for (const [key, desc] of Object.entries(originalGlobals)) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc)
    } else {
      delete globalThis[key]
    }
  }
}

const fakeIdb = createFakeIndexedDB()
let env = createBrowserEnv()

function installEnv() {
  env = createBrowserEnv()
  fakeIdb.reset()
  setGlobal('window', env.window)
  setGlobal('document', env.document)
  setGlobal('navigator', env.navigator)
  setGlobal('MediaRecorder', env.FakeMediaRecorder)
  setGlobal('AudioContext', env.FakeAudioContext)
  setGlobal('indexedDB', fakeIdb)
  setGlobal('IDBKeyRange', FakeIDBKeyRange)
  setGlobal('fetch', async () => ({
    ok: true,
    status: 200,
    async json() {
      return {}
    },
  }))
}

installEnv()

const mediaSupport = await import('./mediaSupport.ts')
const recordingStore = await import('./recordingStore.ts')
const classroomRecorder = await import('./classroomRecorder.ts')
const uploadLib = await import('../upload.ts')

const { pickPreferredBuiltInMicDeviceId, pickRecorderFormat } = mediaSupport
const { appendChunk, createSession, getSession, listChunks } = recordingStore
const { ClassroomRecorderEngine } = classroomRecorder
const { computeRetryDelayMs, isRetryableUploadError, uploadApiJson, uploadFilesInChunks } =
  uploadLib

describe('录音引擎与弱网分片上传极端边界加固', () => {
  beforeEach(() => {
    installEnv()
  })

  afterEach(() => {
    env.cleanupPendingTimers()
  })

  describe('1. MIME 降级优先级与扩展名匹配', () => {
    it('非 Apple 设备严格按 audio/webm;codecs=opus → audio/webm → audio/mp4;codecs=mp4a.40.2 → audio/mp4 → audio/ogg;codecs=opus 降级', () => {
      env.navigator.userAgent =
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36'

      env.setSupportedMimePredicate(
        (mime) => mime === 'audio/webm' || mime === 'audio/mp4;codecs=mp4a.40.2',
      )
      assert.deepEqual(pickRecorderFormat(), {
        mimeType: 'audio/webm',
        ext: 'webm',
      })

      env.setSupportedMimePredicate(
        (mime) => mime === 'audio/mp4' || mime === 'audio/ogg;codecs=opus',
      )
      assert.deepEqual(pickRecorderFormat(), {
        mimeType: 'audio/mp4',
        ext: 'm4a',
      })

      env.setSupportedMimePredicate((mime) => mime === 'audio/ogg;codecs=opus')
      assert.deepEqual(pickRecorderFormat(), {
        mimeType: 'audio/ogg;codecs=opus',
        ext: 'ogg',
      })
    })

    it('Apple WebKit 优先 audio/mp4 系列，并在不支持 mp4 时回退到 audio/webm', () => {
      env.navigator.userAgent =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'

      env.setSupportedMimePredicate(
        (mime) => mime === 'audio/webm;codecs=opus' || mime === 'audio/mp4',
      )
      assert.deepEqual(pickRecorderFormat(), {
        mimeType: 'audio/mp4',
        ext: 'm4a',
      })

      env.setSupportedMimePredicate(
        (mime) => mime === 'audio/webm' || mime === 'audio/ogg;codecs=opus',
      )
      assert.deepEqual(pickRecorderFormat(), {
        mimeType: 'audio/webm',
        ext: 'webm',
      })
    })

    it('MediaRecorder(stream, options) 回退到无参构造时，按实际 recorder.mimeType 推导扩展名防止失配', async () => {
      env.setSupportedMimePredicate((mime) => mime === 'audio/webm;codecs=opus')
      env.setRecorderFallback(true, 'audio/mp4;codecs=mp4a.40.2')

      const engine = new ClassroomRecorderEngine()
      await engine.start()

      const snap = engine.getSnapshot()
      assert.equal(snap.state, 'recording')
      assert.equal(snap.session?.mimeType, 'audio/mp4;codecs=mp4a.40.2')
      assert.equal(snap.session?.ext, 'm4a')

      engine.dispose()
    })
  })

  describe('2. 0 字节保护', () => {
    it('appendChunk 拦截 0 字节 Blob，不写入 chunks store 且不改变计数', async () => {
      const session = await createSession({ mimeType: 'audio/webm', ext: 'webm' })
      const emptyBlob = new Blob([], { type: 'audio/webm' })

      const result = await appendChunk(
        {
          sessionId: session.id,
          segment: 0,
          index: 0,
          blob: emptyBlob,
          at: Date.now(),
        },
        5000,
      )

      assert.equal(result?.id, session.id)
      assert.equal(result?.bytes, 0)
      assert.equal(result?.durationMs, 0)
      assert.equal((await listChunks(session.id)).length, 0)
      assert.equal(fakeIdb.getRawChunks().length, 0)
    })

    it('ClassroomRecorderEngine 忽略 0 字节 ondataavailable 事件，仅持久化有效分片', async () => {
      const engine = new ClassroomRecorderEngine()
      await engine.start()

      const recorder = env.mediaRecorderInstances[0]
      recorder.emitData(new Blob([], { type: 'audio/webm' }))
      await flushAsyncWork()

      const sessionId = engine.getSnapshot().session?.id
      assert.ok(sessionId)
      assert.equal(engine.getSnapshot().bytes, 0)
      assert.equal((await listChunks(sessionId)).length, 0)

      recorder.emitData(new Blob([new Uint8Array(64)], { type: 'audio/webm' }))
      await flushAsyncWork()

      const chunks = await listChunks(sessionId)
      assert.equal(chunks.length, 1)
      assert.equal(chunks[0].index, 0)
      assert.equal(engine.getSnapshot().bytes, 64)

      engine.dispose()
    })

    it('uploadFilesInChunks 入口拒绝 0 字节文件且不发任何网络请求', async () => {
      let fetchCalls = 0
      let xhrCalls = 0
      setGlobal('fetch', async () => {
        fetchCalls += 1
        throw new Error('不应调用 fetch')
      })
      setGlobal(
        'XMLHttpRequest',
        class {
          open() {
            xhrCalls += 1
          }
        },
      )

      const emptyFile = new File([], '空课堂录音.webm', { type: 'audio/webm' })
      await assert.rejects(
        () => uploadFilesInChunks([emptyFile]),
        /空课堂录音\.webm.*0 字节/,
      )
      assert.equal(fetchCalls, 0)
      assert.equal(xhrCalls, 0)
    })
  })

  describe('3. 切后台落盘、前台恢复与 WakeLock 异步竞态', () => {
    it('visibilitychange(hidden) 与 pagehide 触发 requestData() 并持久化 durationMs', async () => {
      const engine = new ClassroomRecorderEngine()
      await engine.start()
      const recorder = env.mediaRecorderInstances[0]
      const sessionId = engine.getSnapshot().session?.id
      assert.ok(sessionId)

      await new Promise((resolve) => setTimeout(resolve, 15))
      env.emitVisibility('hidden')
      await flushAsyncWork()

      assert.equal(recorder.requestDataCalls, 1)
      const afterHidden = await getSession(sessionId)
      assert.ok((afterHidden?.durationMs ?? 0) > 0)

      await new Promise((resolve) => setTimeout(resolve, 15))
      env.emitPageHide()
      await flushAsyncWork()

      assert.equal(recorder.requestDataCalls, 2)
      const afterPageHide = await getSession(sessionId)
      assert.ok((afterPageHide?.durationMs ?? 0) >= (afterHidden?.durationMs ?? 0))

      engine.dispose()
    })

    it('切回 visible 且未中断时自动重申 WakeLock 并恢复 suspended AudioContext', async () => {
      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      assert.equal(env.wakeLockSentinels.length, 1)
      // 模拟切后台时系统释放了 WakeLock 并挂起 AudioContext
      await env.wakeLockSentinels[0].release()
      const ctx = env.audioContextInstances[0]
      ctx.state = 'suspended'
      const resumeBefore = ctx.resumeCalls

      env.emitVisibility('hidden')
      env.emitVisibility('visible')
      await flushAsyncWork()

      assert.equal(env.wakeLockSentinels.length, 2)
      assert.equal(ctx.resumeCalls, resumeBefore + 1)
      assert.equal(ctx.state, 'running')

      // 用户手势显式调用 resumeAudioContextIfNeeded 也应恢复 suspended 状态
      ctx.state = 'suspended'
      engine.resumeAudioContextIfNeeded()
      assert.equal(ctx.resumeCalls, resumeBefore + 2)

      engine.dispose()
    })

    it('异步 WakeLock 在 stop() 后才 resolve 时立即 release() 不泄漏句柄', async () => {
      let resolveWakeLock
      const lateSentinel = {
        released: false,
        releaseCalls: 0,
        async release() {
          this.releaseCalls += 1
          this.released = true
        },
        addEventListener() {},
      }
      env.setWakeLockRequest(
        () =>
          new Promise((resolve) => {
            resolveWakeLock = () => resolve(lateSentinel)
          }),
      )

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await engine.stop()

      resolveWakeLock()
      await flushAsyncWork()

      assert.equal(lateSentinel.releaseCalls, 1)
      assert.equal(lateSentinel.released, true)
    })

    it('异步 WakeLock 在 dispose() 后才 resolve 时立即 release() 不泄漏句柄', async () => {
      let resolveWakeLock
      const lateSentinel = {
        released: false,
        releaseCalls: 0,
        async release() {
          this.releaseCalls += 1
          this.released = true
        },
        addEventListener() {},
      }
      env.setWakeLockRequest(
        () =>
          new Promise((resolve) => {
            resolveWakeLock = () => resolve(lateSentinel)
          }),
      )

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      engine.dispose()

      resolveWakeLock()
      await flushAsyncWork()

      assert.equal(lateSentinel.releaseCalls, 1)
      assert.equal(lateSentinel.released, true)
    })
  })

  describe('4. start() 异步竞态守卫（opToken）', () => {
    it('start() 等待麦克风授权期间调用 cancel()，迟到的 MediaStream tracks 立即被 stop 且保持 idle', async () => {
      let resolveStream
      const lateStream = createFakeStream()
      env.setGetUserMedia(
        () =>
          new Promise((resolve) => {
            resolveStream = () => resolve(lateStream)
          }),
      )

      const engine = new ClassroomRecorderEngine()
      const startPromise = engine.start()
      await flushAsyncWork(2)
      assert.equal(engine.getSnapshot().state, 'requesting')

      await engine.cancel()
      assert.equal(engine.getSnapshot().state, 'idle')

      resolveStream()
      await startPromise
      await flushAsyncWork()

      assert.equal(lateStream.track.stopCalls, 1)
      assert.equal(lateStream.track.readyState, 'ended')
      assert.equal(env.mediaRecorderInstances.length, 0)
      assert.equal(env.getActiveWebLocks(), 0)
      assert.equal(engine.getSnapshot().state, 'idle')
    })

    it('start() 等待授权期间 cancel() 后再发生权限拒绝，不覆盖 idle 为 error', async () => {
      let rejectStream
      env.setGetUserMedia(
        () =>
          new Promise((_resolve, reject) => {
            rejectStream = () => {
              const err = new Error('Permission denied')
              err.name = 'NotAllowedError'
              reject(err)
            }
          }),
      )

      const engine = new ClassroomRecorderEngine()
      const startPromise = engine.start()
      await flushAsyncWork(2)

      await engine.cancel()
      rejectStream()
      await startPromise

      assert.equal(engine.getSnapshot().state, 'idle')
      assert.equal(engine.getSnapshot().error, null)
      assert.equal(env.getActiveWebLocks(), 0)
    })

    it('start() 在拿到 stream 后等待 createSession 期间调用 cancel()，不启动录制且清理全部资源', async () => {
      const stream = createFakeStream()
      env.setGetUserMedia(async () => stream)

      let releaseCreateTx
      const origOpen = fakeIdb.open.bind(fakeIdb)
      let intercepted = false
      fakeIdb.open = () => {
        const req = origOpen()
        const origOnSuccess = () => {
          const db = req.result
          const origTx = db.transaction.bind(db)
          db.transaction = (...args) => {
            const tx = origTx(...args)
            if (!intercepted) {
              intercepted = true
              const originalComplete = tx.oncomplete
              // 拦截首次 sessions 写入事务完成，手动延后到 cancel() 之后
              Object.defineProperty(tx, 'oncomplete', {
                configurable: true,
                get() {
                  return null
                },
                set(fn) {
                  releaseCreateTx = () => fn?.()
                },
              })
              if (originalComplete) {
                releaseCreateTx = () => originalComplete()
              }
            }
            return tx
          }
        }
        queueMicrotask(origOnSuccess)
        return req
      }

      // 重新打开 DB 以应用事务拦截
      fakeIdb.closeAll()
      try {
        const engine = new ClassroomRecorderEngine()
        const startPromise = engine.start()
        await flushAsyncWork(3)

        assert.equal(typeof releaseCreateTx, 'function')
        const cancelPromise = engine.cancel()
        releaseCreateTx()
        await Promise.all([startPromise, cancelPromise])
        await flushAsyncWork()

        assert.equal(engine.getSnapshot().state, 'idle')
        assert.equal(stream.track.stopCalls, 1)
        assert.equal(env.audioContextInstances[0]?.closeCalls, 1)
        assert.equal(env.mediaRecorderInstances[0]?.startCalls ?? 0, 0)
        assert.equal(env.getActiveWebLocks(), 0)
      } finally {
        fakeIdb.open = origOpen
        fakeIdb.closeAll()
      }
    })
  })

  describe('5. stop / cancel / dispose 资源零泄漏', () => {
    it('stop() 后释放全部轨道、音频节点、定时器、事件监听、锁与 recorder 回调', async () => {
      const stream = createFakeStream()
      env.setGetUserMedia(async () => stream)

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      const recorder = env.mediaRecorderInstances[0]
      const ctx = env.audioContextInstances[0]
      const sentinel = env.wakeLockSentinels[0]
      assert.equal(env.activeIntervals.size, 3)
      assert.equal(env.getDocumentListenerCount('visibilitychange'), 1)
      assert.equal(env.getWindowListenerCount('pagehide'), 1)
      assert.equal(env.getActiveWebLocks(), 1)

      await engine.stop()

      assert.equal(stream.track.stopCalls, 1)
      assert.equal(ctx.sources[0].disconnectCalls, 1)
      assert.equal(ctx.analysers[0].disconnectCalls, 1)
      assert.equal(ctx.closeCalls, 1)
      assert.equal(sentinel.releaseCalls, 1)
      assert.equal(env.activeIntervals.size, 0)
      assert.equal(env.getDocumentListenerCount('visibilitychange'), 0)
      assert.equal(env.getWindowListenerCount('pagehide'), 0)
      assert.equal(env.getActiveWebLocks(), 0)
      assert.equal(recorder.ondataavailable, null)
      assert.equal(recorder.onerror, null)
      assert.equal(recorder.onstop, null)
    })

    it('cancel() 后释放全部资源、清空 IndexedDB 会话并回到 idle', async () => {
      const stream = createFakeStream()
      env.setGetUserMedia(async () => stream)

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      const sessionId = engine.getSnapshot().session?.id
      assert.ok(sessionId)
      const recorder = env.mediaRecorderInstances[0]
      const ctx = env.audioContextInstances[0]
      const sentinel = env.wakeLockSentinels[0]

      await engine.cancel()

      assert.equal(engine.getSnapshot().state, 'idle')
      assert.equal(await getSession(sessionId), null)
      assert.equal(stream.track.stopCalls, 1)
      assert.equal(ctx.sources[0].disconnectCalls, 1)
      assert.equal(ctx.analysers[0].disconnectCalls, 1)
      assert.equal(ctx.closeCalls, 1)
      assert.equal(sentinel.releaseCalls, 1)
      assert.equal(env.activeIntervals.size, 0)
      assert.equal(env.getDocumentListenerCount('visibilitychange'), 0)
      assert.equal(env.getWindowListenerCount('pagehide'), 0)
      assert.equal(env.getActiveWebLocks(), 0)
      assert.equal(recorder.ondataavailable, null)
      assert.equal(recorder.onerror, null)
      assert.equal(recorder.onstop, null)
    })

    it('dispose() 后立刻释放全部资源与回调且不再向旧订阅者推送', async () => {
      const stream = createFakeStream()
      env.setGetUserMedia(async () => stream)

      const engine = new ClassroomRecorderEngine()
      let emitCount = 0
      engine.subscribe(() => {
        emitCount += 1
      })
      await engine.start()
      await flushAsyncWork()

      const recorder = env.mediaRecorderInstances[0]
      const ctx = env.audioContextInstances[0]
      const sentinel = env.wakeLockSentinels[0]
      const emitsBeforeDispose = emitCount

      engine.dispose()

      assert.equal(stream.track.stopCalls, 1)
      assert.equal(ctx.sources[0].disconnectCalls, 1)
      assert.equal(ctx.analysers[0].disconnectCalls, 1)
      assert.equal(ctx.closeCalls, 1)
      assert.equal(sentinel.releaseCalls, 1)
      assert.equal(env.activeIntervals.size, 0)
      assert.equal(env.getDocumentListenerCount('visibilitychange'), 0)
      assert.equal(env.getWindowListenerCount('pagehide'), 0)
      assert.equal(recorder.ondataavailable, null)
      assert.equal(recorder.onerror, null)
      assert.equal(recorder.onstop, null)

      await flushAsyncWork(1)
      assert.equal(env.getActiveWebLocks(), 0)

      engine.resumeAudioContextIfNeeded()
      assert.equal(emitCount, emitsBeforeDispose)
    })
  })

  describe('6. 弱网 / Render 冷启动（502/503/504）有界指数退避重试', () => {
    it('默认指数退避公式符合 800ms → 1600ms → 3200ms 且封顶 6000ms', () => {
      assert.equal(computeRetryDelayMs(1), 800)
      assert.equal(computeRetryDelayMs(2), 1600)
      assert.equal(computeRetryDelayMs(3), 3200)
      assert.equal(computeRetryDelayMs(4), 6000)
      assert.equal(computeRetryDelayMs(10), 6000)
      assert.equal(isRetryableUploadError(new TypeError('Failed to fetch')), true)
    })

    it('init / part / complete 遇到 502/503/504 与网络错误时有界指数退避最多重试 3 次成功', async () => {
      const initStatuses = [502, 503, 504, 200]
      const partOutcomes = ['http:503', 'onerror', 'ontimeout', 'ok']
      const completeOutcomes = ['network', 'http:504', 'http:502', 'ok']

      let initAttempts = 0
      let partAttempts = 0
      let completeAttempts = 0

      setGlobal('fetch', async (url) => {
        const strUrl = String(url)
        if (strUrl.endsWith('/api/upload/chunk/init')) {
          const status = initStatuses[initAttempts]
          initAttempts += 1
          return {
            ok: status >= 200 && status < 300,
            status,
            async json() {
              if (status !== 200) return { detail: `cold start ${status}` }
              return {
                upload_id: 'u-retry-1',
                chunk_size: 1024,
                total_chunks: 1,
                filename: 'lecture.webm',
                size: 128,
                kind: 'audio',
              }
            },
          }
        }

        if (strUrl.endsWith('/api/upload/chunk/u-retry-1/complete')) {
          const outcome = completeOutcomes[completeAttempts]
          completeAttempts += 1
          if (outcome === 'network') {
            throw new TypeError('network disconnected')
          }
          const status = outcome === 'ok' ? 200 : Number(outcome.split(':')[1])
          return {
            ok: status === 200,
            status,
            async json() {
              return status === 200 ? { ok: true } : { detail: `err ${status}` }
            },
          }
        }

        throw new Error(`未预期的 fetch 请求: ${strUrl}`)
      })

      setGlobal(
        'XMLHttpRequest',
        class FakeXHR {
          constructor() {
            this.upload = {}
            this.status = 0
            this.responseText = ''
          }
          open() {}
          send() {
            const outcome = partOutcomes[partAttempts]
            partAttempts += 1
            queueMicrotask(() => {
              if (outcome === 'onerror') {
                this.onerror?.()
              } else if (outcome === 'ontimeout') {
                this.ontimeout?.()
              } else if (outcome.startsWith('http:')) {
                this.status = Number(outcome.split(':')[1])
                this.responseText = JSON.stringify({ detail: 'bad gateway' })
                this.onload?.()
              } else {
                this.status = 200
                this.responseText = JSON.stringify({ ok: true })
                this.onload?.()
              }
            })
          }
        },
      )

      const recordedDelays = []
      const origSetTimeout = globalThis.setTimeout
      setGlobal('setTimeout', (fn, ms, ...args) => {
        recordedDelays.push(ms)
        return origSetTimeout(fn, 1, ...args)
      })

      try {
        const file = new File([new Uint8Array(128)], 'lecture.webm', {
          type: 'audio/webm',
        })
        const results = await uploadFilesInChunks([file], {
          baseRetryDelayMs: 5,
          maxRetryDelayMs: 15,
        })

        assert.equal(initAttempts, 4)
        assert.equal(partAttempts, 4)
        assert.equal(completeAttempts, 4)
        assert.deepEqual(recordedDelays, [5, 10, 15, 5, 10, 15, 5, 10, 15])
        assert.deepEqual(results, [
          { uploadId: 'u-retry-1', filename: 'lecture.webm', size: 128 },
        ])
      } finally {
        setGlobal('setTimeout', origSetTimeout)
      }
    })

    it('连续 4 次失败后抛出错误且不调用 complete（保留本地续传机会）', async () => {
      let partAttempts = 0
      let completeCalls = 0

      setGlobal('fetch', async (url) => {
        const strUrl = String(url)
        if (strUrl.endsWith('/api/upload/chunk/init')) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                upload_id: 'u-fail-4',
                chunk_size: 1024,
                total_chunks: 1,
                filename: 'lecture.webm',
                size: 64,
                kind: 'audio',
              }
            },
          }
        }
        if (strUrl.includes('/complete')) {
          completeCalls += 1
        }
        return { ok: true, status: 200, async json() { return {} } }
      })

      setGlobal(
        'XMLHttpRequest',
        class FakeXHR {
          constructor() {
            this.upload = {}
            this.status = 502
            this.responseText = JSON.stringify({ detail: 'Render waking up' })
          }
          open() {}
          send() {
            partAttempts += 1
            queueMicrotask(() => this.onload?.())
          }
        },
      )

      const file = new File([new Uint8Array(64)], 'lecture.webm', {
        type: 'audio/webm',
      })
      await assert.rejects(
        () =>
          uploadFilesInChunks([file], {
            baseRetryDelayMs: 1,
            maxRetryDelayMs: 4,
          }),
        /Render waking up/,
      )
      assert.equal(partAttempts, 4)
      assert.equal(completeCalls, 0)
    })

    it('遇到 413 / 400 / 401 / 403 / 404 或主动取消 onabort 立即失败不重试', async () => {
      for (const mode of [
        'http:413',
        'http:400',
        'http:401',
        'http:403',
        'http:404',
        'onabort',
      ]) {
        let partAttempts = 0
        setGlobal('fetch', async () => ({
          ok: true,
          status: 200,
          async json() {
            return {
              upload_id: `u-${mode}`,
              chunk_size: 1024,
              total_chunks: 1,
              filename: 'lecture.webm',
              size: 32,
              kind: 'audio',
            }
          },
        }))

        setGlobal(
          'XMLHttpRequest',
          class FakeXHR {
            constructor() {
              this.upload = {}
              this.status = 0
              this.responseText = ''
            }
            open() {}
            send() {
              partAttempts += 1
              queueMicrotask(() => {
                if (mode === 'onabort') {
                  this.onabort?.()
                } else {
                  this.status = Number(mode.split(':')[1])
                  this.responseText = JSON.stringify({ detail: `fatal ${this.status}` })
                  this.onload?.()
                }
              })
            }
          },
        )

        const file = new File([new Uint8Array(32)], 'lecture.webm', {
          type: 'audio/webm',
        })
        await assert.rejects(() =>
          uploadFilesInChunks([file], {
            baseRetryDelayMs: 1,
            maxRetryDelayMs: 4,
          }),
        )
        assert.equal(partAttempts, 1, `模式 ${mode} 不应重试`)
      }
    })

    it('uploadApiJson（用于 /api/upload/finalize）遇到 503 保持单次请求不自动重放', async () => {
      let calls = 0
      setGlobal('fetch', async () => {
        calls += 1
        return {
          ok: false,
          status: 503,
          async json() {
            return { detail: 'service unavailable' }
          },
        }
      })

      await assert.rejects(
        () => uploadApiJson('/api/upload/finalize', { audio_upload_id: 'u-1' }),
        /service unavailable/,
      )
      assert.equal(calls, 1)
    })

    it('遇到 408 / 429 瞬态状态码自动重试成功', async () => {
      const partStatuses = [408, 429, 200]
      let partAttempts = 0

      setGlobal('fetch', async (url) => {
        const strUrl = String(url)
        if (strUrl.endsWith('/api/upload/chunk/init')) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                upload_id: 'u-408-429',
                chunk_size: 1024,
                total_chunks: 1,
                filename: 'lecture.webm',
                size: 48,
                kind: 'audio',
              }
            },
          }
        }
        return { ok: true, status: 200, async json() { return { ok: true } } }
      })

      setGlobal(
        'XMLHttpRequest',
        class FakeXHR {
          constructor() {
            this.upload = {}
            this.status = 0
            this.responseText = ''
          }
          open() {}
          send() {
            const status = partStatuses[partAttempts]
            partAttempts += 1
            queueMicrotask(() => {
              this.status = status
              this.responseText = JSON.stringify(
                status === 200 ? { ok: true } : { detail: `status ${status}` },
              )
              this.onload?.()
            })
          }
        },
      )

      const file = new File([new Uint8Array(48)], 'lecture.webm', {
        type: 'audio/webm',
      })
      const result = await uploadFilesInChunks([file], {
        baseRetryDelayMs: 1,
        maxRetryDelayMs: 4,
      })

      assert.equal(partAttempts, 3)
      assert.equal(result.length, 1)
      assert.equal(result[0].uploadId, 'u-408-429')
    })
  })

  describe('7. 短切后台存活判定与 OLED 黑屏防误触状态机', () => {
    it('短切后台返回前台时流仍 live 且 MediaRecorder=recording 不误报中断，继续落盘并恢复 WakeLock/AudioContext', async () => {
      const stream = createFakeStream()
      env.setGetUserMedia(async () => stream)

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      const recorder = env.mediaRecorderInstances[0]
      const ctx = env.audioContextInstances[0]
      await env.wakeLockSentinels[0].release()
      ctx.state = 'suspended'
      const resumeBefore = ctx.resumeCalls

      assert.equal(typeof classroomRecorder.evaluateForegroundStreamHealth, 'function')
      assert.equal(
        classroomRecorder.evaluateForegroundStreamHealth(
          recorder,
          stream.getAudioTracks(),
          'recording',
        ),
        'live',
      )

      env.emitVisibility('hidden')
      await flushAsyncWork()
      env.emitVisibility('visible')
      await flushAsyncWork()

      const snap = engine.getSnapshot()
      assert.equal(snap.state, 'recording')
      assert.equal(snap.warning, null)
      assert.equal(snap.wakeLockState, 'active')
      assert.equal(env.wakeLockSentinels.length, 2)
      assert.equal(ctx.resumeCalls, resumeBefore + 1)
      assert.equal(ctx.state, 'running')

      // 验证切回后持续写入分片不受影响
      recorder.emitData(new Blob([new Uint8Array(64)], { type: 'audio/webm' }))
      await flushAsyncWork()
      assert.equal(engine.getSnapshot().bytes, 64)

      engine.dispose()
    })

    it('短切后台轨道临时 muted 但在宽限期内恢复 unmute 时不误报中断', async () => {
      const stream = createFakeStream()
      env.setGetUserMedia(async () => stream)

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      assert.equal(typeof classroomRecorder.TRACK_MUTED_TIMEOUT_MS, 'number')

      // 切后台期间系统短时静音音轨，不应提前中断
      env.emitVisibility('hidden')
      stream.track.setMuted(true)
      await new Promise((resolve) => setTimeout(resolve, 35))
      assert.equal(engine.getSnapshot().state, 'recording')

      // 切回前台时仍为 muted，进入宽限期但尚未误判中断
      env.emitVisibility('visible')
      assert.equal(engine.getSnapshot().state, 'recording')
      assert.ok(
        env.recordedTimeoutDelays.includes(classroomRecorder.TRACK_MUTED_TIMEOUT_MS),
      )

      // 宽限期内系统归还麦克风并触发 onunmute，无缝继续录制
      stream.track.setMuted(false)
      await new Promise((resolve) => setTimeout(resolve, 35))
      assert.equal(engine.getSnapshot().state, 'recording')
      assert.equal(engine.getSnapshot().warning, null)

      engine.dispose()
    })

    it('切回前台轨道持续 muted 超时后准确进入 interrupted 态并提示续录', async () => {
      const stream = createFakeStream()
      env.setGetUserMedia(async () => stream)

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      assert.equal(typeof classroomRecorder.TRACK_MUTED_TIMEOUT_MS, 'number')

      env.emitVisibility('hidden')
      stream.track.setMuted(true)
      env.emitVisibility('visible')

      // 等待假定时器（被压到 <=20ms）触发 muted 超时回调
      await new Promise((resolve) => setTimeout(resolve, 40))
      await flushAsyncWork()

      const snap = engine.getSnapshot()
      assert.equal(snap.state, 'interrupted')
      assert.equal(snap.warning?.code, 'interrupted')
      assert.equal(stream.track.onmute, null)
      assert.equal(stream.track.onunmute, null)

      engine.dispose()
    })

    it('轨道真实 ended 或 MediaRecorder 停止时切回前台准确切入 interrupted 态', async () => {
      // 场景 A：轨道在后台已 ended
      const streamA = createFakeStream()
      env.setGetUserMedia(async () => streamA)
      const engineA = new ClassroomRecorderEngine()
      await engineA.start()
      await flushAsyncWork()

      env.emitVisibility('hidden')
      streamA.track.readyState = 'ended'
      env.emitVisibility('visible')
      await flushAsyncWork()

      assert.equal(engineA.getSnapshot().state, 'interrupted')
      assert.equal(engineA.getSnapshot().warning?.code, 'interrupted')
      engineA.dispose()
      await flushAsyncWork()

      // 场景 B：MediaRecorder 在后台变成 inactive
      const streamB = createFakeStream()
      env.setGetUserMedia(async () => streamB)
      const engineB = new ClassroomRecorderEngine()
      await engineB.start()
      await flushAsyncWork()

      const recorderB = env.mediaRecorderInstances.at(-1)
      env.emitVisibility('hidden')
      recorderB.state = 'inactive'
      env.emitVisibility('visible')
      await flushAsyncWork()

      assert.equal(engineB.getSnapshot().state, 'interrupted')
      assert.equal(engineB.getSnapshot().warning?.code, 'interrupted')
      engineB.dispose()
    })

    it('黑屏长按解锁阈值：短按不解锁自动复位，长按满 1.2s 解锁，大幅滑移取消', async () => {
      const blackout = await import('./blackoutLogic.ts')
      assert.equal(blackout.BLACKOUT_UNLOCK_HOLD_MS, 1200)

      let unlockCount = 0
      const ctrl = blackout.createHoldUnlockController({
        onUnlock: () => {
          unlockCount += 1
        },
      })

      // 短按 300ms / 1199ms 松手不解锁且进度复位
      ctrl.start(1, 100, 200, 1000)
      assert.equal(ctrl.tick(1300).unlocked, false)
      assert.equal(ctrl.tick(2199).unlocked, false)
      assert.equal(unlockCount, 0)
      const cancelled = ctrl.cancel(1)
      assert.equal(cancelled.holding, false)
      assert.equal(cancelled.progress, 0)

      // 口袋摩擦/大幅拖动超过漂移阈值自动复位
      ctrl.start(2, 100, 200, 3000)
      ctrl.move(2, 100 + blackout.BLACKOUT_MAX_DRIFT_PX + 5, 200)
      assert.equal(ctrl.tick(4500).unlocked, false)
      assert.equal(unlockCount, 0)

      // 持续稳定长按满 1200ms 准确解锁且仅触发一次
      ctrl.start(3, 100, 200, 5000)
      ctrl.move(3, 108, 205)
      const mid = ctrl.tick(5600)
      assert.equal(mid.holding, true)
      assert.equal(mid.progress, 0.5)
      assert.equal(mid.unlocked, false)

      const done = ctrl.tick(6200)
      assert.equal(done.unlocked, true)
      assert.equal(done.progress, 1)
      assert.equal(unlockCount, 1)

      // 重复 tick 不二次触发
      ctrl.tick(6500)
      assert.equal(unlockCount, 1)
    })

    it('异常态/非录制态自动退出黑屏罩，且 OLED 防烧屏位移严格保持在 2–6px', async () => {
      const blackout = await import('./blackoutLogic.ts')

      assert.equal(blackout.shouldAutoExitBlackout('recording', false), false)
      assert.equal(blackout.shouldAutoExitBlackout('recording', true), true)
      assert.equal(blackout.shouldAutoExitBlackout('interrupted', false), true)
      assert.equal(blackout.shouldAutoExitBlackout('error', false), true)
      assert.equal(blackout.shouldAutoExitBlackout('paused', false), true)
      assert.equal(blackout.shouldAutoExitBlackout('stopping', false), true)
      assert.equal(blackout.shouldAutoExitBlackout('stopped', false), true)
      assert.equal(blackout.shouldAutoExitBlackout('idle', false), true)

      let prev = { x: 0, y: 0 }
      for (let i = 0; i < 30; i += 1) {
        const next = blackout.computeBurnInOffset(Math.random, prev)
        assert.ok(Math.abs(next.x) >= 2 && Math.abs(next.x) <= 6)
        assert.ok(Math.abs(next.y) >= 2 && Math.abs(next.y) <= 6)
        assert.ok(next.x !== prev.x || next.y !== prev.y)
        prev = next
      }
    })
  })

  describe('8. Android 原生保活录音桥接与零丢录闭环', () => {
    function createMockNativePlugin(options = {}) {
      const files = new Map()
      const calls = {
        isAvailable: 0,
        startRecording: 0,
        pauseRecording: 0,
        resumeRecording: 0,
        getStatus: 0,
        stopRecording: 0,
        readRecordingChunk: [],
        discardRecording: [],
        getPendingRecordings: 0,
      }

      let active = null
      let seq = 0

      if (options.initialPending) {
        for (const item of options.initialPending) {
          files.set(item.sessionId, {
            sessionId: item.sessionId,
            fileName: item.fileName,
            mimeType: item.mimeType ?? 'audio/mp4',
            durationMs: item.durationMs ?? 12000,
            createdAt: item.createdAt ?? Date.now() - 60000,
            updatedAt: item.updatedAt ?? Date.now() - 30000,
            bytes: item.bytes,
          })
        }
      }

      const plugin = {
        async isAvailable() {
          calls.isAvailable += 1
          return {
            available: options.available ?? true,
            platform: 'android',
            apiLevel: options.apiLevel ?? 35,
            recordingActive: Boolean(active),
          }
        },
        async startRecording(req) {
          calls.startRecording += 1
          if (typeof options.onStart === 'function') {
            return await options.onStart(req)
          }
          seq += 1
          const sessionId = req?.sessionId || `native-test-${seq}`
          const createdAt = Date.now()
          const fileName = `课堂直录-native-${seq}.m4a`
          const payload =
            options.payload instanceof Uint8Array
              ? options.payload
              : new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
          active = {
            sessionId,
            fileName,
            mimeType: 'audio/mp4',
            state: 'recording',
            elapsedMs: 1200,
            bytesWritten: Math.min(payload.byteLength, 4096),
            level: 0.62,
            createdAt,
            payload,
          }
          return {
            sessionId,
            fileName,
            mimeType: 'audio/mp4',
            createdAt,
          }
        },
        async pauseRecording() {
          calls.pauseRecording += 1
          if (active) {
            active.state = 'paused'
            active.elapsedMs += 3000
          }
          return {
            state: 'paused',
            elapsedMs: active?.elapsedMs ?? 0,
            bytesWritten: active?.bytesWritten ?? 0,
          }
        },
        async resumeRecording() {
          calls.resumeRecording += 1
          if (active) {
            active.state = 'recording'
            active.elapsedMs += 2000
            active.bytesWritten = active.payload.byteLength
          }
          return {
            state: 'recording',
            elapsedMs: active?.elapsedMs ?? 0,
            bytesWritten: active?.bytesWritten ?? 0,
          }
        },
        async getStatus() {
          calls.getStatus += 1
          if (typeof options.onGetStatus === 'function') {
            return await options.onGetStatus(active)
          }
          if (!active) {
            return {
              state: 'idle',
              sessionId: null,
              elapsedMs: 0,
              bytesWritten: 0,
              level: 0,
            }
          }
          return {
            state: active.state,
            sessionId: active.sessionId,
            elapsedMs: active.elapsedMs,
            bytesWritten: active.bytesWritten,
            level: active.state === 'recording' ? active.level : 0,
          }
        },
        async stopRecording() {
          calls.stopRecording += 1
          if (!active) {
            throw new Error('No active native recording')
          }
          const finished = {
            sessionId: active.sessionId,
            fileName: active.fileName,
            mimeType: active.mimeType,
            sizeBytes: active.payload.byteLength,
            durationMs: Math.max(active.elapsedMs, 5200),
            createdAt: active.createdAt,
            updatedAt: Date.now(),
            bytes: active.payload,
          }
          files.set(finished.sessionId, finished)
          active = null
          return {
            sessionId: finished.sessionId,
            fileName: finished.fileName,
            mimeType: finished.mimeType,
            sizeBytes: finished.sizeBytes,
            durationMs: finished.durationMs,
            createdAt: finished.createdAt,
          }
        },
        async readRecordingChunk({ sessionId, offset, length }) {
          calls.readRecordingChunk.push({ sessionId, offset, length })
          if (typeof options.onReadChunk === 'function') {
            return await options.onReadChunk({ sessionId, offset, length })
          }
          const entry = files.get(sessionId)
          if (!entry) {
            throw new Error('原生录音文件不存在')
          }
          const totalBytes = entry.bytes.byteLength
          if (offset >= totalBytes) {
            return {
              sessionId,
              offset,
              bytesRead: 0,
              totalBytes,
              eof: true,
              data: '',
            }
          }
          const end = Math.min(totalBytes, offset + length)
          const slice = entry.bytes.subarray(offset, end)
          return {
            sessionId,
            offset,
            bytesRead: slice.byteLength,
            totalBytes,
            eof: end >= totalBytes,
            data: Buffer.from(slice).toString('base64'),
          }
        },
        async discardRecording({ sessionId }) {
          calls.discardRecording.push(sessionId)
          const existed = files.delete(sessionId)
          if (active?.sessionId === sessionId) {
            active = null
          }
          return { deleted: existed }
        },
        async getPendingRecordings() {
          calls.getPendingRecordings += 1
          const recordings = Array.from(files.values()).map((item) => ({
            sessionId: item.sessionId,
            fileName: item.fileName,
            mimeType: item.mimeType,
            sizeBytes: item.bytes.byteLength,
            durationMs: item.durationMs,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          }))
          return { recordings }
        },
      }

      return { plugin, calls, files }
    }

    it('Web 环境下探测返回不可用且零报错，继续走标准 Web 录音路径', async () => {
      installEnv()
      delete globalThis.window.Capacitor

      let gumCalls = 0
      env.setGetUserMedia(async () => {
        gumCalls += 1
        return createFakeStream()
      })

      const bridge = await import('./nativeRecorderBridge.ts')
      assert.equal(bridge.isNativeRecorderPresent(), false)
      const probe = await bridge.probeNativeRecorder()
      assert.deepEqual(probe, { available: false, platform: 'web', apiLevel: 0 })
      assert.deepEqual(await bridge.listPendingNativeRecordings(), [])
      assert.equal(await bridge.discardNativeRecording('non-existent'), false)

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      const snap = engine.getSnapshot()
      assert.equal(snap.state, 'recording')
      assert.equal(snap.nativeKeepAlive, false)
      assert.equal(snap.nativeLevel, null)
      assert.equal(gumCalls, 1)
      assert.equal(env.mediaRecorderInstances.length, 1)

      await engine.cancel()
      engine.dispose()
    })

    it('原生环境下 start → getStatus → pause → resume → 切后台不断录 → stop → 多分块组装 File → 上传完成后清理完整闭环', async () => {
      installEnv()
      let gumCalls = 0
      env.setGetUserMedia(async () => {
        gumCalls += 1
        return createFakeStream()
      })
      // 构造 1.25 MB 合成字节流，确保触发 >= 3 次 512KB 分块读取（防 OOM）
      const payloadSize = 512 * 1024 * 2 + 262144
      const payload = new Uint8Array(payloadSize)
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] = (i * 31 + 7) & 0xff
      }

      const mock = createMockNativePlugin({ payload })
      globalThis.window.Capacitor = {
        Plugins: {
          ClassroomNativeRecorder: mock.plugin,
        },
      }

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      // 确认走原生前台服务，绝不争抢 WebView getUserMedia
      assert.equal(gumCalls, 0)
      assert.equal(env.mediaRecorderInstances.length, 0)
      assert.equal(mock.calls.startRecording, 1)
      const snap = engine.getSnapshot()
      assert.equal(snap.state, 'recording')
      assert.equal(snap.nativeKeepAlive, true)
      assert.ok(snap.nativeLevel !== null && snap.nativeLevel > 0.5)

      // 模拟锁屏/切微信后返回前台：不误报 interrupted，并主动同步原生状态
      const statusCallsBefore = mock.calls.getStatus
      env.emitVisibility('hidden')
      env.emitVisibility('visible')
      await flushAsyncWork()
      assert.equal(engine.getSnapshot().state, 'recording')
      assert.ok(mock.calls.getStatus > statusCallsBefore)

      // 暂停 -> 继续
      engine.pause()
      await flushAsyncWork()
      assert.equal(mock.calls.pauseRecording, 1)
      assert.equal(engine.getSnapshot().state, 'paused')
      assert.equal(engine.getSnapshot().nativeLevel, 0)

      await engine.resume()
      await flushAsyncWork()
      assert.equal(mock.calls.resumeRecording, 1)
      assert.equal(engine.getSnapshot().state, 'recording')

      // 停止录制：返回 native session，且上传成功前绝不调用 discardRecording
      const finalSession = await engine.stop()
      assert.ok(finalSession)
      assert.equal(finalSession.source, 'native')
      assert.equal(finalSession.ext, 'm4a')
      assert.equal(finalSession.bytes, payloadSize)
      assert.equal(mock.calls.stopRecording, 1)
      assert.equal(mock.calls.discardRecording.length, 0)

      // 分块组装 File 并逐字节校验完整性
      const files = await recordingStore.buildSegmentFiles(finalSession)
      assert.equal(files.length, 1)
      assert.equal(mock.calls.readRecordingChunk.length, 3)
      assert.equal(files[0].size, payloadSize)
      assert.equal(files[0].type, 'audio/mp4')
      assert.ok(files[0].name.endsWith('.m4a'))
      const assembledBytes = new Uint8Array(await files[0].arrayBuffer())
      assert.equal(assembledBytes[0], payload[0])
      assert.equal(assembledBytes[512 * 1024], payload[512 * 1024])
      assert.equal(assembledBytes[payloadSize - 1], payload[payloadSize - 1])

      // 接入现有 /api/upload/chunk/* 分片上传链路（uploadFilesInChunks 通过 XHR 上传 part）
      let partRequests = 0
      class FakeUploadXHR {
        constructor() {
          this.upload = {}
          this.status = 0
          this.responseText = ''
        }
        open(method, url) {
          this.method = method
          this.url = String(url)
        }
        setRequestHeader() {}
        send() {
          partRequests += 1
          queueMicrotask(() => {
            this.status = 200
            this.responseText = JSON.stringify({ ok: true })
            this.onload?.()
          })
        }
        abort() {}
      }
      setGlobal('XMLHttpRequest', FakeUploadXHR)
      setGlobal('fetch', async (url) => {
        const target = String(url)
        if (target.includes('/api/upload/chunk/init')) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                upload_id: 'up-native-1',
                chunk_size: 1024 * 1024,
                total_chunks: 2,
                received_chunks: [],
              }
            },
          }
        }
        if (target.includes('/api/upload/chunk/complete')) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                upload_id: 'up-native-1',
                filename: files[0].name,
                size: payloadSize,
              }
            },
          }
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return {}
          },
        }
      })

      const uploaded = await uploadFilesInChunks(files, { concurrency: 2 })
      assert.equal(uploaded.length, 1)
      assert.equal(uploaded[0].uploadId, 'up-native-1')
      assert.equal(partRequests, 2)
      // 尚未 finalize/markUploaded 前，原生磁盘文件仍然保留
      assert.equal(mock.calls.discardRecording.length, 0)

      // finalize 成功 -> markUploaded 才清理原生 .m4a 文件
      await recordingStore.markUploaded(finalSession.id, 7788)
      assert.deepEqual(mock.calls.discardRecording, [finalSession.id])
      assert.equal(mock.files.size, 0)

      engine.dispose()
      delete globalThis.window.Capacitor
    })

    it('上传失败保留原生文件，且异常退出遗留孤儿 .m4a 可通过 getPendingRecordings 找回或主动放弃清理', async () => {
      installEnv()
      const orphanBytes = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66])
      const mock = createMockNativePlugin({
        initialPending: [
          {
            sessionId: 'native-orphan-crash-1',
            fileName: '课堂直录-异常退出恢复.m4a',
            durationMs: 42000,
            bytes: orphanBytes,
          },
        ],
      })
      globalThis.window.Capacitor = {
        Plugins: {
          ClassroomNativeRecorder: mock.plugin,
        },
      }

      const store = await import('./recordingStore.ts')
      const recovered = await store.findRecoverableSession()
      assert.ok(recovered)
      assert.equal(recovered.id, 'native-orphan-crash-1')
      assert.equal(recovered.source, 'native')
      assert.equal(recovered.bytes, orphanBytes.byteLength)

      // 模拟上传失败：绝不删除原生孤儿文件，仍可继续恢复
      const failed = await store.failSessionUpload(recovered.id, '网络中断')
      assert.equal(mock.calls.discardRecording.length, 0)
      assert.equal(failed.recoverable?.id, 'native-orphan-crash-1')

      // 用户确认放弃后才清理原生文件
      await store.purgeSession(recovered.id)
      assert.deepEqual(mock.calls.discardRecording, ['native-orphan-crash-1'])
      assert.equal(await store.findRecoverableSession(), null)

      delete globalThis.window.Capacitor
    })

    it('原生拒绝权限与运行时异常清晰返回中文指引且不卡死 UI，支持立即重试', async () => {
      installEnv()
      let attempt = 0
      const mock = createMockNativePlugin({
        onStart: async () => {
          attempt += 1
          if (attempt === 1) {
            const err = new Error('SecurityException: RECORD_AUDIO permission denied')
            err.code = 'PERMISSION_DENIED'
            throw err
          }
          return {
            sessionId: 'native-retry-ok',
            fileName: '课堂直录-retry.m4a',
            mimeType: 'audio/mp4',
            createdAt: Date.now(),
          }
        },
      })
      globalThis.window.Capacitor = {
        Plugins: {
          ClassroomNativeRecorder: mock.plugin,
        },
      }

      const { ClassroomRecorderEngine } = await import('./classroomRecorder.ts')
      const engine = new ClassroomRecorderEngine()

      // 首次权限被拒：清晰中文错误、无裸 SecurityException 泄漏、可重试且不卡死
      await engine.start()
      const errSnap = engine.getSnapshot()
      assert.equal(errSnap.state, 'error')
      assert.equal(errSnap.error?.code, 'permission-denied')
      assert.equal(errSnap.error?.canRetry, true)
      assert.ok(errSnap.error?.guides && errSnap.error.guides.length > 0)
      assert.equal(/SecurityException/i.test(errSnap.error?.detail ?? ''), false)

      // 再次点击重试：锁已释放，立即正常进入原生录制态
      await engine.start()
      await flushAsyncWork()
      assert.equal(engine.getSnapshot().state, 'recording')
      assert.equal(engine.getSnapshot().nativeKeepAlive, true)

      await engine.cancel()
      engine.dispose()
      delete globalThis.window.Capacitor
    })

    it('原生启动等待授权期间调用 cancel() 时，迟到的原生会话立即被 discard 且保持 idle', async () => {
      installEnv()
      let resolveDelayedStart = null
      const mock = createMockNativePlugin({
        onStart: () =>
          new Promise((resolve) => {
            resolveDelayedStart = resolve
          }),
      })
      globalThis.window.Capacitor = {
        Plugins: {
          ClassroomNativeRecorder: mock.plugin,
        },
      }

      const { ClassroomRecorderEngine } = await import('./classroomRecorder.ts')
      const engine = new ClassroomRecorderEngine()
      const startPromise = engine.start()
      await flushAsyncWork()

      await engine.cancel()
      assert.equal(engine.getSnapshot().state, 'idle')

      resolveDelayedStart({
        sessionId: 'native-late-arrival',
        fileName: 'late.m4a',
        mimeType: 'audio/mp4',
        createdAt: Date.now(),
      })
      await startPromise
      await flushAsyncWork()

      assert.equal(engine.getSnapshot().state, 'idle')
      assert.deepEqual(mock.calls.discardRecording, ['native-late-arrival'])

      engine.dispose()
      delete globalThis.window.Capacitor
    })

    it('分块读取遇到 0 字节且未 eof 时立即报错，防止死循环与 OOM', async () => {
      installEnv()
      const mock = createMockNativePlugin({
        onReadChunk: async ({ sessionId, offset }) => ({
          sessionId,
          offset,
          bytesRead: 0,
          totalBytes: 1024,
          eof: false,
          data: '',
        }),
      })
      globalThis.window.Capacitor = {
        Plugins: {
          ClassroomNativeRecorder: mock.plugin,
        },
      }

      const bridge = await import('./nativeRecorderBridge.ts')
      await assert.rejects(
        () => bridge.assembleNativeRecordingFile({ sessionId: 'broken-native' }),
        /分片中断/,
      )
      assert.equal(mock.calls.readRecordingChunk.length, 1)

      delete globalThis.window.Capacitor
    })
  })

  describe('9. 录音中途打开系统相册/相机防误判中断保护', () => {
    it('Web 录音模式拉起相册/相机时先刷盘、启用更长宽限期 PICKER_MUTED_GRACE_MS 且返回后不误中断', async () => {
      const stream = createFakeStream()
      env.setGetUserMedia(async () => stream)

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      const recorder = env.mediaRecorderInstances[0]
      const beforeFlush = recorder.requestDataCalls

      // 打开相册/相机前调用 beginExternalPicker：立刻刷盘并阻止 picker 期间的 muted 误杀
      engine.beginExternalPicker()
      assert.ok(
        recorder.requestDataCalls > beforeFlush,
        '打开相册/相机前应先调用 requestData() 持久化已录分片',
      )

      env.emitVisibility('hidden')
      stream.track.setMuted(true)
      await new Promise((resolve) => setTimeout(resolve, 35))
      assert.equal(engine.getSnapshot().state, 'recording')

      // 返回前台且系统短暂保持 muted：必须使用更长的 PICKER_MUTED_GRACE_MS 宽限期
      env.emitVisibility('visible')
      assert.equal(engine.getSnapshot().state, 'recording')
      assert.ok(
        env.recordedTimeoutDelays.includes(classroomRecorder.PICKER_MUTED_GRACE_MS),
        '相册/相机返回前台应使用扩展宽限期 PICKER_MUTED_GRACE_MS',
      )

      // 选完照片回到网页，系统归还音频焦点并 onunmute，无缝继续录制
      stream.track.setMuted(false)
      engine.endExternalPicker()
      await new Promise((resolve) => setTimeout(resolve, 35))
      assert.equal(engine.getSnapshot().state, 'recording')
      assert.equal(engine.getSnapshot().warning, null)

      engine.dispose()
    })

    it('Android 原生保活模式打开系统相机/相册往返 hidden/visible 时零中断并同步原生状态', async () => {
      installEnv()
      let getStatusCalls = 0
      globalThis.window.Capacitor = {
        Plugins: {
          ClassroomNativeRecorder: {
            async isAvailable() {
              return { available: true, platform: 'android', apiLevel: 35, recordingActive: false }
            },
            async startRecording() {
              return {
                sessionId: 'native-picker-1',
                fileName: 'class.m4a',
                mimeType: 'audio/mp4',
                createdAt: Date.now(),
              }
            },
            async pauseRecording() {
              return { state: 'paused', elapsedMs: 12500, bytesWritten: 65536 }
            },
            async resumeRecording() {
              return { state: 'recording', elapsedMs: 12500, bytesWritten: 65536 }
            },
            async readRecordingChunk() {
              return {
                sessionId: 'native-picker-1',
                offset: 0,
                bytesRead: 0,
                totalBytes: 0,
                eof: true,
                data: '',
              }
            },
            async getStatus() {
              getStatusCalls += 1
              return {
                state: 'recording',
                sessionId: 'native-picker-1',
                elapsedMs: 12500,
                bytesWritten: 65536,
                level: 0.4,
              }
            },
            async stopRecording() {
              return {
                sessionId: 'native-picker-1',
                fileName: 'class.m4a',
                mimeType: 'audio/mp4',
                sizeBytes: 65536,
                durationMs: 12500,
                createdAt: Date.now(),
              }
            },
            async discardRecording() {
              return { deleted: true }
            },
            async getPendingRecordings() {
              return { recordings: [] }
            },
          },
        },
      }

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      assert.equal(engine.getSnapshot().state, 'recording')
      assert.equal(engine.getSnapshot().nativeKeepAlive, true)

      const statusCallsBefore = getStatusCalls
      engine.beginExternalPicker()
      env.emitVisibility('hidden')
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(engine.getSnapshot().state, 'recording')

      env.emitVisibility('visible')
      engine.endExternalPicker()
      await flushAsyncWork()

      const snap = engine.getSnapshot()
      assert.equal(snap.state, 'recording')
      assert.equal(snap.nativeKeepAlive, true)
      assert.equal(snap.warning, null)
      assert.ok(getStatusCalls > statusCallsBefore)

      engine.dispose()
      delete globalThis.window.Capacitor
    })
  })

  describe('10. 机身内置麦克风锁定与蓝牙耳机听音隔离', () => {
    it('pickPreferredBuiltInMicDeviceId 正确避开 AirPods/FreeBuds/Bluetooth Hands-Free 选出 Built-in Mic，并在无内置麦或全空 label 时返回 null', () => {
      assert.equal(
        pickPreferredBuiltInMicDeviceId([
          { kind: 'audioinput', deviceId: 'default', label: '默认 - AirPods Pro Hands-Free AG Audio' },
          { kind: 'audioinput', deviceId: 'communications', label: 'Built-in Microphone' },
          { kind: 'audioinput', deviceId: 'bt-1', label: 'HUAWEI FreeBuds Pro 3 Hands-Free' },
          { kind: 'audioinput', deviceId: 'bt-2', label: 'Sony WH-1000XM5 Bluetooth Headset' },
          { kind: 'audioinput', deviceId: 'wired-1', label: 'USB-C Headphone 耳机麦克风' },
          { kind: 'audiooutput', deviceId: 'spk-1', label: 'Built-in Speaker' },
          { kind: 'audioinput', deviceId: 'builtin-hw-1', label: 'Built-in Microphone' },
        ]),
        'builtin-hw-1',
      )

      // 同时存在 virtual default 与物理机身麦时，优先选物理 deviceId
      assert.equal(
        pickPreferredBuiltInMicDeviceId([
          { kind: 'audioinput', deviceId: 'default', label: 'Default - Microphone Array (Intel Smart Sound)' },
          { kind: 'audioinput', deviceId: 'arr-hw-2', label: 'Microphone Array (Intel Smart Sound)' },
          { kind: 'audioinput', deviceId: 'earbuds-1', label: 'Galaxy Buds2 Pro' },
        ]),
        'arr-hw-2',
      )

      // 中文内置麦与非耳机默认麦均能准确识别
      assert.equal(
        pickPreferredBuiltInMicDeviceId([
          { kind: 'audioinput', deviceId: 'bt-cn', label: '蓝牙耳机麦克风' },
          { kind: 'audioinput', deviceId: 'cn-builtin', label: '内置麦克风 (Realtek)' },
        ]),
        'cn-builtin',
      )
      assert.equal(
        pickPreferredBuiltInMicDeviceId([
          { kind: 'audioinput', deviceId: 'default', label: '默认麦克风' },
        ]),
        'default',
      )

      // 权限授予前全空 label 必须安全返回 null
      assert.equal(
        pickPreferredBuiltInMicDeviceId([
          { kind: 'audioinput', deviceId: '', label: '' },
          { kind: 'audioinput', deviceId: 'dev-1', label: '   ' },
        ]),
        null,
      )

      // 仅有蓝牙/耳机麦或非内置外接麦时返回 null
      assert.equal(
        pickPreferredBuiltInMicDeviceId([
          { kind: 'audioinput', deviceId: 'bt-a', label: 'AirPods Max' },
          { kind: 'audioinput', deviceId: 'bt-b', label: 'FreeBuds 5i Earbuds' },
          { kind: 'audioinput', deviceId: 'bt-c', label: 'Bluetooth Hands-Free' },
        ]),
        null,
      )
      assert.equal(
        pickPreferredBuiltInMicDeviceId([
          { kind: 'audioinput', deviceId: 'usb-condenser', label: 'Blue Yeti USB Studio Mic' },
        ]),
        null,
      )
      assert.equal(pickPreferredBuiltInMicDeviceId([]), null)
      assert.equal(pickPreferredBuiltInMicDeviceId(null), null)
    })

    it('Web 录音探测到内置麦时使用 ideal deviceId 且关闭 AEC/NS/AGC；遇到 OverconstrainedError 时无缝回退不中断', async () => {
      installEnv()
      delete globalThis.window.Capacitor

      env.setEnumerateDevices(async () => [
        { kind: 'audioinput', deviceId: 'bt-airpods', label: 'AirPods Pro Hands-Free' },
        { kind: 'audioinput', deviceId: 'mac-internal', label: 'MacBook Pro Internal Microphone' },
      ])

      const capturedConstraints = []
      env.setGetUserMedia(async (constraints) => {
        capturedConstraints.push(constraints)
        return createFakeStream()
      })

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      assert.equal(capturedConstraints.length, 1)
      assert.deepEqual(capturedConstraints[0].audio.deviceId, { ideal: 'mac-internal' })
      assert.equal(capturedConstraints[0].audio.echoCancellation, false)
      assert.equal(capturedConstraints[0].audio.noiseSuppression, false)
      assert.equal(capturedConstraints[0].audio.autoGainControl, false)
      assert.equal(engine.getSnapshot().micRoute, 'builtin_mic')
      assert.equal(engine.getSnapshot().micLabel, '机身麦克风')

      await engine.cancel()
      assert.equal(engine.getSnapshot().micRoute, 'default')

      // 验证 OverconstrainedError 安全回退到标准远场约束
      const fallbackConstraints = []
      env.setGetUserMedia(async (constraints) => {
        fallbackConstraints.push(constraints)
        if (constraints?.audio && typeof constraints.audio === 'object' && 'deviceId' in constraints.audio) {
          const err = new Error('Overconstrained')
          err.name = 'OverconstrainedError'
          throw err
        }
        return createFakeStream()
      })

      await engine.start()
      await flushAsyncWork()

      assert.equal(fallbackConstraints.length, 2)
      assert.deepEqual(fallbackConstraints[0].audio.deviceId, { ideal: 'mac-internal' })
      assert.equal('deviceId' in fallbackConstraints[1].audio, false)
      assert.equal(engine.getSnapshot().state, 'recording')
      assert.equal(engine.getSnapshot().micRoute, 'default')

      await engine.cancel()
      engine.dispose()
    })

    it('Web 权限前设备 label 全空时保持原始远场约束无 deviceId 且 micRoute 为 default', async () => {
      installEnv()
      delete globalThis.window.Capacitor

      env.setEnumerateDevices(async () => [
        { kind: 'audioinput', deviceId: '', label: '' },
        { kind: 'audioinput', deviceId: 'opaque-1', label: '' },
      ])

      const capturedConstraints = []
      env.setGetUserMedia(async (constraints) => {
        capturedConstraints.push(constraints)
        return createFakeStream()
      })

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      assert.equal(capturedConstraints.length, 1)
      assert.equal('deviceId' in capturedConstraints[0].audio, false)
      assert.equal(engine.getSnapshot().state, 'recording')
      assert.equal(engine.getSnapshot().micRoute, 'default')
      assert.equal(engine.getSnapshot().micLabel, '系统默认麦克风')

      await engine.cancel()
      engine.dispose()
    })

    it('Android 原生桥接透传 startRecording 与 getStatus 的 micRoute="builtin_mic" 与 micLabel 状态', async () => {
      installEnv()
      let currentRoute = 'builtin_mic'
      let currentLabel = '手机机身麦克风'

      globalThis.window.Capacitor = {
        Plugins: {
          ClassroomNativeRecorder: {
            async isAvailable() {
              return { available: true, platform: 'android', apiLevel: 35, recordingActive: false }
            },
            async startRecording() {
              return {
                sessionId: 'native-mic-lock-1',
                fileName: 'class-mic.m4a',
                mimeType: 'audio/mp4',
                createdAt: Date.now(),
                micRoute: currentRoute,
                micLabel: currentLabel,
              }
            },
            async pauseRecording() {
              return {
                state: 'paused',
                elapsedMs: 2000,
                bytesWritten: 16384,
                micRoute: currentRoute,
                micLabel: currentLabel,
              }
            },
            async resumeRecording() {
              return {
                state: 'recording',
                elapsedMs: 2000,
                bytesWritten: 16384,
                micRoute: currentRoute,
                micLabel: currentLabel,
              }
            },
            async getStatus() {
              return {
                state: 'recording',
                sessionId: 'native-mic-lock-1',
                elapsedMs: 2500,
                bytesWritten: 20480,
                level: 0.45,
                micRoute: currentRoute,
                micLabel: currentLabel,
              }
            },
            async stopRecording() {
              return {
                sessionId: 'native-mic-lock-1',
                fileName: 'class-mic.m4a',
                mimeType: 'audio/mp4',
                sizeBytes: 20480,
                durationMs: 2500,
                createdAt: Date.now(),
              }
            },
            async readRecordingChunk() {
              return {
                sessionId: 'native-mic-lock-1',
                offset: 0,
                bytesRead: 0,
                totalBytes: 0,
                eof: true,
                data: '',
              }
            },
            async discardRecording() {
              return { deleted: true }
            },
            async getPendingRecordings() {
              return { recordings: [] }
            },
          },
        },
      }

      const engine = new ClassroomRecorderEngine()
      await engine.start()
      await flushAsyncWork()

      let snap = engine.getSnapshot()
      assert.equal(snap.state, 'recording')
      assert.equal(snap.nativeKeepAlive, true)
      assert.equal(snap.micRoute, 'builtin_mic')
      assert.equal(snap.micLabel, '手机机身麦克风')

      // 模拟录制中途原生状态回报变化并通过可见性回切触发 syncNativeStatus
      currentRoute = 'default'
      currentLabel = '系统默认麦克风'
      env.emitVisibility('visible')
      await flushAsyncWork()
      snap = engine.getSnapshot()
      assert.equal(snap.micRoute, 'default')
      assert.equal(snap.micLabel, '系统默认麦克风')

      // 再次通过 AudioDeviceCallback 重新锁定机身麦后同步更新
      currentRoute = 'builtin_mic'
      currentLabel = '手机机身麦克风'
      env.emitVisibility('visible')
      await flushAsyncWork()
      snap = engine.getSnapshot()
      assert.equal(snap.micRoute, 'builtin_mic')
      assert.equal(snap.micLabel, '手机机身麦克风')

      await engine.cancel()
      snap = engine.getSnapshot()
      assert.equal(snap.micRoute, 'default')
      assert.equal(snap.micLabel, '系统默认麦克风')

      engine.dispose()
      delete globalThis.window.Capacitor
    })
  })
})

process.on('exit', () => {
  fakeIdb.closeAll()
  restoreGlobals()
})
