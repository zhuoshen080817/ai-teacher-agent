import MarkdownView from '../../components/MarkdownView'
import type { CopyState } from '../types'

export interface NotesDrawerProps {
  open?: boolean
  onClose?: () => void
  courseName: string
  subject: string
  result: string
  taskId: number | null
  noteSegments: string[]
  copyState: CopyState
  onFavoriteCourse: () => void
  onOpenMindmap: () => void
  onCopyResult: () => void
}

export default function NotesDrawer({
  courseName,
  subject,
  result,
  taskId,
  noteSegments,
  copyState,
  onFavoriteCourse,
  onOpenMindmap,
  onCopyResult,
}: NotesDrawerProps) {
  return (
    <div className="mt-4 rounded-3xl border border-slate-200/70 bg-white/70 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] backdrop-blur-xl lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">
            {courseName.trim() || '复习笔记'}
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            {subject.trim()
              ? `${subject.trim()} · AI 自动提炼课程名与干货笔记`
              : '由 AI 自动整理生成'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {result.trim() && (
            <button
              type="button"
              onClick={onFavoriteCourse}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 transition hover:bg-indigo-100"
            >
              收藏整门课
            </button>
          )}
          {taskId !== null && (
            <button
              type="button"
              onClick={onOpenMindmap}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 transition hover:bg-amber-100"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="5" cy="12" r="2.5" />
                <circle cx="19" cy="6" r="2.5" />
                <circle cx="19" cy="18" r="2.5" />
                <path
                  strokeLinecap="round"
                  d="M7.5 12h4c1.5 0 2-6 5-6M7.5 12h4c1.5 0 2 6 5 6"
                />
              </svg>
              查看思维导图
            </button>
          )}

          <button
            type="button"
            onClick={onCopyResult}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              copyState === 'copied'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-600'
                : copyState === 'error'
                  ? 'border-red-200 bg-red-50 text-red-600'
                  : 'border-slate-200 text-slate-500 hover:border-slate-300 hover:text-slate-900'
            }`}
          >
            {copyState === 'copied'
              ? '已复制'
              : copyState === 'error'
                ? '复制失败'
                : '复制结果'}
          </button>

          {/* 预留：后续可接入 Seedance 视频生成接口，
              因视频生成延迟较高，当前版本暂不启用。 */}
          <button
            type="button"
            disabled
            title="预留 Seedance 视频生成接口，暂未启用"
            className="cursor-not-allowed rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-400"
          >
            生成讲解视频
          </button>
        </div>
      </div>

      <div className="mt-4 space-y-1 rounded-xl bg-slate-50 p-3 lg:p-4">
        {noteSegments.length > 0 ? (
          noteSegments.map((segment, index) => (
            <div key={`segment-${index}`} className="rounded-xl px-3 py-1">
              <MarkdownView content={segment} />
            </div>
          ))
        ) : (
          <p className="text-sm text-slate-500">暂无笔记内容</p>
        )}
      </div>
    </div>
  )
}
