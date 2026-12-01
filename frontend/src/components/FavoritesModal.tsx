import { useEffect, useState } from 'react'
import { formatDateTime } from '../lib/dateTime'
import DynamicBoard from './DynamicBoard'

export interface FavoriteRecord {
  favorite_id: string
  task_id: number
  filename?: string
  segment_id: number
  title: string
  subject: string
  speech_intro: string
  html_code: string
  animation_trigger: string
  board_content: string
  source: string
  saved_at: string
}

export interface WrongQuestionRecord {
  wrong_id: string
  task_id: number
  filename?: string
  segment_id: number
  question: string
  options: string[]
  correct_answer: string
  chosen_answer: string
  topic?: string
  subject: string
  created_at: string
}

interface FavoritesModalProps {
  open: boolean
  activeTab: 'favorites' | 'wrong'
  onTabChange: (tab: 'favorites' | 'wrong') => void
  onClose: () => void
  favorites: FavoriteRecord[]
  favoritesLoading: boolean
  favoritesError: string
  replayFavorite: FavoriteRecord | null
  replayRun: number
  replayTrigger: { key: number; trigger: string } | null
  onChooseFavorite: (item: FavoriteRecord) => void
  onReplayAgain: () => void
  onRemoveFavorite: (favoriteId: string) => void
  wrongQuestions: WrongQuestionRecord[]
  wrongLoading: boolean
  wrongError: string
  onRefreshWrong: () => void
}

