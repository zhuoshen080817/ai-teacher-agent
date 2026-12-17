import { waitForBackendReady } from './backendWarmup'
import type { AudioExt } from './mediaSupport'
import {
  assembleNativeRecordingFile,
  discardNativeRecording,
  isNativeRecorderPresent,
  listPendingNativeRecordings,
  NATIVE_DEFAULT_MIME_TYPE,
} from './nativeRecorderBridge'

export type RecordingStatus =
  | 'recording'
  | 'paused'
  | 'stopped'
  | 'uploading'
  | 'upload-failed'
  | 'uploaded'

export interface RecordingSession {
  id: string
  createdAt: number
  updatedAt: number
  status: RecordingStatus
  mimeType: string
  ext: AudioExt
  segmentCount: number
  durationMs: number
  bytes: number
  taskId: number | null
  uploadedAt: number | null
  source?: 'web' | 'native'
  nativeSessionIds?: string[]
  fileName?: string
}

export interface RecordingChunk {
  sessionId: string
  segment: number
  index: number
  blob: Blob
  at: number
}

export interface CreateSessionInput {
  id?: string
  mimeType: string
  ext: AudioExt
  createdAt?: number
  source?: 'web' | 'native'
  nativeSessionIds?: string[]
  fileName?: string
}

export function getNativeSessionIds(
  session: Pick<RecordingSession, 'id' | 'source' | 'nativeSessionIds'>,
): string[] {
  if (session.source !== 'native') return []
  if (Array.isArray(session.nativeSessionIds) && session.nativeSessionIds.length > 0) {
    return session.nativeSessionIds.filter((item) => typeof item === 'string' && item.length > 0)
  }
  return session.id ? [session.id] : []
}

const DB_NAME = 'ai-tutor-recorder'
const DB_VERSION = 1
const SESSIONS_STORE = 'sessions'
const CHUNKS_STORE = 'chunks'

const UPLOADED_TTL_MS = 24 * 60 * 60 * 1000
const EMPTY_TTL_MS = 60 * 60 * 1000

const RECOVERABLE_STATUSES = new Set<RecordingStatus>([
  'recording',
  'paused',
  'stopped',
  'upload-failed',
  'uploading',
])

let cachedDbPromise: Promise<IDBDatabase> | null = null

function generateSessionId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function openDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise

  cachedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      cachedDbPromise = null
      reject(new Error('当前环境不支持 IndexedDB'))
      return
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(SESSIONS_STORE)) {
        db.createObjectStore(SESSIONS_STORE, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
        db.createObjectStore(CHUNKS_STORE, {
          keyPath: ['sessionId', 'segment', 'index'],
        })
      }
    }

    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        cachedDbPromise = null
      }
      db.onclose = () => {
        cachedDbPromise = null
      }
      resolve(db)
    }

    request.onerror = () => {
      cachedDbPromise = null
      reject(request.error ?? new Error('打开录音缓存数据库失败'))
    }

    request.onblocked = () => {
      cachedDbPromise = null
      reject(new Error('录音缓存数据库被其他页面占用'))
    }
  })

  return cachedDbPromise
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB 请求失败'))
  })
}

function waitForTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务已中止'))
  })
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatFileTimestamp(timestamp: number): string {
  const d = new Date(timestamp)
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
}

export async function createSession(
  meta: CreateSessionInput,
): Promise<RecordingSession> {
  const db = await openDb()
  const now = meta.createdAt ?? Date.now()
  const session: RecordingSession = {
    id: meta.id ?? generateSessionId(),
    createdAt: now,
    updatedAt: now,
    status: 'recording',
    mimeType: meta.mimeType,
    ext: meta.ext,
    segmentCount: 1,
    durationMs: 0,
    bytes: 0,
    taskId: null,
    uploadedAt: null,
    ...(meta.source ? { source: meta.source } : {}),
    ...(meta.nativeSessionIds ? { nativeSessionIds: meta.nativeSessionIds } : {}),
    ...(meta.fileName ? { fileName: meta.fileName } : {}),
  }

  const tx = db.transaction(SESSIONS_STORE, 'readwrite')
  tx.objectStore(SESSIONS_STORE).put(session)
  await waitForTransaction(tx)
  return session
}

