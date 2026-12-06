import type { ConnectionStatus, Phase } from '../types'

export interface TopBarProps {
  phase: Phase
  companionCollapsed: boolean
  onExpandCompanion: () => void
  onToggleCompanion?: () => void
  courseName?: string
  subject: string
  status: ConnectionStatus
  errorMessage: string
  mockLoading: boolean
  onResetFlow: () => void
  onOpenExamCenter: () => void
  onOpenFavorites: () => void
  onLoadMockTask: () => void
  onProbeHealth: () => void
  onToggleNotesDrawer?: () => void
  notesDrawerOpen?: boolean
  onOpenMindmap?: () => void
  canOpenMindmap?: boolean
  isFocusDimmed?: boolean
  onNotify?: (text: string, tone?: 'ok' | 'warn') => void
}

export default function TopBar({
  phase,
  companionCollapsed,
  onExpandCompanion,
  subject,
  status,
  errorMessage,
  mockLoading,
  onResetFlow,
  onOpenExamCenter,
  onOpenFavorites,
  onLoadMockTask,
  onProbeHealth,
}: TopBarProps) {
  return (
    <header
      className={`flex flex-wrap items-center justify-between gap-3 ${
        phase === 'completed' ? 'mb-3' : 'mb-5'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {companionCollapsed && (
          <button
            type="button"
            onClick={onExpandCompanion}
            className="hidden shrink-0 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 transition hover:bg-emerald-100 lg:inline-flex"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            展开伴读助手
          </button>
        )}
        <div className="min-w-0">
          {phase === 'completed' ? (
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight text-slate-900">
                AI 互动私教工作台
              </h1>
              <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                {subject.trim() || '通用课程'}
              </span>
            </div>
          ) : (
            <>
              <p className="text-[11px] font-medium uppercase tracking-[0.2em] text-slate-400">
                Workspace · 1v1 AI Private Tutor
              </p>
              <h1 className="mt-0.5 text-2xl font-semibold tracking-tight text-slate-900">
                AI 互动私教工作台
              </h1>
              <p className="mt-0.5 text-sm text-slate-500">
                上传课件与录音，提炼精华笔记并进入「李老师 1v1 动态课堂」
              </p>
            </>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        {phase === 'completed' && (
          <button
            type="button"
            onClick={onResetFlow}
            className="inline-flex items-center gap-1 rounded-full border border-slate-200/80 bg-white/80 px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900"
          >
            + 新传课件
          </button>
        )}

        <button
          type="button"
          onClick={onOpenExamCenter}
          className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/80 bg-amber-50/90 px-3 py-1.5 text-xs font-medium text-amber-900 transition hover:bg-amber-100"
        >
          <svg
            className="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9 12.75 11.25 15 15 9.75M4.5 5.25A2.25 2.25 0 0 1 6.75 3h10.5a2.25 2.25 0 0 1 2.25 2.25v13.5A2.25 2.25 0 0 1 17.25 21H6.75a2.25 2.25 0 0 1-2.25-2.25V5.25Z"
            />
          </svg>
          题库/考试中心
        </button>

        <button
          type="button"
          onClick={onOpenFavorites}
          className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/80 px-3 py-1.5 text-xs font-medium text-slate-600 backdrop-blur-xl transition hover:border-slate-300 hover:text-slate-900"
        >
          <svg
            className="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M17.25 3.75H6.75A1.5 1.5 0 0 0 5.25 5.25v15l6.75-4.5 6.75 4.5v-15a1.5 1.5 0 0 0-1.5-1.5Z"
            />
          </svg>
          我的收藏夹
        </button>

        <button
          type="button"
          onClick={onLoadMockTask}
          disabled={mockLoading || phase === 'uploading'}
          title="跳过上传与 ASR/LLM 处理，直接加载固定分镜数据"
          className="rounded-full border border-slate-200/70 bg-white/60 px-3 py-1.5 text-xs text-slate-600 transition hover:border-slate-300 hover:bg-white hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {mockLoading ? '加载中…' : '免上传演示课'}
        </button>

        <button
          type="button"
          onClick={onProbeHealth}
          title={
            status === 'error'
              ? `点击重连（${errorMessage}）`
              : '后端服务连接正常，点击可重新探测'
          }
          className="flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/80 px-3 py-1.5 text-xs backdrop-blur-xl transition hover:border-slate-300"
        >
          {status === 'loading' && (
            <span className="text-slate-500">连接中…</span>
          )}
          {status === 'connected' && (
            <>
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              <span className="text-emerald-600">后端已连接</span>
            </>
          )}
          {status === 'error' && (
            <>
              <span className="h-2 w-2 rounded-full bg-red-500" />
              <span className="text-red-600">后端未连接 · 重试</span>
            </>
          )}
        </button>
      </div>
    </header>
  )
}
