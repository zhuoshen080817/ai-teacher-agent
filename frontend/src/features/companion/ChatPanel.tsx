import type { RefObject } from 'react'
import MarkdownView from '../../components/MarkdownView'
import type { ChatMessage } from '../types'

export interface ChatPanelProps {
  collapsed: boolean
  onCollapse: () => void
  chatScrollRef: RefObject<HTMLDivElement | null>
  messages: ChatMessage[]
  speakingMessageId: string | null
  copiedMessageId: string | null
  onCopyMessage: (id: string, content: string) => void
  onSpeakMessage: (content: string, id: string) => void
  onStopSpeaking: () => void
  chatLoading: boolean
  isEscalating: boolean
  hasResult: boolean
  chatInput: string
  onChatInputChange: (val: string) => void
  onSendChat: () => void
  onRunQuickAction: (action: 'summary' | 'explain' | 'quiz') => void
  isLiveActive?: boolean
  isFocusDimmed?: boolean
}

export default function ChatPanel({
  collapsed,
  onCollapse,
  chatScrollRef,
  messages,
  speakingMessageId,
  copiedMessageId,
  onCopyMessage,
  onSpeakMessage,
  onStopSpeaking,
  chatLoading,
  isEscalating,
  hasResult,
  chatInput,
  onChatInputChange,
  onSendChat,
  onRunQuickAction,
}: ChatPanelProps) {
  if (collapsed) return null

  return (
    <aside className="flex h-[56vh] min-h-[380px] shrink-0 flex-col border-b border-slate-200/70 bg-white/75 backdrop-blur-2xl lg:h-full lg:min-h-0 lg:w-[340px] lg:border-b-0 lg:border-r xl:w-[376px]">
      <header className="border-b border-slate-200/60 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-xs font-semibold text-white">
            伴
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <p className="text-sm font-semibold text-slate-900">
                伴读小助手
              </p>
              <span className="rounded-full border border-emerald-200/70 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-emerald-700">
                多智能体
              </span>
            </div>
            <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-emerald-600">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
              基础我来答 · 难点举手请李老师
            </p>
          </div>
          <button
            type="button"
            onClick={onCollapse}
            title="收起伴读侧栏，放大右侧讲台视野"
            className="hidden shrink-0 rounded-full border border-slate-200/80 bg-white px-2.5 py-1 text-[11px] text-slate-500 transition hover:border-slate-300 hover:text-slate-900 lg:inline-flex"
          >
            收起
          </button>
        </div>
      </header>

      <div
        ref={chatScrollRef}
        className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-3.5 py-3.5"
      >
        {messages.map((message) => {
          const isUser = message.role === 'user'
          const agent = message.agent ?? 'companion'

          if (!isUser && agent === 'system') {
            return (
              <div key={message.id} className="flex justify-center">
                <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-200/70 bg-amber-50/85 px-3 py-1 text-[11px] font-medium text-amber-700">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                  {message.content}
                </div>
              </div>
            )
          }

          const isTeacher = agent === 'teacher'
          const isSpeakingThis = speakingMessageId === message.id

          return (
            <div
              key={message.id}
              className={`flex items-start gap-2 ${
                isUser ? 'justify-end' : 'justify-start'
              }`}
            >
              {!isUser && (
                <div
                  className={`mt-5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold ${
                    isTeacher
                      ? 'bg-slate-900 text-[#f3c969]'
                      : 'bg-emerald-600 text-white'
                  }`}
                >
                  {isTeacher ? '李' : '伴'}
                </div>
              )}

              <div className="max-w-[85%]">
                {!isUser && (
                  <div className="mb-1 flex items-center gap-1.5">
                    <span
                      className={`text-[11px] font-semibold ${
                        isTeacher ? 'text-slate-800' : 'text-emerald-700'
                      }`}
                    >
                      {isTeacher ? '主讲李老师' : '伴读小助手'}
                    </span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                        isTeacher
                          ? 'bg-amber-100 text-amber-700'
                          : 'bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {isTeacher ? '主讲' : '伴读'}
                    </span>
                  </div>
                )}

                {isUser ? (
                  <div className="whitespace-pre-wrap rounded-2xl rounded-tr-md bg-slate-900 px-3.5 py-2 text-sm leading-6 text-white">
                    {message.content}
                  </div>
                ) : (
                  <div
                    className={`group chat-markdown rounded-2xl border px-3.5 py-2.5 backdrop-blur-xl ${
                      isTeacher
                        ? 'border-amber-200/70 bg-amber-50/70'
                        : 'border-slate-200/75 bg-white/85'
                    }`}
                  >
                    {isSpeakingThis && (
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                        <span className="inline-flex items-end gap-0.5" aria-hidden="true">
                          <span className="voice-wave-bar bg-emerald-600 [animation-delay:0ms]" />
                          <span className="voice-wave-bar bg-emerald-600 [animation-delay:180ms]" />
                          <span className="voice-wave-bar bg-emerald-600 [animation-delay:340ms]" />
                        </span>
                        {isTeacher
                          ? '李老师正在讲解…'
                          : '伴读正在语音解答…'}
                      </div>
                    )}
                    <MarkdownView content={message.content} compact />
                    <div className="mt-1.5 flex items-center justify-end gap-2 border-t border-slate-200/50 pt-1.5 text-[10px] text-slate-400">
                      <button
                        type="button"
                        onClick={() => onCopyMessage(message.id, message.content)}
                        className="transition hover:text-slate-700"
                      >
                        {copiedMessageId === message.id ? '已复制 ✓' : '复制'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (isSpeakingThis) {
                            onStopSpeaking()
                          } else {
                            onSpeakMessage(message.content, message.id)
                          }
                        }}
                        className="transition hover:text-slate-700"
                      >
                        {isSpeakingThis ? '停止朗读' : '朗读'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )
        })}

        {chatLoading && (
          <div className="flex items-start gap-2">
            <div className="mt-5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-[11px] font-semibold text-white">
              伴
            </div>
            <div>
              <div className="mb-1 flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-emerald-700">
                  伴读小助手
                </span>
                <span className="text-[10px] text-slate-400">正在思考</span>
              </div>
              <div className="flex items-center gap-1.5 rounded-2xl border border-slate-200/70 bg-white/80 px-4 py-2.5 backdrop-blur-xl">
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:-0.3s]" />
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:-0.15s]" />
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400" />
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-slate-200/60 bg-white/70 p-3.5 backdrop-blur-xl">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => onRunQuickAction('summary')}
            disabled={!hasResult || chatLoading || isEscalating}
            className="rounded-full border border-slate-200/80 bg-white px-2.5 py-1 text-[11px] text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
          >
            总结复习重点
          </button>
          <button
            type="button"
            onClick={() => onRunQuickAction('explain')}
            disabled={!hasResult || chatLoading || isEscalating}
            className="rounded-full border border-slate-200/80 bg-white px-2.5 py-1 text-[11px] text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
          >
            大白话讲概念
          </button>
          <button
            type="button"
            onClick={() => onRunQuickAction('quiz')}
            disabled={!hasResult || chatLoading || isEscalating}
            className="rounded-full border border-slate-200/80 bg-white px-2.5 py-1 text-[11px] text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
          >
            出 1 道自测题
          </button>
        </div>

        <div className="mt-2.5 flex gap-2">
          <input
            type="text"
            value={chatInput}
            onChange={(event) => onChatInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                onSendChat()
              }
            }}
            placeholder="问伴读：刚才那句什么意思？"
            disabled={chatLoading || isEscalating}
            className="min-w-0 flex-1 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-200/60 disabled:opacity-60"
          />
          <button
            type="button"
            onClick={onSendChat}
            disabled={chatLoading || isEscalating || !chatInput.trim()}
            className="shrink-0 rounded-xl bg-slate-900 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            发送
          </button>
        </div>
        <p className="mt-1.5 text-[10px] text-slate-400">
          基础问题伴读直接答；遇难点会自动举手请李老师重新板书。
        </p>
      </div>
    </aside>
  )
}
