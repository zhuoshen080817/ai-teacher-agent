import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui'
import type { RecordingSession } from '../../lib/recorder/recordingStore'

export interface RecoveryBannerProps {
  session: RecordingSession
  busy: boolean
  onUpload(): void
  onResume(): void
  onDiscard(): void
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatRecordedDate(timestamp: number): string {
  const d = new Date(timestamp)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (hours >= 1) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`
  }
  return `${pad2(minutes)}:${pad2(seconds)}`
}

function formatMegabytes(bytes: number): string {
  if (bytes <= 0) return '0.0'
  return Math.max(0.1, bytes / (1024 * 1024)).toFixed(1)
}

export default function RecoveryBanner({
  session,
  busy,
  onUpload,
  onResume,
  onDiscard,
}: RecoveryBannerProps) {
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const handleDiscardClick = () => {
    if (busy) return
    if (!confirmingDiscard) {
      setConfirmingDiscard(true)
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
      timerRef.current = window.setTimeout(() => {
        setConfirmingDiscard(false)
        timerRef.current = null
      }, 4000)
      return
    }
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setConfirmingDiscard(false)
    onDiscard()
  }

  const primaryLabel = busy
    ? '正在上传…'
    : session.status === 'upload-failed'
      ? '继续上传'
      : '上传并生成课程'

  return (
    <section
      aria-label="未上传录音恢复"
      className="mb-4 rounded-md border border-line bg-surface-2 p-4"
    >
      <p className="text-body font-medium text-fg-1">
        有一段课堂录音尚未生成课程
      </p>
      <p className="mt-1 text-meta tabular-nums text-fg-3">
        {formatRecordedDate(session.createdAt)} ·{' '}
        {formatDuration(session.durationMs)} · {formatMegabytes(session.bytes)}{' '}
        MB · 已保存在本机
      </p>

      <div className="mt-3 grid grid-cols-2 gap-2 lg:flex lg:flex-wrap lg:items-center lg:justify-end">
        <Button
          variant="primary"
          size="md"
          disabled={busy}
          onClick={onUpload}
          className="w-full lg:w-auto"
        >
          {primaryLabel}
        </Button>
        <Button
          variant="secondary"
          size="md"
          disabled={busy}
          onClick={onResume}
          className="w-full lg:w-auto"
        >
          继续录制
        </Button>
        <Button
          variant="danger-ghost"
          size="sm"
          disabled={busy}
          onClick={handleDiscardClick}
          className="col-span-2 mt-1 w-full lg:col-span-1 lg:mt-0 lg:w-auto"
        >
          {confirmingDiscard ? '确认放弃？再点一次' : '放弃这段录音'}
        </Button>
      </div>
    </section>
  )
}