function renderInlineCode(text: string) {
  const parts = text.split(/(`[^`]+`)/g)
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={`wc-${idx}`}
          className="code-no-ligatures mx-0.5 rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[0.9em] text-slate-900"
        >
          {part.slice(1, -1)}
        </code>
      )
    }
    return <span key={`wt-${idx}`}>{part}</span>
  })
}

export default function FavoritesModal({
  open,
  activeTab,
  onTabChange,
  onClose,
  favorites,
  favoritesLoading,
  favoritesError,
  replayFavorite,
  replayRun,
  replayTrigger,
  onChooseFavorite,
  onReplayAgain,
  onRemoveFavorite,
  wrongQuestions,
  wrongLoading,
  wrongError,
  onRefreshWrong,
}: FavoritesModalProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [practiceMode, setPracticeMode] = useState(false)
  const [practiceChoices, setPracticeChoices] = useState<Record<string, string>>(
    {},
  )

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="收藏与错题本"
    >
      <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-[#f7f7f5] shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 bg-white/85 px-5 py-3 backdrop-blur-xl">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-full border border-slate-200 bg-slate-100/80 p-1">
              <button
                type="button"
                onClick={() => onTabChange('favorites')}
                className={`rounded-full px-3.5 py-1 text-xs font-semibold transition ${
                  activeTab === 'favorites'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                板书收藏 ({favorites.length})
              </button>
              <button
                type="button"
                onClick={() => onTabChange('wrong')}
                className={`rounded-full px-3.5 py-1 text-xs font-semibold transition ${
                  activeTab === 'wrong'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                错题重看 ({wrongQuestions.length})
              </button>
            </div>
            <span className="hidden text-[11px] text-slate-400 sm:inline">
              收藏可动态回放，错题可遮住答案再练一遍
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900"
          >
            关闭
            <kbd className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] text-slate-400">
              Esc
            </kbd>
          </button>
        </div>

        {activeTab === 'favorites' ? (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <aside className="flex max-h-[34vh] w-full shrink-0 flex-col border-b border-slate-200/70 bg-white/80 backdrop-blur-xl md:max-h-none md:w-80 md:border-b-0 md:border-r">
              <div className="flex items-center justify-between border-b border-slate-200/60 px-4 py-2.5">
                <p className="text-xs font-semibold text-slate-700">
                  共 {favorites.length} 条板书快照
                </p>
                <span className="text-[11px] text-slate-400">点击即回放</span>
              </div>

              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                {favoritesLoading && (
                  <p className="px-2 py-6 text-center text-xs text-slate-400">
                    正在加载收藏…
                  </p>
                )}

                {!favoritesLoading && favoritesError && (
                  <p className="rounded-xl border border-red-200/70 bg-red-50/80 px-3 py-2 text-xs text-red-600">
                    {favoritesError}
                  </p>
                )}

                {!favoritesLoading && !favoritesError && favorites.length === 0 && (
                  <div className="px-2 py-8 text-center">
                    <p className="text-sm font-medium text-slate-500">
                      还没有收藏的板书
                    </p>
                    <p className="mt-1.5 text-[11px] leading-5 text-slate-400">
                      上课时点击黑板上方的「收藏当前板书」，就能把老师写好的重点存进这里反复回放。
                    </p>
                  </div>
                )}

                {favorites.map((item) => {
                  const active = replayFavorite?.favorite_id === item.favorite_id
                  const confirming = confirmDeleteId === item.favorite_id
                  return (
                    <div
                      key={item.favorite_id}
                      className={`group flex items-start gap-2 rounded-2xl border px-3 py-2.5 transition ${
                        active
                          ? 'border-slate-900/25 bg-slate-900/[0.06] shadow-xs'
                          : 'border-slate-200/70 bg-white/70 hover:border-slate-300'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null)
                          onChooseFavorite(item)
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-xs font-semibold text-slate-800">
                          {item.title || '课堂板书'}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                          <span className="rounded-full bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">
                            {item.source === 'quiz'
                              ? '错题讲解'
                              : item.source === 'remedial'
                                ? '补救板书'
                                : '分镜板书'}
                          </span>
                          <span>{item.subject || '通用课程'}</span>
                          <span>{formatDateTime(item.saved_at)}</span>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (!confirming) {
                            setConfirmDeleteId(item.favorite_id)
                            return
                          }
                          setConfirmDeleteId(null)
                          onRemoveFavorite(item.favorite_id)
                        }}
                        onMouseLeave={() => {
                          if (confirming) setConfirmDeleteId(null)
                        }}
                        aria-label="删除收藏"
                        className={`mt-0.5 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium transition ${
                          confirming
                            ? 'bg-red-500 text-white'
                            : 'text-slate-400 hover:text-red-500'
                        }`}
                      >
                        {confirming ? '确认？' : '删除'}
                      </button>
                    </div>
                  )
                })}
              </div>
            </aside>

            <section className="flex min-h-0 min-w-0 flex-1 flex-col">
              {replayFavorite ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/60 bg-white/60 px-5 py-3 backdrop-blur-xl">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {replayFavorite.title || '课堂板书'}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {replayFavorite.subject || '通用课程'} ·{' '}
                        {formatDateTime(replayFavorite.saved_at)} ·{' '}
                        {replayFavorite.filename || '收藏快照'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onReplayAgain}
                      className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-slate-700"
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
                          d="M16.023 9.348h4.992V4.356M3.985 19.644v-4.992h4.992M4.985 9.348a7.5 7.5 0 0 1 12.366-2.75l3.664 3.75M19.015 14.652a7.5 7.5 0 0 1-12.366 2.75l-3.664-3.75"
                        />
                      </svg>
                      重新播放动画
                    </button>
                  </div>

                  <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                    {replayFavorite.html_code ? (
                      <DynamicBoard
                        key={`replay-${replayFavorite.favorite_id}-${replayRun}`}
                        htmlCode={replayFavorite.html_code}
                        trigger={replayTrigger}
                        segmentIndex={Math.max(0, replayFavorite.segment_id - 1)}
                        label="收藏回放"
                        focusLabel={replayFavorite.subject}
                        tall
                      />
                    ) : (
                      <div className="rounded-2xl border border-white/10 bg-[#0f1114] p-6 text-sm leading-7 text-slate-200">
                        {replayFavorite.board_content ||
                          '这条收藏没有可回放的 HTML 板书。'}
                      </div>
                    )}

                    {replayFavorite.speech_intro && (
                      <div className="rounded-2xl border border-slate-200/80 bg-white/80 p-4">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          当时老师这样讲
                        </p>
                        <p className="mt-1.5 text-sm leading-7 text-slate-700">
                          {replayFavorite.speech_intro}
                        </p>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-[#f3c969]">
                    <svg
                      className="h-5 w-5"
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
                  </div>
                  <p className="mt-3 text-sm font-semibold text-slate-800">
                    选择一条收藏开始回放
                  </p>
                  <p className="mt-1 max-w-sm text-xs leading-6 text-slate-400">
                    回放会重新执行当时的板书动画，让你再看一遍知识是怎么一步步写出来的。
                  </p>
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/60 bg-white/60 px-5 py-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPracticeMode((prev) => !prev)
                    setPracticeChoices({})
                  }}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    practiceMode
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
                  }`}
                >
                  {practiceMode ? '已遮住答案 · 点击选项重做' : '遮住答案重做一遍'}
                </button>
                <span className="text-[11px] text-slate-400">
                  下次生成新课件时，AI 也会自动结合这里记录的薄弱点复习
                </span>
              </div>

              <button
                type="button"
                onClick={onRefreshWrong}
                disabled={wrongLoading}
                className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:opacity-50"
              >
                {wrongLoading ? '刷新中…' : '刷新错题'}
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
              {wrongLoading && wrongQuestions.length === 0 && (
                <p className="py-10 text-center text-sm text-slate-400">
                  正在加载错题本…
                </p>
              )}

              {!wrongLoading && wrongError && (
                <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-600">
                  {wrongError}
                </p>
              )}

              {!wrongLoading && !wrongError && wrongQuestions.length === 0 && (
                <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-300/80 bg-white/60 px-6 py-14 text-center">
                  <p className="text-sm font-medium text-slate-600">
                    还没有错题记录
                  </p>
                  <p className="mt-1.5 max-w-md text-xs leading-6 text-slate-400">
                    上课时随堂小测答错的题目会自动收进这里，方便你遮住答案再做一遍，或留作考前冲刺复习。
                  </p>
                </div>
              )}

              {wrongQuestions.map((item, idx) => {
                const retryChoice = practiceChoices[item.wrong_id]
                const showReveal = !practiceMode || Boolean(retryChoice)

                return (
                  <article
                    key={item.wrong_id || `wq-${idx}`}
                    className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-slate-900 px-2 py-0.5 font-medium text-[#f3c969]">
                          {item.subject || '通用课程'}
                        </span>
                        {item.filename && (
                          <span className="max-w-[240px] truncate text-slate-500">
                            {item.filename}
                          </span>
                        )}
                      </div>
                      <span>{formatDateTime(item.created_at)}</span>
                    </div>

                    <p className="mt-2.5 text-sm font-medium leading-7 text-slate-900">
                      {renderInlineCode(item.question)}
                    </p>

                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      {item.options.map((opt, optIdx) => {
                        const letter = String.fromCharCode(65 + optIdx)
                        const isCorrect = letter === item.correct_answer
                        const isOldWrong =
                          !practiceMode &&
                          letter === item.chosen_answer &&
                          !isCorrect
                        const isRetryChosen = practiceMode && retryChoice === letter

                        let tone =
                          'border-slate-200 bg-slate-50/70 text-slate-700'
                        if (practiceMode && !retryChoice) {
                          tone =
                            'border-slate-200 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50 cursor-pointer'
                        } else if (showReveal && isCorrect) {
                          tone =
                            'border-emerald-300 bg-emerald-50 text-emerald-900'
                        } else if (
                          (showReveal && isOldWrong) ||
                          (isRetryChosen && !isCorrect)
                        ) {
                          tone = 'border-rose-300 bg-rose-50 text-rose-900'
                        }

                        return (
                          <button
                            key={`${item.wrong_id}-${letter}`}
                            type="button"
                            disabled={!practiceMode || Boolean(retryChoice)}
                            onClick={() =>
                              setPracticeChoices((prev) => ({
                                ...prev,
                                [item.wrong_id]: letter,
                              }))
                            }
                            className={`flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs leading-6 transition disabled:cursor-default ${tone}`}
                          >
                            <span className="flex min-w-0 items-start gap-2">
                              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current/30 text-[11px] font-semibold">
                                {letter}
                              </span>
                              <span className="code-no-ligatures min-w-0 break-words font-mono text-[12.5px]">
                                {renderInlineCode(opt)}
                              </span>
                            </span>
                            {showReveal && isCorrect && (
                              <span className="shrink-0 rounded-full bg-emerald-200/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                                正确答案
                              </span>
                            )}
                            {!practiceMode && isOldWrong && (
                              <span className="shrink-0 rounded-full bg-rose-200/60 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                                当时误选
                              </span>
                            )}
                            {practiceMode && isRetryChosen && !isCorrect && (
                              <span className="shrink-0 rounded-full bg-rose-200/60 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                                本次误选
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>

                    {showReveal && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                        <span>
                          正确答案：<strong className="text-emerald-700">{item.correct_answer}</strong>
                        </span>
                        {item.chosen_answer && (
                          <span>
                            历史作答：<strong className="text-rose-600">{item.chosen_answer}</strong>
                          </span>
                        )}
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