export async function getSession(id: string): Promise<RecordingSession | null> {
  const db = await openDb()
  const tx = db.transaction(SESSIONS_STORE, 'readonly')
  const result = await requestToPromise(
    tx.objectStore(SESSIONS_STORE).get(id) as IDBRequest<
      RecordingSession | undefined
    >,
  )
  await waitForTransaction(tx)
  return result ?? null
}

export async function updateSession(
  id: string,
  patch: Partial<Omit<RecordingSession, 'id' | 'createdAt'>>,
): Promise<RecordingSession | null> {
  const db = await openDb()
  const tx = db.transaction(SESSIONS_STORE, 'readwrite')
  const store = tx.objectStore(SESSIONS_STORE)
  const existing = await requestToPromise(
    store.get(id) as IDBRequest<RecordingSession | undefined>,
  )
  if (!existing) {
    await waitForTransaction(tx)
    return null
  }

  const updated: RecordingSession = {
    ...existing,
    ...patch,
    updatedAt: patch.updatedAt ?? Date.now(),
  }
  store.put(updated)
  await waitForTransaction(tx)
  return updated
}

export async function appendChunk(
  chunk: RecordingChunk,
  durationMs?: number,
): Promise<RecordingSession | null> {
  if (!chunk.blob || chunk.blob.size <= 0) {
    return getSession(chunk.sessionId)
  }

  const db = await openDb()
  const tx = db.transaction([CHUNKS_STORE, SESSIONS_STORE], 'readwrite')
  const chunksStore = tx.objectStore(CHUNKS_STORE)
  const sessionsStore = tx.objectStore(SESSIONS_STORE)

  chunksStore.put(chunk)

  const existing = await requestToPromise(
    sessionsStore.get(chunk.sessionId) as IDBRequest<
      RecordingSession | undefined
    >,
  )

  let updated: RecordingSession | null = null
  if (existing) {
    updated = {
      ...existing,
      bytes: existing.bytes + chunk.blob.size,
      segmentCount: Math.max(existing.segmentCount, chunk.segment + 1),
      durationMs:
        typeof durationMs === 'number'
          ? Math.max(existing.durationMs, durationMs)
          : existing.durationMs,
      updatedAt: chunk.at || Date.now(),
    }
    sessionsStore.put(updated)
  }

  await waitForTransaction(tx)
  return updated
}

export async function listChunks(sessionId: string): Promise<RecordingChunk[]> {
  const db = await openDb()
  const tx = db.transaction(CHUNKS_STORE, 'readonly')
  const range = IDBKeyRange.bound(
    [sessionId, 0, 0],
    [sessionId, Infinity, Infinity],
  )
  const chunks = await requestToPromise(
    tx.objectStore(CHUNKS_STORE).getAll(range) as IDBRequest<RecordingChunk[]>,
  )
  await waitForTransaction(tx)
  return chunks
}

export async function buildSegmentFiles(
  session: RecordingSession,
): Promise<File[]> {
  if (session.source === 'native') {
    const nativeIds = getNativeSessionIds(session)
    const files: File[] = []
    const stamp = formatFileTimestamp(session.createdAt)
    for (let i = 0; i < nativeIds.length; i += 1) {
      const nativeId = nativeIds[i]
      const fileName =
        nativeIds.length === 1 && session.fileName
          ? session.fileName
          : `课堂直录-${stamp}-${i + 1}.m4a`
      const file = await assembleNativeRecordingFile({
        sessionId: nativeId,
        fileName,
        mimeType: session.mimeType || NATIVE_DEFAULT_MIME_TYPE,
        lastModified: session.updatedAt,
      })
      files.push(file)
    }
    return files
  }

  const chunks = await listChunks(session.id)
  if (!chunks.length) return []

  const grouped = new Map<number, Blob[]>()
  for (const chunk of chunks) {
    if (!chunk.blob || chunk.blob.size <= 0) continue
    const list = grouped.get(chunk.segment)
    if (list) {
      list.push(chunk.blob)
    } else {
      grouped.set(chunk.segment, [chunk.blob])
    }
  }

  const segments = Array.from(grouped.keys()).sort((a, b) => a - b)
  const stamp = formatFileTimestamp(session.createdAt)
  const baseMime = (session.mimeType.split(';')[0] || '').trim() || 'audio/webm'

  const files: File[] = []
  for (const seg of segments) {
    const blobs = grouped.get(seg)
    if (!blobs || !blobs.length) continue
    const filename = `课堂直录-${stamp}-${seg + 1}.${session.ext}`
    files.push(
      new File(blobs, filename, {
        type: baseMime,
        lastModified: session.updatedAt,
      }),
    )
  }

  return files
}

export async function findRecoverableSession(): Promise<RecordingSession | null> {
  const nativePresent = isNativeRecorderPresent()
  const pendingNative = nativePresent ? await listPendingNativeRecordings() : []
  const pendingNativeMap = new Map(
    pendingNative.map((item) => [item.sessionId, item]),
  )

  let sessions: RecordingSession[] = []
  try {
    const db = await openDb()
    const tx = db.transaction(SESSIONS_STORE, 'readonly')
    sessions = await requestToPromise(
      tx.objectStore(SESSIONS_STORE).getAll() as IDBRequest<RecordingSession[]>,
    )
    await waitForTransaction(tx)
  } catch {
    if (!nativePresent) throw new Error('当前环境不支持 IndexedDB')
  }

  const claimedNativeIds = new Set<string>()
  let latest: RecordingSession | null = null
  for (const session of sessions) {
    if (!RECOVERABLE_STATUSES.has(session.status)) continue

    if (session.source === 'native') {
      if (!nativePresent) continue
      const nativeIds = getNativeSessionIds(session).filter((nid) =>
        pendingNativeMap.has(nid),
      )
      if (!nativeIds.length) continue
      let totalBytes = 0
      let totalDuration = 0
      let latestUpdatedAt = session.updatedAt
      for (const nid of nativeIds) {
        claimedNativeIds.add(nid)
        const rec = pendingNativeMap.get(nid)
        if (rec) {
          totalBytes += rec.sizeBytes
          totalDuration += rec.durationMs
          latestUpdatedAt = Math.max(
            latestUpdatedAt,
            rec.updatedAt ?? rec.createdAt,
          )
        }
      }
      if (totalBytes <= 0) continue
      const hydrated: RecordingSession = {
        ...session,
        nativeSessionIds: nativeIds,
        bytes: Math.max(session.bytes, totalBytes),
        durationMs: Math.max(session.durationMs, totalDuration),
        updatedAt: latestUpdatedAt,
      }
      if (!latest || hydrated.updatedAt > latest.updatedAt) {
        latest = hydrated
      }
      continue
    }

    if (session.bytes <= 0) continue
    if (!latest || session.updatedAt > latest.updatedAt) {
      latest = session
    }
  }

  for (const rec of pendingNative) {
    if (claimedNativeIds.has(rec.sessionId) || rec.sizeBytes <= 0) continue
    const updatedAt = rec.updatedAt ?? rec.createdAt
    const orphan: RecordingSession = {
      id: rec.sessionId,
      createdAt: rec.createdAt,
      updatedAt,
      status: 'stopped',
      mimeType: rec.mimeType || NATIVE_DEFAULT_MIME_TYPE,
      ext: 'm4a',
      segmentCount: 1,
      durationMs: rec.durationMs,
      bytes: rec.sizeBytes,
      taskId: null,
      uploadedAt: null,
      source: 'native',
      nativeSessionIds: [rec.sessionId],
      fileName: rec.fileName,
    }
    if (!latest || orphan.updatedAt > latest.updatedAt) {
      latest = orphan
    }
  }

  if (!latest) return null

  if (latest.status === 'uploading') {
    const normalized = await updateSession(latest.id, {
      status: 'upload-failed',
      updatedAt: latest.updatedAt,
    }).catch(() => null)
    return normalized ?? { ...latest, status: 'upload-failed' }
  }

  return latest
}

export async function findSessionByTaskId(
  taskId: number,
): Promise<RecordingSession | null> {
  const db = await openDb()
  const tx = db.transaction(SESSIONS_STORE, 'readonly')
  const sessions = await requestToPromise(
    tx.objectStore(SESSIONS_STORE).getAll() as IDBRequest<RecordingSession[]>,
  )
  await waitForTransaction(tx)

  let matched: RecordingSession | null = null
  for (const session of sessions) {
    if (session.taskId !== taskId || session.bytes <= 0) continue
    if (!matched || session.updatedAt > matched.updatedAt) {
      matched = session
    }
  }
  return matched
}

export async function markUploaded(
  id: string,
  taskId: number,
): Promise<RecordingSession | null> {
  const existing = await getSession(id).catch(() => null)
  const nativeIds =
    existing?.source === 'native'
      ? getNativeSessionIds(existing)
      : !existing && isNativeRecorderPresent()
        ? [id]
        : []

  for (const nativeId of nativeIds) {
    await discardNativeRecording(nativeId)
  }

  if (!existing) return null
  return updateSession(id, {
    status: 'uploaded',
    taskId,
    uploadedAt: Date.now(),
    ...(existing.source === 'native' ? { bytes: 0 } : {}),
  })
}

export async function purgeSession(id: string): Promise<void> {
  const existing = await getSession(id).catch(() => null)
  const nativeIds =
    existing?.source === 'native'
      ? getNativeSessionIds(existing)
      : !existing && isNativeRecorderPresent()
        ? [id]
        : []

  for (const nativeId of nativeIds) {
    await discardNativeRecording(nativeId)
  }

  try {
    const db = await openDb()
    const tx = db.transaction([SESSIONS_STORE, CHUNKS_STORE], 'readwrite')
    tx.objectStore(SESSIONS_STORE).delete(id)
    const range = IDBKeyRange.bound([id, 0, 0], [id, Infinity, Infinity])
    tx.objectStore(CHUNKS_STORE).delete(range)
    await waitForTransaction(tx)
  } catch {
    if (!isNativeRecorderPresent()) throw new Error('清理本机录音缓存失败')
  }
}

export async function purgeExpired(now = Date.now()): Promise<number> {
  const db = await openDb()
  const readTx = db.transaction(SESSIONS_STORE, 'readonly')
  const sessions = await requestToPromise(
    readTx.objectStore(SESSIONS_STORE).getAll() as IDBRequest<
      RecordingSession[]
    >,
  )
  await waitForTransaction(readTx)

  const expiredIds: string[] = []
  for (const session of sessions) {
    const isExpiredUploaded =
      session.status === 'uploaded' &&
      session.uploadedAt !== null &&
      now - session.uploadedAt > UPLOADED_TTL_MS
    const isExpiredEmpty =
      session.bytes === 0 && now - session.updatedAt > EMPTY_TTL_MS

    if (isExpiredUploaded || isExpiredEmpty) {
      expiredIds.push(session.id)
    }
  }

  if (!expiredIds.length) return 0

  const writeTx = db.transaction([SESSIONS_STORE, CHUNKS_STORE], 'readwrite')
  const sessionsStore = writeTx.objectStore(SESSIONS_STORE)
  const chunksStore = writeTx.objectStore(CHUNKS_STORE)
  for (const id of expiredIds) {
    sessionsStore.delete(id)
    chunksStore.delete(IDBKeyRange.bound([id, 0, 0], [id, Infinity, Infinity]))
  }
  await waitForTransaction(writeTx)
  return expiredIds.length
}

export async function purgeAndFindRecoverable(): Promise<RecordingSession | null> {
  await purgeExpired().catch(() => 0)
  return findRecoverableSession()
}

export async function prepareSessionForUpload(
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  await waitForBackendReady(signal)
  await updateSession(id, { status: 'uploading' }).catch(() => null)
}

export async function failSessionUpload(
  id: string,
  baseMessage: string,
): Promise<{ recoverable: RecordingSession | null; message: string }> {
  let recoverable: RecordingSession | null = null
  try {
    await updateSession(id, { status: 'upload-failed' })
    recoverable = await findRecoverableSession()
  } catch {
    // 忽略 IDB 恢复列表刷新异常
  }
  const suffix = baseMessage.includes('继续上传')
    ? ''
    : '。录音仍保存在本机，可在上方横幅点「继续上传」'
  return { recoverable, message: `${baseMessage}${suffix}` }
}

export async function buildUploadFilesOrPurge(
  session: RecordingSession,
): Promise<File[] | null> {
  const files = await buildSegmentFiles(session)
  if (!files.length) {
    await purgeSession(session.id).catch(() => {})
    return null
  }
  return files
}
